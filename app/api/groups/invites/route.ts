import { v4 as uuidv4 } from "@/lib/uuid"
import { notifyGroupJoined } from "@/lib/group-joined"
import { adultCaller, approveMembership, isApprovedAdmin, groupById as findGroup, isUuid, joinRole, json } from "@/lib/group-add"

export const dynamic = "force-dynamic"
export const revalidate = 0

/**
 * The signed-in user's group invites (sent from Members > Add).
 *
 * GET                           → { invites: [{ groupId, groupName, family, inviterName, inviterAvatarUrl, createdAt }] }
 * POST { groupId, action }      → action "accept" makes them a member (of a family: a parent),
 *                                 "decline" drops the invite
 *
 * SECURITY: only the invitee, as themselves, answers their own invite; the
 * invite is looked up by the session user, never by a client-sent user id.
 * An invite counts only while the group exists and whoever sent it is still
 * an approved admin of it.
 */

/** Invites returned, and invites read per request (obsolete ones are deleted) */
const MAX_SHOWN = 20
const MAX_SCANNED = 500

const LIMITS: Array<[string, { maxRequests: number; windowMs: number }]> = [
  ["group-invites", { maxRequests: 30, windowMs: 60_000 }],
]

type InviteRow = { id: string; group_id: string; invited_by: string; created_at: string }

export async function GET(request: Request) {
  try {
    const url = new URL(request.url)
    const who = await adultCaller(request, url.searchParams.get("as"), LIMITS)
    if (who.error) return who.error
    const { db, userId } = who

    const { data: rows, error } = await db
      .from("group_invites")
      .select("id, group_id, invited_by, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(MAX_SCANNED)
    if (error) return json({ error: "Something went wrong" }, 500)
    const invites = (rows || []) as InviteRow[]
    if (!invites.length) return json({ invites: [] })

    const groupIds = [...new Set(invites.map((i) => i.group_id))]
    const inviterIds = [...new Set(invites.map((i) => i.invited_by))]
    const [groupsRes, invitersRes, adminsRes, mineRes] = await Promise.all([
      db.from("groups").select("id, name, kind").in("id", groupIds),
      db.from("profiles").select("id, name, avatar_url").in("id", inviterIds),
      db.from("group_members").select("group_id, user_id").in("group_id", groupIds).eq("role", "admin").eq("status", "approved"),
      db.from("group_members").select("group_id").eq("user_id", userId).eq("status", "approved"),
    ])
    // A failed read must not make live invites look obsolete (they'd be deleted)
    if (groupsRes.error || invitersRes.error || adminsRes.error || mineRes.error) {
      return json({ error: "Something went wrong" }, 500)
    }
    const [groups, inviters, admins, mine] = [groupsRes.data, invitersRes.data, adminsRes.data, mineRes.data]
    const groupById = new Map(((groups || []) as Array<{ id: string; name: string; kind: string | null }>).map((g) => [g.id, g]))
    const inviterById = new Map(
      ((inviters || []) as Array<{ id: string; name: string | null; avatar_url: string | null }>).map((p) => [p.id, p]),
    )
    const adminKeys = new Set(((admins || []) as Array<{ group_id: string; user_id: string }>).map((a) => `${a.group_id}:${a.user_id}`))
    const memberOf = new Set(((mine || []) as Array<{ group_id: string }>).map((m) => m.group_id))

    // Live first, then limit: an invite whose group is gone, whose sender is
    // no longer an admin, or for a group they're already in is deleted, so it
    // can't crowd out live ones
    const isLive = (i: InviteRow) => {
      const g = groupById.get(i.group_id)
      return !!g && adminKeys.has(`${i.group_id}:${i.invited_by}`) && !memberOf.has(i.group_id)
    }
    const live = invites.filter(isLive).slice(0, MAX_SHOWN)
    const obsolete = invites.filter((i) => !isLive(i)).map((i) => i.id)
    if (obsolete.length) {
      const { error: dropError } = await db.from("group_invites").delete().in("id", obsolete)
      if (dropError) console.error("[groups/invites] couldn't drop obsolete invites:", dropError)
    }
    return json({
      invites: live.map((i) => ({
        groupId: i.group_id,
        groupName: groupById.get(i.group_id)!.name,
        family: groupById.get(i.group_id)!.kind === "family",
        inviterName: inviterById.get(i.invited_by)?.name ?? null,
        inviterAvatarUrl: inviterById.get(i.invited_by)?.avatar_url ?? null,
        createdAt: i.created_at,
      })),
    })
  } catch (error) {
    console.error("[groups/invites] GET error:", error)
    return json({ error: "Something went wrong" }, 500)
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const who = await adultCaller(request, body?.as, LIMITS)
    if (who.error) return who.error
    const { db, userId } = who
    const groupId = body?.groupId
    const action = body?.action
    if (!isUuid(groupId) || (action !== "accept" && action !== "decline")) {
      return json({ error: "Invalid request" }, 400)
    }

    const { data: invite } = await db
      .from("group_invites")
      .select("id, group_id, invited_by, created_at")
      .eq("group_id", groupId)
      .eq("user_id", userId)
      .maybeSingle()
    if (!invite) return json({ error: "Invite not found" }, 404)
    const dropInvite = () => db.from("group_invites").delete().eq("id", (invite as InviteRow).id)

    if (action === "decline") {
      await dropInvite()
      return json({ state: "declined" })
    }

    const group = await findGroup(db, groupId)
    if (!group || !(await isApprovedAdmin(db, groupId, (invite as InviteRow).invited_by))) {
      await dropInvite()
      return json({ error: "This invite has expired" }, 410)
    }

    const now = new Date().toISOString()
    if (!(await approveMembership(db, groupId, userId, now, joinRole(group)))) return json({ error: "Something went wrong" }, 500)
    await dropInvite()
    await db.from("activities").insert({
      id: uuidv4(),
      user_id: userId,
      type: "group_join_approved",
      related_id: groupId,
      related_table: "groups",
      timestamp: now,
      metadata: { group_name: group.name, status: "approved", family: group.kind === "family" },
    })
    await notifyGroupJoined(db, { group, memberId: userId, actorId: userId, now })
    return json({ state: "added", groupId, groupName: group.name })
  } catch (error) {
    console.error("[groups/invites] POST error:", error)
    return json({ error: "Something went wrong" }, 500)
  }
}
