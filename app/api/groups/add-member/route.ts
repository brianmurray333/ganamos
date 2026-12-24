import type { SupabaseClient } from "@supabase/supabase-js"
import { v4 as uuidv4 } from "@/lib/uuid"
import { sendGroupInviteEmail } from "@/lib/transaction-emails"
import {
  PROFILE_COLUMNS,
  adultCaller,
  approveMembership,
  isApprovedAdmin,
  isUuid,
  json,
  ownKidIds,
  groupById,
  toPeople,
  type GroupRow,
} from "@/lib/group-add"
import { notifyGroupJoined } from "@/lib/group-joined"
import { isActiveProfileStatus } from "@/lib/connected-account-access"

export const dynamic = "force-dynamic"
export const revalidate = 0

/**
 * Adding people to a group, for its approved admins (the group sheet's
 * Members > Add).
 *
 * GET    ?groupId=          → { suggestions, invited }: the caller's family
 *                             and own kids, and the group's open invites
 * GET    ?groupId=&q=       → { results }: people by username (at most 10)
 *                             For a family: parents only (nobody's kids), and
 *                             suggestions are the open invites
 * POST   { groupId, userId } → { state }: "added" for the caller's own kid,
 *                             "invited" for anyone else (they join when they
 *                             accept), or where they already stand
 * DELETE ?groupId=&userId=  → cancels an open invite
 *
 * See lib/group-add.ts for the rules. In short: only an approved admin acting
 * as themselves; only their own kids are added directly; nobody else is put in
 * a group without accepting; other people's child accounts never show up.
 * People are shown with what the app already shows: name, username, avatar.
 */

const MAX_RESULTS = 10
const MAX_OPEN_INVITES = 50
const SEARCH_LIMITS: Array<[string, { maxRequests: number; windowMs: number }]> = [
  ["group-add:search", { maxRequests: 30, windowMs: 60_000 }],
]
const ADD_LIMITS: Array<[string, { maxRequests: number; windowMs: number }]> = [
  ["group-add:add", { maxRequests: 20, windowMs: 60_000 }],
  ["group-add:add-hour", { maxRequests: 60, windowMs: 60 * 60_000 }],
]

type Admin = { userId: string; db: SupabaseClient; group: GroupRow }

async function groupAdmin(
  request: Request,
  groupId: unknown,
  asParam: unknown,
  limits: typeof ADD_LIMITS,
): Promise<Admin | { error: Response }> {
  const who = await adultCaller(request, asParam, limits)
  if (who.error) return { error: who.error }
  if (!isUuid(groupId)) return { error: json({ error: "Invalid request" }, 400) }
  const group = await groupById(who.db, groupId)
  // Same answer for a missing group and one the caller doesn't run
  if (!group || !(await isApprovedAdmin(who.db, groupId, who.userId))) {
    return { error: json({ error: "Not allowed" }, 403) }
  }
  return { userId: who.userId, db: who.db, group }
}

/** Search text: a username fragment, without @ */
function searchText(raw: string | null): string | null {
  const q = (raw || "").trim().replace(/^@/, "")
  if (q.length < 2 || q.length > 32 || !/^[a-z0-9_.-]+$/i.test(q)) return null
  return q
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url)
    const hasQuery = url.searchParams.has("q")
    const q = hasQuery ? searchText(url.searchParams.get("q")) : null
    const admin = await groupAdmin(request, url.searchParams.get("groupId"), url.searchParams.get("as"), SEARCH_LIMITS)
    if ("error" in admin) return admin.error
    const { db, userId, group } = admin
    if (hasQuery && !q) return json({ error: "Invalid search" }, 400)

    // A family adds parents here, never kids
    const isFamily = group.kind === "family"
    const kids = isFamily ? new Set<string>() : await ownKidIds(db, userId)

    if (q) {
      // ilike wildcards in the text are literal
      const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
      const { data, error } = await db.from("profiles").select(PROFILE_COLUMNS).ilike("username", pattern).limit(25)
      if (error) return json({ error: "Something went wrong" }, 500)
      const people = await toPeople(db, group.id, userId, (data || []) as any[], kids)
      if (!people) return json({ error: "Something went wrong" }, 500)
      return json({ results: people.slice(0, MAX_RESULTS) })
    }

    // Suggestions: the caller's family (co-parents, then kids) and own kids
    const { data: mine } = await db.from("group_members").select("group_id").eq("user_id", userId).eq("status", "approved")
    const myGroupIds = ((mine || []) as Array<{ group_id: string }>).map((r) => r.group_id)
    let familyIds: string[] = []
    if (!isFamily && myGroupIds.length) {
      const { data: fams } = await db.from("groups").select("id").in("id", myGroupIds).eq("kind", "family")
      const famIds = ((fams || []) as Array<{ id: string }>).map((f) => f.id)
      if (famIds.length) {
        const { data: rows } = await db.from("group_members").select("user_id").in("group_id", famIds).eq("status", "approved")
        familyIds = ((rows || []) as Array<{ user_id: string }>).map((r) => r.user_id)
      }
    }
    const ids = [...new Set([...familyIds, ...kids])].filter((id) => id !== userId)
    const { data: invites, error: invitesError } = await db.from("group_invites").select("user_id").eq("group_id", group.id)
    if (invitesError) return json({ error: "Something went wrong" }, 500)
    const invitedIds = ((invites || []) as Array<{ user_id: string }>).map((r) => r.user_id)

    const all = [...new Set([...ids, ...invitedIds])]
    const { data: profiles, error } = all.length
      ? await db.from("profiles").select(PROFILE_COLUMNS).in("id", all)
      : { data: [], error: null }
    if (error) return json({ error: "Something went wrong" }, 500)
    const people = await toPeople(db, group.id, userId, (profiles || []) as any[], kids)
    if (!people) return json({ error: "Something went wrong" }, 500)

    const byName = (a: { name: string | null }, b: { name: string | null }) => (a.name || "").localeCompare(b.name || "")
    // A family's own members are already on its sheet: show who's been invited
    const wanted = new Set(isFamily ? invitedIds : ids)
    const suggestions = people
      .filter((p) => wanted.has(p.id))
      .sort((a, b) => (a.kid === b.kid ? byName(a, b) : a.kid ? 1 : -1))
    const invited = people.filter((p) => p.state === "invited").sort(byName)
    return json({ suggestions, invited })
  } catch (error) {
    console.error("[groups/add-member] GET error:", error)
    return json({ error: "Something went wrong" }, 500)
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const admin = await groupAdmin(request, body?.groupId, body?.as, ADD_LIMITS)
    if ("error" in admin) return admin.error
    const { db, userId: callerId, group } = admin
    const targetId = body?.userId
    if (!isUuid(targetId) || targetId === callerId) return json({ error: "Invalid request" }, 400)

    const { data: target } = await db.from("profiles").select("id, name, email, status").eq("id", targetId).maybeSingle()
    if (!target || !isActiveProfileStatus((target as { status?: string | null }).status)) {
      return json({ error: "Not found" }, 404)
    }

    // A child account: only the caller's own kid, and then directly
    const { data: links, error: linksError } = await db
      .from("connected_accounts")
      .select("primary_user_id")
      .eq("connected_user_id", targetId)
    if (linksError) return json({ error: "Something went wrong" }, 500)
    const parents = ((links || []) as Array<{ primary_user_id: string }>).map((l) => l.primary_user_id)
    const isChild = parents.length > 0
    if (isChild && (group.kind === "family" || !parents.includes(callerId))) return json({ error: "Not allowed" }, 403)

    const { data: existing } = await db
      .from("group_members")
      .select("id, status")
      .eq("group_id", group.id)
      .eq("user_id", targetId)
      .maybeSingle()
    const row = existing as { id: string; status: string } | null
    if (row?.status === "approved") return json({ state: "added" })

    const now = new Date().toISOString()

    if (isChild) {
      if (!(await approveMembership(db, group.id, targetId, now))) return json({ error: "Something went wrong" }, 500)
      await db.from("group_invites").delete().eq("group_id", group.id).eq("user_id", targetId)
      await db.from("activities").insert({
        id: uuidv4(),
        user_id: targetId,
        type: "group_join_approved",
        related_id: group.id,
        related_table: "groups",
        timestamp: now,
        metadata: { group_name: group.name, status: "approved" },
      })
      await notifyGroupJoined(db, { group, memberId: targetId, actorId: callerId, now })
      return json({ state: "added" })
    }

    // Anyone else: an invite they accept. A request to join is the admin's
    // to approve instead.
    if (row?.status === "pending") return json({ state: "requested" })

    const { data: open, error: openError } = await db.from("group_invites").select("user_id").eq("group_id", group.id)
    if (openError) return json({ error: "Something went wrong" }, 500)
    const openIds = ((open || []) as Array<{ user_id: string }>).map((r) => r.user_id)
    if (openIds.includes(targetId)) return json({ state: "invited" })
    if (openIds.length >= MAX_OPEN_INVITES) return json({ error: "Too many open invites" }, 429)

    const { error: insertError } = await db
      .from("group_invites")
      .insert({ group_id: group.id, user_id: targetId, invited_by: callerId, created_at: now })
    if (insertError) {
      if ((insertError as { code?: string }).code === "23505") return json({ state: "invited" })
      console.error("[groups/add-member] invite failed:", insertError)
      return json({ error: "Something went wrong" }, 500)
    }

    const { data: inviter } = await db.from("profiles").select("name").eq("id", callerId).maybeSingle()
    const inviterName = ((inviter as { name?: string | null } | null)?.name || "").trim() || "Someone"
    const { error: activityError } = await db.from("activities").insert({
      id: uuidv4(),
      user_id: targetId,
      type: "group_invite_received",
      related_id: group.id,
      related_table: "groups",
      timestamp: now,
      metadata: { group_name: group.name, inviter_name: inviterName, family: group.kind === "family" },
    })
    if (activityError) console.error("[groups/add-member] activity failed:", activityError)

    const email = (target as { email?: string | null }).email
    if (email && !email.toLowerCase().endsWith("@ganamos.app")) {
      try {
        await sendGroupInviteEmail({
          toEmail: email,
          inviteeName: (target as { name?: string | null }).name || "",
          inviterName,
          groupName: group.name,
          groupId: group.id,
          family: group.kind === "family",
        })
      } catch (e) {
        console.error("[groups/add-member] email failed:", e)
      }
    }
    return json({ state: "invited" })
  } catch (error) {
    console.error("[groups/add-member] POST error:", error)
    return json({ error: "Something went wrong" }, 500)
  }
}

export async function DELETE(request: Request) {
  try {
    const url = new URL(request.url)
    const admin = await groupAdmin(request, url.searchParams.get("groupId"), url.searchParams.get("as"), ADD_LIMITS)
    if ("error" in admin) return admin.error
    const targetId = url.searchParams.get("userId")
    if (!isUuid(targetId)) return json({ error: "Invalid request" }, 400)
    const { error } = await admin.db.from("group_invites").delete().eq("group_id", admin.group.id).eq("user_id", targetId)
    if (error) return json({ error: "Something went wrong" }, 500)
    return json({ success: true })
  } catch (error) {
    console.error("[groups/add-member] DELETE error:", error)
    return json({ error: "Something went wrong" }, 500)
  }
}
