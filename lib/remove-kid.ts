/**
 * Server-only: a parent removes a kid from the family, which deletes the
 * kid's account.
 *
 * A kid here is a managed child account (an @ganamos.app login nobody signs
 * into), and only the parent who created it can remove it: the one holding
 * the kid's direct link (connected_accounts.via_family null; family links
 * have via_family set and never count). Removing one:
 *   0. remove_kid_account checks, under the row locks (p_check_only), that it
 *      may go ahead; nothing is touched if it may not
 *   1. cancels the kid's own open posts (refunded to the kid; step 2 hands
 *      those sats on with the rest) and jobs sent only to the kid (refunded to
 *      whoever posted them). lib/post-cancel: atomic, once-only, funded
 *      rewards only. A job sent only to them is one assigned to them
 *      (assigned_to or post_assignees) with no group_id and no other
 *      assignee: posts RLS shows it to nobody but the poster, the assignee
 *      and their parents, so nobody else could take it. A job sent to them
 *      and others stays posted for the others.
 *   2. remove_kid_account (one database transaction, with every check made
 *      again under the locks): unassigns group jobs assigned to the kid (they
 *      stay posted, with their reward, for the rest of the group), removes the
 *      kid's pets, moves the kid's sats to the removing parent, soft-deletes
 *      the kid, and drops every parent's link to them and their family rows
 *   3. records the pets as unpaired, so each goes back to its setup screen
 *
 * Refused while money is moving for the kid (a withdrawal not finished, a fix
 * waiting for review, a reward just approved but not yet paid), or for an
 * account that isn't active or has a negative balance.
 *
 * A soft delete keeps the auth user and all history, so the account can be
 * restored by hand, in one transaction, as postgres with the service role's
 * claims (the guard triggers undo status, deleted_at and deleted_by changes
 * for anyone else, and the service role itself can't write removed_kids):
 *   BEGIN;
 *   SET LOCAL request.jwt.claims = '{"role":"service_role"}';
 *   DELETE FROM removed_kids WHERE kid_id = '<kid>';  -- else later sats
 *                                                     -- still go to the parent
 *   UPDATE profiles SET status = 'active', deleted_at = NULL, deleted_by = NULL
 *     WHERE id = '<kid>';
 *   INSERT INTO connected_accounts (primary_user_id, connected_user_id)
 *     VALUES ('<parent>', '<kid>');  -- via_family NULL: a direct link
 *   COMMIT;
 * A restore doesn't bring back the sats (they stay with the parent), the
 * cancelled jobs or the pet's pairing.
 *
 * Callers authenticate the parent; who may remove whom is checked here and in
 * the database function.
 */
import { cancelPostAndRefund } from "@/lib/post-cancel"
import { markDevicesUnpaired } from "@/lib/device-unpairs"
import type { createServerSupabaseClient } from "@/lib/supabase"

type SupabaseClient = ReturnType<typeof createServerSupabaseClient>

export type KidAccountKind = "managed" | "linked" | "not_creator"

export type RemoveKidBlocker = "payout_in_flight" | "fix_in_review" | "reward_pending" | "not_active" | "negative_balance"

export type KidRemovalPreview = {
  kind: KidAccountKind
  /** kind "not_creator": who can (the parent who created the kid's account) */
  creatorName?: string | null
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

export const isManagedKidEmail = (email: string | null | undefined) =>
  !!email && email.toLowerCase().endsWith("@ganamos.app")

const firstName = (name: string | null | undefined, fallback: string) =>
  (name || "").trim().split(/\s+/)[0] || fallback

/**
 * Did `parentId` create `kidId`'s account? Their direct link (via_family
 * null); a link made by a family never counts. (remove_kid_account checks
 * the same in SQL.)
 */
export async function isCreatorOfKid(admin: SupabaseClient, parentId: string, kidId: string): Promise<boolean> {
  if (!isUuid(parentId) || !isUuid(kidId) || parentId === kidId) return false
  const { data: parent } = await admin.from("profiles").select("email, status").eq("id", parentId).maybeSingle()
  if (!parent || (parent.status || "active") !== "active" || isManagedKidEmail(parent.email)) return false
  const { data: direct } = await admin
    .from("connected_accounts")
    .select("id")
    .eq("primary_user_id", parentId)
    .eq("connected_user_id", kidId)
    .is("via_family", null)
    .limit(1)
  return (direct || []).length > 0
}

/** The parent who created the kid's account (their direct link), if any */
export async function creatorOfKid(admin: SupabaseClient, kidId: string): Promise<{ id: string; name: string } | null> {
  if (!isUuid(kidId)) return null
  const { data: links } = await admin
    .from("connected_accounts")
    .select("primary_user_id, created_at")
    .eq("connected_user_id", kidId)
    .is("via_family", null)
    .order("created_at", { ascending: true })
    .limit(1)
  const id = (links || [])[0]?.primary_user_id as string | undefined
  if (!id) return null
  const { data: p } = await admin.from("profiles").select("name, username").eq("id", id).maybeSingle()
  return { id, name: firstName(p?.name, p?.username || "their parent") }
}

/** Families (kind family) where all of `userIds` are approved members */
export async function sharedFamilyIds(admin: SupabaseClient, userIds: string[]): Promise<string[]> {
  const { data } = await admin
    .from("group_members")
    .select("group_id, user_id, groups!inner(kind)")
    .in("user_id", userIds)
    .eq("status", "approved")
    .eq("groups.kind", "family")
  const seen = new Map<string, Set<string>>()
  for (const r of (data || []) as any[]) {
    if (!seen.has(r.group_id)) seen.set(r.group_id, new Set())
    seen.get(r.group_id)!.add(r.user_id)
  }
  return Array.from(seen.entries())
    .filter(([, users]) => userIds.every((u) => users.has(u)))
    .map(([id]) => id)
}

const BLOCKERS: string[] = ["payout_in_flight", "fix_in_review", "reward_pending", "not_active", "negative_balance"]

type CheckResult = { ok: true } | { ok: false; reason: string; deadlock?: boolean }

/** remove_kid_account's own check, under its row locks; changes nothing */
async function checkRemoval(admin: SupabaseClient, parentId: string, kidId: string): Promise<CheckResult> {
  const { data, error } = await admin.rpc("remove_kid_account", { p_parent_id: parentId, p_kid_id: kidId, p_check_only: true })
  if (error || !data) {
    console.error("[remove-kid] check failed:", error)
    return { ok: false, reason: "db_error", deadlock: (error as any)?.code === "40P01" }
  }
  const r = data as { ok: boolean; reason?: string }
  return r.ok ? { ok: true } : { ok: false, reason: r.reason || "db_error" }
}

type OpenJob = { id: string; user_id: string | null; title: string | null; reward: number | null }

/**
 * A job lookup failed. Removal must stop rather than read a failed lookup as
 * "no jobs" or "not shared": that could cancel and refund a job other kids
 * were also sent.
 */
class JobLookupError extends Error {
  constructor(what: string, cause: unknown) {
    super(`job lookup failed: ${what}`)
    this.name = "JobLookupError"
    ;(this as any).cause = cause
  }
}

/** Open (not fixed, not deleted) jobs the kid is in post_assignees for, with every assignee */
async function openJobsSentToKid(
  admin: SupabaseClient,
  kidId: string,
): Promise<Array<OpenJob & { group_id: string | null; assignees: string[] }>> {
  const { data: mine, error: mineError } = await admin.from("post_assignees").select("post_id").eq("user_id", kidId)
  if (mineError) throw new JobLookupError("kid's assignments", mineError)
  const ids = [...new Set((mine || []).map((r: { post_id: string }) => r.post_id))]
  if (ids.length === 0) return []
  const [{ data: posts, error: postsError }, { data: all, error: allError }] = await Promise.all([
    admin
      .from("posts")
      .select("id, user_id, title, reward, group_id")
      .in("id", ids)
      .is("deleted_at", null)
      .not("fixed", "is", true),
    admin.from("post_assignees").select("post_id, user_id").in("post_id", ids),
  ])
  if (postsError) throw new JobLookupError("assigned jobs", postsError)
  if (allError) throw new JobLookupError("job assignees", allError)
  const byPost = new Map<string, string[]>()
  for (const r of (all || []) as Array<{ post_id: string; user_id: string }>) {
    byPost.set(r.post_id, [...(byPost.get(r.post_id) || []), r.user_id])
  }
  return ((posts || []) as any[]).map((p) => ({ ...p, assignees: byPost.get(p.id) || [] }))
}

/**
 * Cancelled and refunded on removal: the kid's own open posts, and jobs sent
 * only to them (assigned to them with no group and no other assignee, so
 * nobody else can take one). Same rule as remove_kid_account's open_jobs.
 */
async function openJobs(admin: SupabaseClient, kidId: string): Promise<OpenJob[]> {
  const [{ data, error }, sent] = await Promise.all([
    admin
      .from("posts")
      .select("id, user_id, title, reward")
      .is("deleted_at", null)
      .not("fixed", "is", true)
      .or(`user_id.eq.${kidId},and(assigned_to.eq.${kidId},group_id.is.null)`),
    openJobsSentToKid(admin, kidId),
  ])
  if (error) throw new JobLookupError("open jobs", error)
  const sharedIds = new Set(sent.filter((p) => p.assignees.some((u) => u !== kidId)).map((p) => p.id))
  const jobs = new Map<string, OpenJob>()
  for (const p of (data || []) as any[]) {
    // assigned_to is the kid but others were sent it too: it stays posted for them
    if (p.user_id !== kidId && sharedIds.has(p.id)) continue
    jobs.set(p.id, { id: p.id, user_id: p.user_id, title: p.title, reward: p.reward })
  }
  for (const p of sent) {
    if (p.group_id || sharedIds.has(p.id) || jobs.has(p.id)) continue
    jobs.set(p.id, { id: p.id, user_id: p.user_id, title: p.title, reward: p.reward })
  }
  return [...jobs.values()]
}

/** Jobs given to them that stay posted for others: group jobs, and jobs sent to others too */
async function givenJobCount(admin: SupabaseClient, kidId: string): Promise<number> {
  const [{ data: groupJobs, error: groupJobsError }, sent] = await Promise.all([
    admin
      .from("posts")
      .select("id")
      .is("deleted_at", null)
      .not("fixed", "is", true)
      .eq("assigned_to", kidId)
      .not("group_id", "is", null)
      .neq("user_id", kidId),
    openJobsSentToKid(admin, kidId),
  ])
  if (groupJobsError) throw new JobLookupError("group jobs", groupJobsError)
  const ids = new Set(((groupJobs || []) as Array<{ id: string }>).map((p) => p.id))
  for (const p of sent) {
    if (p.user_id !== kidId && (p.group_id || p.assignees.some((u) => u !== kidId))) ids.add(p.id)
  }
  return ids.size
}

/**
 * What removing the kid would do, for the confirmation. Null: not allowed.
 * A parent in the kid's family who didn't create the kid's account is told
 * who can (kind "not_creator"); anyone else gets null.
 */
export async function previewKidRemoval(
  admin: SupabaseClient,
  parentId: string,
  kidId: string,
): Promise<KidRemovalPreview | null> {
  if (!isUuid(kidId) || !isUuid(parentId) || parentId === kidId) return null
  const { data: kid } = await admin
    .from("profiles")
    .select("name, username, email, status, balance")
    .eq("id", kidId)
    .maybeSingle()
  if (!kid || kid.status === "deleted") return null
  const kidName = firstName(kid.name, kid.username || "Your kid")
  const empty = { kidName, balance: 0, openJobs: 0, sentJobs: 0, givenJobs: 0, petName: null, blocker: null }

  if (!(await isCreatorOfKid(admin, parentId, kidId))) {
    // In a family with the kid and the parent who created them: only that
    // parent can remove the kid (the family would add them back anyway).
    // Otherwise the kid just leaves the family (null: a plain remove).
    const creator = await creatorOfKid(admin, kidId)
    if (!creator || creator.id === parentId) return null
    if (!(await sharedFamilyIds(admin, [parentId, kidId, creator.id])).length) return null
    return { kind: "not_creator", creatorName: creator.name, ...empty }
  }
  if (!isManagedKidEmail(kid.email)) return { kind: "linked", ...empty }

  let pet: { pet_name: string | null } | null
  let jobs: OpenJob[]
  let given: number
  let check: CheckResult
  try {
    const [petRes, j, g, c] = await Promise.all([
      admin.from("devices").select("pet_name").eq("user_id", kidId).limit(1).maybeSingle(),
      openJobs(admin, kidId),
      givenJobCount(admin, kidId),
      checkRemoval(admin, parentId, kidId),
    ])
    pet = petRes.data
    jobs = j
    given = g
    check = c
  } catch (err) {
    // A failed lookup: show nothing rather than a wrong count
    console.error("[remove-kid] preview lookup failed:", err)
    return null
  }
  let blocker: RemoveKidBlocker | null = null
  if (!check.ok) {
    if (!BLOCKERS.includes(check.reason)) return null
    blocker = check.reason as RemoveKidBlocker
  }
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

const NOT_ALLOWED = "Only the parent who added this kid can remove them"

/** Remove (delete) a managed kid's account, as described above */
export async function removeKidAccount(admin: SupabaseClient, parentId: string, kidId: string): Promise<RemoveKidResult> {
  const deny = { ok: false as const, status: 403, code: "not_allowed", error: NOT_ALLOWED }
  if (!isUuid(parentId) || !isUuid(kidId) || parentId === kidId) return deny
  const { data: kid } = await admin.from("profiles").select("name, username, status").eq("id", kidId).maybeSingle()
  // Not someone's to remove and not there answer the same, so this can't be
  // used to find out which accounts exist
  if (!kid) return deny
  const kidName = firstName(kid.name, kid.username || "Your kid")

  // A retry after it went through: the database answers with the first result
  if (kid.status === "deleted") return await finish(admin, parentId, kidId, kidName, 0)

  // 0. May it go ahead? The database checks under its locks; nothing touched yet
  const check = await checkRemoval(admin, parentId, kidId)
  if (!check.ok) return refusal(kidName, check.reason, check.deadlock)

  // 1. Their own open posts and jobs sent only to them go, each poster refunded
  let refundedJobs = 0
  let toCancel: OpenJob[]
  try {
    toCancel = await openJobs(admin, kidId)
  } catch (err) {
    // Nothing cancelled yet: stop here rather than guess which jobs are shared
    console.error("[remove-kid] job lookup failed:", err)
    return refusal(kidName, "db_error")
  }
  for (const job of toCancel) {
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

function refusal(kidName: string, reason: string, deadlock = false): RemoveKidResult {
  // A deadlock rolled the whole transaction back: nothing moved
  if (deadlock) {
    return { ok: false, status: 409, code: "busy", error: "Something else is changing their account right now. Please try again." }
  }
  if (reason === "not_allowed" || reason === "not_found") return { ok: false, status: 403, code: "not_allowed", error: NOT_ALLOWED }
  if (BLOCKERS.includes(reason)) return { ok: false, status: 409, code: reason, error: blockerMessage(kidName, reason) }
  if (reason === "open_jobs") {
    // A job was added while this ran: the parent can just try again
    return { ok: false, status: 409, code: reason, error: `${kidName} posted a new job just now. Please try again.` }
  }
  if (reason === "not_a_kid_account") return { ok: false, status: 400, code: reason, error: "This isn't a kid account" }
  if (reason === "db_error") return { ok: false, status: 500, code: reason, error: "Something went wrong. Please try again." }
  return { ok: false, status: 400, code: reason, error: "This account can't be removed" }
}

async function finish(
  admin: SupabaseClient,
  parentId: string,
  kidId: string,
  kidName: string,
  refundedJobs: number,
): Promise<RemoveKidResult> {
  // 2. Sats to the parent, account deleted, links, family rows and pets gone
  const { data, error } = await admin.rpc("remove_kid_account", { p_parent_id: parentId, p_kid_id: kidId, p_check_only: false })
  if (error || !data) {
    console.error("[remove-kid] remove_kid_account failed:", error)
    return refusal(kidName, "db_error", (error as any)?.code === "40P01")
  }
  const r = data as { ok: boolean; reason?: string; moved?: number; repeat?: boolean; device_ids?: string[] }
  if (!r.ok) return refusal(kidName, r.reason || "db_error")
  // 3. Their pets go back to the setup screen at their next check-in
  if (r.device_ids?.length) await markDevicesUnpaired(admin, r.device_ids)
  return { ok: true, moved: r.moved || 0, refundedJobs, repeat: !!r.repeat, kidName }
}
