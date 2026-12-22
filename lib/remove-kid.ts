/**
 * Server-only: a parent removes a kid from the family, which deletes the
 * kid's account.
 *
 * A kid here is a managed child account (an @ganamos.app login nobody signs
 * into). Removing one:
 *   1. cancels the kid's own open posts (refunded to the kid; step 2 hands
 *      those sats on with the rest) and jobs sent only to the kid (refunded to
 *      whoever posted them). lib/post-cancel: atomic, once-only, funded
 *      rewards only. A job sent only to them is one with assigned_to set and
 *      no group_id: posts RLS shows it to nobody but the poster, the assignee
 *      and their parents, so nobody else could take it.
 *   2. remove_kid_account (one database transaction, with the kid's and the
 *      parent's rows locked): unassigns group jobs assigned to the kid (they
 *      stay posted, with their reward, for the rest of the group), removes the
 *      kid's pets, moves the kid's sats to the removing parent, soft-deletes
 *      the kid, and drops every parent's link to them and their family rows
 *   3. records the pets as unpaired, so each goes back to its setup screen
 *
 * Refused while money is moving for the kid (a withdrawal not finished, a fix
 * waiting for review, a reward just approved but not yet paid), or for an
 * account that isn't active or has a negative balance. All of it is checked
 * before any post is touched, and again under the row locks in step 2.
 *
 * A soft delete keeps the auth user and all history, so the account can be
 * restored by hand (status back to 'active' and a parent link added). A
 * restore doesn't bring back the sats (they stay with the parent), the
 * cancelled jobs or the pet's pairing.
 *
 * Callers authenticate the parent; who may remove whom is checked here and in
 * the database function.
 */
import { cancelPostAndRefund } from "@/lib/post-cancel"
import { markDevicesUnpaired } from "@/lib/device-unpairs"
import type { createServerSupabaseClient } from "@/lib/supabase"

type SupabaseClient = ReturnType<typeof createServerSupabaseClient>

export type KidAccountKind = "managed" | "linked"

export type RemoveKidBlocker = "payout_in_flight" | "fix_in_review" | "reward_pending" | "not_active" | "negative_balance"

export type KidRemovalPreview = {
  kind: KidAccountKind
  kidName: string
  balance: number
  /** Their own open posts: cancelled, the sats refunded to them (then to you) */
  openJobs: number
  /** Jobs sent only to them: cancelled, refunded to whoever posted them */
  sentJobs: number
  /** Group jobs assigned to them: unassigned, still posted for the group */
  givenJobs: number
  petName: string | null
  blocker: RemoveKidBlocker | null
}

export type RemoveKidResult =
  | { ok: true; moved: number; refundedJobs: number; repeat: boolean; kidName: string }
  | { ok: false; status: number; code: string; error: string }

// Ids go into PostgREST filters below: only a real uuid gets that far
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v)

const IN_FLIGHT_WITHDRAWAL = ["pending", "pending_approval", "processing"]

export const isManagedKidEmail = (email: string | null | undefined) =>
  !!email && email.toLowerCase().endsWith("@ganamos.app")

const firstName = (name: string | null | undefined, fallback: string) =>
  (name || "").trim().split(/\s+/)[0] || fallback

/**
 * Is `parentId` a parent of `kidId`? Linked to them (connected_accounts), or
 * an approved parent of a family the kid is in, where the kid is one of that
 * family's members' kids. (remove_kid_account checks the same in SQL.)
 */
export async function isParentOfKid(admin: SupabaseClient, parentId: string, kidId: string): Promise<boolean> {
  if (!isUuid(parentId) || !isUuid(kidId) || parentId === kidId) return false
  const { data: parent } = await admin.from("profiles").select("email, status").eq("id", parentId).maybeSingle()
  if (!parent || (parent.status || "active") !== "active" || isManagedKidEmail(parent.email)) return false

  const { data: direct } = await admin
    .from("connected_accounts")
    .select("id")
    .eq("primary_user_id", parentId)
    .eq("connected_user_id", kidId)
    .limit(1)
  if ((direct || []).length) return true

  // Families where the caller is an approved parent and the kid is a member
  const { data: mine } = await admin
    .from("group_members")
    .select("group_id, groups!inner(kind)")
    .eq("user_id", parentId)
    .eq("status", "approved")
    .eq("role", "admin")
    .eq("groups.kind", "family")
  const familyIds = (mine || []).map((m: any) => m.group_id as string)
  if (!familyIds.length) return false
  const { data: kidRows } = await admin
    .from("group_members")
    .select("group_id")
    .eq("user_id", kidId)
    .eq("status", "approved")
    .in("group_id", familyIds)
  for (const { group_id } of kidRows || []) {
    const { data: members } = await admin.from("group_members").select("user_id").eq("group_id", group_id).eq("status", "approved")
    const ids = (members || []).map((m: any) => m.user_id as string)
    if (!ids.length) continue
    const { data: link } = await admin
      .from("connected_accounts")
      .select("id")
      .eq("connected_user_id", kidId)
      .in("primary_user_id", ids)
      .limit(1)
    if ((link || []).length) return true
  }
  return false
}

async function findBlocker(admin: SupabaseClient, kidId: string): Promise<RemoveKidBlocker | null> {
  // The same refusals remove_kid_account makes, so nothing is touched first
  const { data: kid } = await admin.from("profiles").select("status, balance").eq("id", kidId).maybeSingle()
  if (!kid || (kid.status || "active") !== "active") return "not_active"
  if ((kid.balance || 0) < 0) return "negative_balance"
  const { data: withdrawals } = await admin
    .from("transactions")
    .select("id")
    .eq("user_id", kidId)
    .eq("type", "withdrawal")
    .in("status", IN_FLIGHT_WITHDRAWAL)
    .limit(1)
  if ((withdrawals || []).length) return "payout_in_flight"
  const { data: reviews } = await admin
    .from("posts")
    .select("id")
    .is("deleted_at", null)
    .eq("under_review", true)
    .or(`submitted_fix_by_id.eq.${kidId},assigned_to.eq.${kidId},user_id.eq.${kidId}`)
    .limit(1)
  if ((reviews || []).length) return "fix_in_review"
  const { data: unpaid } = await admin
    .from("posts")
    .select("id")
    .is("deleted_at", null)
    .eq("fixed", true)
    .eq("fixed_by", kidId)
    .is("reward_paid_at", null)
    .is("anonymous_reward_paid_at", null)
    .gt("reward", 0)
    .gt("fixed_at", new Date(Date.now() - 86_400_000).toISOString())
    .limit(1)
  if ((unpaid || []).length) return "reward_pending"
  return null
}

type OpenJob = { id: string; user_id: string | null; title: string | null; reward: number | null }

/**
 * Cancelled and refunded on removal: the kid's own open posts, and jobs sent
 * only to them (assigned to them with no group, so nobody else can take one)
 */
async function openJobs(admin: SupabaseClient, kidId: string): Promise<OpenJob[]> {
  const { data } = await admin
    .from("posts")
    .select("id, user_id, title, reward")
    .is("deleted_at", null)
    .eq("fixed", false)
    .or(`user_id.eq.${kidId},and(assigned_to.eq.${kidId},group_id.is.null)`)
  return (data || []) as OpenJob[]
}

/** Group jobs assigned to them (unassigned on removal, still posted) */
async function givenJobCount(admin: SupabaseClient, kidId: string): Promise<number> {
  const { count } = await admin
    .from("posts")
    .select("id", { count: "exact", head: true })
    .is("deleted_at", null)
    .eq("fixed", false)
    .eq("assigned_to", kidId)
    .not("group_id", "is", null)
    .neq("user_id", kidId)
  return count || 0
}

/** What removing the kid would do, for the confirmation. Null: not allowed. */
export async function previewKidRemoval(
  admin: SupabaseClient,
  parentId: string,
  kidId: string,
): Promise<KidRemovalPreview | null> {
  if (!isUuid(kidId)) return null
  if (!(await isParentOfKid(admin, parentId, kidId))) return null
  const { data: kid } = await admin
    .from("profiles")
    .select("name, username, email, status, balance")
    .eq("id", kidId)
    .maybeSingle()
  if (!kid || kid.status === "deleted") return null
  const kidName = firstName(kid.name, kid.username || "Your kid")
  if (!isManagedKidEmail(kid.email)) {
    return { kind: "linked", kidName, balance: 0, openJobs: 0, sentJobs: 0, givenJobs: 0, petName: null, blocker: null }
  }
  const [{ data: pet }, jobs, given, blocker] = await Promise.all([
    admin.from("devices").select("pet_name").eq("user_id", kidId).limit(1).maybeSingle(),
    openJobs(admin, kidId),
    givenJobCount(admin, kidId),
    findBlocker(admin, kidId),
  ])
  return {
    kind: "managed",
    kidName,
    balance: Math.max(0, kid.balance || 0),
    openJobs: jobs.filter((j) => j.user_id === kidId).length,
    sentJobs: jobs.filter((j) => j.user_id !== kidId).length,
    givenJobs: given,
    petName: (pet as any)?.pet_name ?? null,
    blocker,
  }
}

const BLOCKER_TEXT: Record<string, string> = {
  payout_in_flight: "has a withdrawal that hasn't finished yet. Try again once it's done.",
  fix_in_review: "has a job waiting for review. Approve or reject it first.",
  reward_pending: "was just paid for a job and it hasn't gone through yet. Try again in a minute.",
  not_active: "'s account can't be removed right now.",
  negative_balance: "'s account can't be removed right now.",
}

export function blockerMessage(kidName: string, code: string): string {
  const text = BLOCKER_TEXT[code]
  if (!text) return "Something went wrong. Please try again."
  return text.startsWith("'") ? `${kidName}${text}` : `${kidName} ${text}`
}

/** Remove (delete) a managed kid's account, as described above */
export async function removeKidAccount(admin: SupabaseClient, parentId: string, kidId: string): Promise<RemoveKidResult> {
  const deny = { ok: false as const, status: 403, code: "not_allowed", error: "Only a parent of this kid can remove them" }
  if (!isUuid(parentId) || !isUuid(kidId) || parentId === kidId) return deny
  const { data: kid } = await admin.from("profiles").select("name, username, email, status, deleted_by").eq("id", kidId).maybeSingle()
  // Not someone's to remove and not there answer the same, so this can't be
  // used to find out which accounts exist
  if (!kid) return deny
  const kidName = firstName(kid.name, kid.username || "Your kid")

  // A retry after it went through: the database answers with the first result
  if (kid.status !== "deleted") {
    if (!(await isParentOfKid(admin, parentId, kidId))) return deny
    if (!isManagedKidEmail(kid.email)) {
      return { ok: false, status: 400, code: "not_a_kid_account", error: "This isn't a kid account" }
    }
    const blocker = await findBlocker(admin, kidId)
    if (blocker) return { ok: false, status: 409, code: blocker, error: blockerMessage(kidName, blocker) }

    // 1. Their open jobs go, each poster refunded
    let refundedJobs = 0
    for (const job of await openJobs(admin, kidId)) {
      const res = await cancelPostAndRefund(admin, job, {
        memo: `Refund: ${kidName}'s account was removed (${job.title || "job"})`,
      })
      if (!res.ok) {
        return {
          ok: false,
          status: res.code === "not_cancellable" ? 409 : 500,
          code: res.code === "not_cancellable" ? "fix_in_review" : "refund_failed",
          error:
            res.code === "not_cancellable"
              ? blockerMessage(kidName, "fix_in_review")
              : "Couldn't refund one of their posts. Please try again.",
        }
      }
      refundedJobs++
    }
    return await finish(admin, parentId, kidId, kidName, refundedJobs)
  }
  return await finish(admin, parentId, kidId, kidName, 0)
}

async function finish(
  admin: SupabaseClient,
  parentId: string,
  kidId: string,
  kidName: string,
  refundedJobs: number,
): Promise<RemoveKidResult> {
  // 2. Sats to the parent, account deleted, links, family rows and pets gone
  const { data, error } = await admin.rpc("remove_kid_account", { p_parent_id: parentId, p_kid_id: kidId })
  if (error || !data) {
    console.error("[remove-kid] remove_kid_account failed:", error)
    return { ok: false, status: 500, code: "db_error", error: "Something went wrong. Please try again." }
  }
  const r = data as { ok: boolean; reason?: string; moved?: number; repeat?: boolean; device_ids?: string[] }
  if (!r.ok) {
    const reason = r.reason || "db_error"
    if (reason === "not_allowed" || reason === "not_found") {
      return { ok: false, status: 403, code: "not_allowed", error: "Only a parent of this kid can remove them" }
    }
    if (["payout_in_flight", "fix_in_review", "reward_pending", "not_active", "negative_balance"].includes(reason)) {
      return { ok: false, status: 409, code: reason, error: blockerMessage(kidName, reason) }
    }
    if (reason === "open_jobs") {
      // A job was added while this ran: the parent can just try again
      return { ok: false, status: 409, code: reason, error: `${kidName} posted a new job just now. Please try again.` }
    }
    return { ok: false, status: 400, code: reason, error: "This account can't be removed" }
  }
  // 3. Their pets go back to the setup screen at their next check-in
  if (r.device_ids?.length) await markDevicesUnpaired(admin, r.device_ids)
  return { ok: true, moved: r.moved || 0, refundedJobs, repeat: !!r.repeat, kidName }
}
