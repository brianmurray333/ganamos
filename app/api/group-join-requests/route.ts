import { NextResponse } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import { authenticatedRequestClient } from "@/lib/request-auth"
import { createServerSupabaseClient } from "@/lib/supabase"
import { checkRateLimit } from "@/lib/rate-limiter"
import { isActiveProfileStatus } from "@/lib/connected-account-access"
import { MEMBER_JOINED } from "@/lib/group-joined"
import { v4 as uuidv4 } from "@/lib/uuid"

export const dynamic = "force-dynamic"
export const revalidate = 0

/**
 * In-app "<name> wants to join <group>" notices for a group's admins (the
 * email still goes out from app/api/email/group-join-request).
 *
 * GET  → { requests: [{ id, groupId, groupName, family, requesterName, createdAt }] }:
 *        requests to join from the last 24 h, in groups where the caller is
 *        an approved admin, that the caller hasn't seen yet. id is the
 *        group_members row.
 *        Also { joined: [{ id, groupId, groupName, family, memberName }] }:
 *        people who joined those groups in the last 24 h, unseen. id is the
 *        caller's "group_member_joined" activity (lib/group-joined.ts).
 * POST { ids } → marks those requests and joins seen for the caller (at most
 *        20 ids).
 *
 * Seen: each admin gets a "group_join_request_received" activity for a
 * request (the email route adds it). Seen = that activity's metadata has
 * toast_seen_at. Marking one that has no activity yet adds it, already seen.
 *
 * - The admin is always the signed-in user; no group, member or user id is
 *   taken from the client except the ids to mark, and only the caller's own
 *   requests (as GET would list them) are ever marked.
 * - A child account never gets these, even if it is a group's admin.
 * - Reads and writes use the service role, after the checks above.
 */

const WINDOW_MS = 24 * 60 * 60 * 1000
const MAX_IDS = 20
const MAX_ROWS = 200
const RECEIVED = "group_join_request_received"
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v)

export type JoinRequest = {
  id: string
  groupId: string
  groupName: string
  family: boolean
  requesterName: string
  createdAt: string
}
export type GroupJoined = { id: string; groupId: string; groupName: string; family: boolean; memberName: string }
type Recent = JoinRequest & { requesterId: string; sinceMs: number }
type Activity = { id: string; related_id: string; timestamp: string; metadata: Record<string, any> | null }

const json = (body: unknown, status = 200) => {
  const res = NextResponse.json(body, { status })
  res.headers.set("Cache-Control", "no-store")
  return res
}

const ms = (v: unknown) => (typeof v === "string" ? Date.parse(v) || 0 : 0)

/** The groups the caller gets notices for (none for a child account). Null on a failed read. */
async function adminGroupIds(db: SupabaseClient, adminId: string): Promise<string[] | null> {
  const { data: me, error: meError } = await db.from("profiles").select("id, status").eq("id", adminId).limit(1)
  if (meError) return null
  if (!me?.length || !isActiveProfileStatus((me[0] as { status?: string | null }).status)) return []

  // Child accounts never see requests
  const { data: asChild, error: childError } = await db
    .from("connected_accounts")
    .select("id")
    .eq("connected_user_id", adminId)
    .limit(1)
  if (childError) return null
  if (asChild?.length) return []

  const { data: mine, error: mineError } = await db
    .from("group_members")
    .select("group_id")
    .eq("user_id", adminId)
    .eq("role", "admin")
    .eq("status", "approved")
  if (mineError) return null
  return [...new Set((mine || []).map((m: { group_id: string }) => m.group_id))]
}

/** The caller's unseen "someone joined" activities, newest first. Null on a failed read. */
async function unseenJoins(db: SupabaseClient, adminId: string, groupIds: string[]): Promise<Activity[] | null> {
  if (!groupIds.length) return []
  const { data, error } = await db
    .from("activities")
    .select("id, related_id, timestamp, metadata")
    .eq("user_id", adminId)
    .eq("type", MEMBER_JOINED)
    .in("related_id", groupIds)
    .gte("timestamp", new Date(Date.now() - WINDOW_MS).toISOString())
    .limit(MAX_ROWS)
  if (error) return null
  return ((data || []) as Activity[])
    .filter((a) => !a.metadata?.toast_seen_at)
    .sort((a, b) => ms(b.timestamp) - ms(a.timestamp))
}

/** Recent pending requests in the caller's groups (seen or not). Null on a failed read. */
async function recentRequests(db: SupabaseClient, adminId: string, groupIds: string[]): Promise<Recent[] | null> {
  if (!groupIds.length) return []

  const sinceMs = Date.now() - WINDOW_MS
  const { data: rows, error: rowsError } = await db
    .from("group_members")
    .select("id, group_id, user_id, status, created_at, updated_at")
    .in("group_id", groupIds)
    .eq("status", "pending")
    .gte("updated_at", new Date(sinceMs).toISOString())
    .limit(MAX_ROWS)
  if (rowsError) return null
  type Row = { id: string; group_id: string; user_id: string; status: string; created_at: string | null; updated_at: string | null }
  const pending = ((rows || []) as Row[])
    .map((r) => ({ ...r, sinceMs: Math.max(ms(r.created_at), ms(r.updated_at)) }))
    .filter((r) => r.status === "pending" && r.user_id !== adminId && r.sinceMs >= sinceMs)
  if (!pending.length) return []

  const [groupsRes, peopleRes] = await Promise.all([
    db.from("groups").select("id, name, kind").in("id", [...new Set(pending.map((r) => r.group_id))]),
    db.from("profiles").select("id, name, status").in("id", [...new Set(pending.map((r) => r.user_id))]),
  ])
  if (groupsRes.error || peopleRes.error) return null
  const groups = new Map(((groupsRes.data || []) as any[]).map((g) => [g.id, g]))
  const people = new Map(((peopleRes.data || []) as any[]).map((p) => [p.id, p]))

  return pending
    .filter((r) => groups.has(r.group_id) && people.has(r.user_id) && isActiveProfileStatus(people.get(r.user_id).status))
    .sort((a, b) => b.sinceMs - a.sinceMs)
    .map((r) => ({
      id: r.id,
      groupId: r.group_id,
      groupName: groups.get(r.group_id).name || "",
      family: groups.get(r.group_id).kind === "family",
      requesterName: people.get(r.user_id).name || "",
      requesterId: r.user_id,
      createdAt: new Date(r.sinceMs).toISOString(),
      sinceMs: r.sinceMs,
    }))
}

/** The caller's "request received" activities for these requests */
async function activitiesFor(db: SupabaseClient, adminId: string, reqs: Recent[]): Promise<Activity[] | null> {
  if (!reqs.length) return []
  const { data, error } = await db
    .from("activities")
    .select("id, related_id, timestamp, metadata")
    .eq("user_id", adminId)
    .eq("type", RECEIVED)
    .in("related_id", [...new Set(reqs.map((r) => r.groupId))])
    .gte("timestamp", new Date(Math.min(...reqs.map((r) => r.sinceMs))).toISOString())
    .limit(MAX_ROWS * 2)
  if (error) return null
  return (data || []) as Activity[]
}

/** The activities for one request (this time it went pending, by this person) */
const matching = (acts: Activity[], r: Recent) =>
  acts.filter((a) => a.related_id === r.groupId && a.metadata?.requester_id === r.requesterId && ms(a.timestamp) >= r.sinceMs)

const isSeen = (acts: Activity[], r: Recent) => matching(acts, r).some((a) => !!a.metadata?.toast_seen_at)

async function caller(request: Request) {
  const { user } = await authenticatedRequestClient(request)
  if (!user?.id) return { error: json({ error: "Unauthorized" }, 401) }
  const limit = checkRateLimit(`group-join-requests:${user.id}`, { windowMs: 60_000, maxRequests: 30 })
  if (!limit.allowed) return { error: json({ error: "Too many requests" }, 429) }
  return { adminId: user.id as string }
}

const view = ({ id, groupId, groupName, family, requesterName, createdAt }: Recent): JoinRequest => ({
  id,
  groupId,
  groupName,
  family,
  requesterName,
  createdAt,
})

export async function GET(request: Request) {
  try {
    const who = await caller(request)
    if (who.error) return who.error
    const db = createServerSupabaseClient()
    const groupIds = await adminGroupIds(db, who.adminId)
    if (!groupIds) return json({ error: "Internal server error" }, 500)
    const [reqs, joins] = await Promise.all([
      recentRequests(db, who.adminId, groupIds),
      unseenJoins(db, who.adminId, groupIds),
    ])
    if (!reqs || !joins) return json({ error: "Internal server error" }, 500)
    const acts = await activitiesFor(db, who.adminId, reqs)
    if (!acts) return json({ error: "Internal server error" }, 500)
    const joined: GroupJoined[] = joins.map((a) => ({
      id: a.id,
      groupId: a.related_id,
      groupName: a.metadata?.group_name || "",
      family: !!a.metadata?.family,
      memberName: a.metadata?.member_name || "",
    }))
    return json({ requests: reqs.filter((r) => !isSeen(acts, r)).map(view), joined })
  } catch (error) {
    console.error("[Join Requests] GET error:", error)
    return json({ error: "Internal server error" }, 500)
  }
}

export async function POST(request: Request) {
  try {
    const who = await caller(request)
    if (who.error) return who.error
    const body = await request.json().catch(() => null)
    const raw = (body as { ids?: unknown } | null)?.ids
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_IDS || !raw.every(isUuid)) {
      return json({ error: "ids must be 1-20 ids" }, 400)
    }
    const wanted = new Set((raw as string[]).map((id) => id.toLowerCase()))

    const db = createServerSupabaseClient()
    const groupIds = await adminGroupIds(db, who.adminId)
    if (!groupIds) return json({ error: "Internal server error" }, 500)
    const [reqs, joins] = await Promise.all([
      recentRequests(db, who.adminId, groupIds),
      unseenJoins(db, who.adminId, groupIds),
    ])
    if (!reqs || !joins) return json({ error: "Internal server error" }, 500)
    const own = reqs.filter((r) => wanted.has(r.id.toLowerCase()))
    const acts = await activitiesFor(db, who.adminId, own)
    if (!acts) return json({ error: "Internal server error" }, 500)

    const now = new Date().toISOString()
    let marked = 0
    for (const a of joins.filter((j) => wanted.has(j.id.toLowerCase()))) {
      const { error } = await db
        .from("activities")
        .update({ metadata: { ...(a.metadata || {}), toast_seen_at: now } })
        .eq("id", a.id)
        .eq("user_id", who.adminId)
      if (error) {
        console.error("[Join Requests] Couldn't mark a join seen:", error)
        return json({ error: "Internal server error" }, 500)
      }
      marked++
    }
    for (const r of own) {
      if (isSeen(acts, r)) continue
      const act = matching(acts, r)[0]
      const { error } = act
        ? await db
            .from("activities")
            .update({ metadata: { ...(act.metadata || {}), toast_seen_at: now } })
            .eq("id", act.id)
            .eq("user_id", who.adminId)
        : await db.from("activities").insert({
            id: uuidv4(),
            user_id: who.adminId,
            type: RECEIVED,
            related_id: r.groupId,
            related_table: "groups",
            timestamp: now,
            metadata: {
              group_name: r.groupName,
              requester_name: r.requesterName || "Someone",
              requester_id: r.requesterId,
              status: "pending",
              toast_seen_at: now,
            },
          })
      if (error) {
        console.error("[Join Requests] Couldn't mark seen:", error)
        return json({ error: "Internal server error" }, 500)
      }
      marked++
    }
    return json({ success: true, marked })
  } catch (error) {
    console.error("[Join Requests] POST error:", error)
    return json({ error: "Internal server error" }, 500)
  }
}
