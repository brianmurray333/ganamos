/**
 * Shared server-side rules for adding people to a group
 * (app/api/groups/add-member) and answering invites (app/api/groups/invites).
 *
 * SECURITY
 * - The acting user is always the verified session user. A "viewing as"
 *   account id from the client (`as`) only ever makes a request fail: kids
 *   don't add people or answer invites.
 * - A child account (connected_accounts.connected_user_id) never acts here.
 * - "Own kid" means a connected_accounts row with the caller as the primary
 *   (written only by the server). Only those may be added directly; every
 *   other person gets an invite and joins only when they accept it. Other
 *   people's child accounts are neither listed nor invited.
 * - A family's invites are for parents only: no child account (not even the
 *   caller's own) is listed or invited. Kids join a family as accounts.
 * - group_invites is server-only, so all reads and writes use the
 *   service-role client after these checks.
 */

import { NextResponse } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import { authenticatedRequestClient } from "@/lib/request-auth"
import { createServerSupabaseClient } from "@/lib/supabase"
import { checkRateLimit, type RateLimitConfig } from "@/lib/rate-limiter"
import { isActiveProfileStatus } from "@/lib/connected-account-access"

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v)

export type MemberState = "added" | "invited" | "requested" | null

export type Person = {
  id: string
  name: string | null
  username: string | null
  avatarUrl: string | null
  /** The caller's own child account: added directly, not invited */
  kid: boolean
  state: MemberState
}

export const json = (body: unknown, status = 200) => {
  const res = NextResponse.json(body, { status })
  res.headers.set("Cache-Control", "no-store")
  return res
}

export const serviceClient = () =>
  createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY }) as unknown as SupabaseClient

type Caller = { userId: string; db: SupabaseClient; error?: undefined } | { error: Response }

/**
 * The signed-in, active, adult account acting for itself.
 * `limits` are checked per user before any database work.
 */
export async function adultCaller(
  request: Request,
  asParam: unknown,
  limits: Array<[key: string, config: RateLimitConfig]>,
): Promise<Caller> {
  const { user } = await authenticatedRequestClient(request)
  if (!user?.id) return { error: json({ error: "Unauthorized" }, 401) }
  // Viewing as a kid: kids don't do this
  if (asParam !== undefined && asParam !== null && asParam !== "" && asParam !== user.id) {
    return { error: json({ error: "Not allowed" }, 403) }
  }
  for (const [key, config] of limits) {
    if (!checkRateLimit(`${key}:${user.id}`, config).allowed) {
      return { error: json({ error: "Too many requests" }, 429) }
    }
  }
  const db = serviceClient()
  const [{ data: me, error: meError }, { data: parentLinks, error: linkError }] = await Promise.all([
    db.from("profiles").select("id, status").eq("id", user.id).limit(1),
    db.from("connected_accounts").select("id").eq("connected_user_id", user.id).limit(1),
  ])
  if (meError || linkError) return { error: json({ error: "Something went wrong" }, 500) }
  if (!me?.length || !isActiveProfileStatus((me[0] as { status?: string | null }).status)) {
    return { error: json({ error: "Not allowed" }, 403) }
  }
  // A child account
  if (parentLinks?.length) return { error: json({ error: "Not allowed" }, 403) }
  return { userId: user.id as string, db }
}

export type GroupRow = { id: string; name: string; kind: string | null }

export async function groupById(db: SupabaseClient, groupId: string): Promise<GroupRow | null> {
  const { data } = await db.from("groups").select("id, name, kind").eq("id", groupId).maybeSingle()
  return (data as GroupRow | null) ?? null
}

/**
 * Whoever joins a family this way is a parent, so an admin of it, as when one
 * asks to join with the family's link (app/api/groups/member-action). That
 * links them to the family's kids, and theirs to its parents
 * (ganamos_sync_family_links), so both sides have to agree: a parent invites,
 * and they accept.
 */
export const joinRole = (group: GroupRow): "admin" | "member" => (group.kind === "family" ? "admin" : "member")

export async function isApprovedAdmin(db: SupabaseClient, groupId: string, userId: string): Promise<boolean> {
  const { data, error } = await db
    .from("group_members")
    .select("role, status")
    .eq("group_id", groupId)
    .eq("user_id", userId)
    .maybeSingle()
  if (error || !data) return false
  return (data as { role: string }).role === "admin" && (data as { status: string }).status === "approved"
}

/** The caller's own active child accounts. */
export async function ownKidIds(db: SupabaseClient, callerId: string): Promise<Set<string>> {
  const { data: links } = await db.from("connected_accounts").select("connected_user_id").eq("primary_user_id", callerId)
  const ids = [...new Set(((links || []) as Array<{ connected_user_id: string }>).map((l) => l.connected_user_id))].filter(
    (id) => id && id !== callerId,
  )
  if (!ids.length) return new Set()
  const { data: kids } = await db.from("profiles").select("id, status").in("id", ids)
  return new Set(
    ((kids || []) as Array<{ id: string; status?: string | null }>).filter((k) => isActiveProfileStatus(k.status)).map((k) => k.id),
  )
}

/** Of `ids`, the child accounts (anyone's). */
export async function childAccountIds(db: SupabaseClient, ids: string[]): Promise<Set<string> | null> {
  if (!ids.length) return new Set()
  const { data, error } = await db.from("connected_accounts").select("connected_user_id").in("connected_user_id", ids)
  if (error) return null
  return new Set(((data || []) as Array<{ connected_user_id: string }>).map((r) => r.connected_user_id))
}

type ProfileRow = { id: string; name: string | null; username: string | null; avatar_url: string | null; status?: string | null }

/**
 * Profiles as picker rows, with where each stands in the group. Leaves out
 * the caller, inactive accounts and other people's child accounts.
 */
export async function toPeople(
  db: SupabaseClient,
  groupId: string,
  callerId: string,
  profiles: ProfileRow[],
  kids: Set<string>,
): Promise<Person[] | null> {
  const candidates = profiles.filter((p) => p.id !== callerId && isActiveProfileStatus(p.status))
  const ids = candidates.map((p) => p.id)
  if (!ids.length) return []
  const children = await childAccountIds(db, ids)
  if (!children) return null
  const allowed = candidates.filter((p) => !children.has(p.id) || kids.has(p.id))
  if (!allowed.length) return []
  const allowedIds = allowed.map((p) => p.id)
  const [{ data: rows, error: rowsError }, { data: invites, error: invitesError }] = await Promise.all([
    db.from("group_members").select("user_id, status").eq("group_id", groupId).in("user_id", allowedIds),
    db.from("group_invites").select("user_id").eq("group_id", groupId).in("user_id", allowedIds),
  ])
  if (rowsError || invitesError) return null
  const status = new Map(((rows || []) as Array<{ user_id: string; status: string }>).map((r) => [r.user_id, r.status]))
  const invited = new Set(((invites || []) as Array<{ user_id: string }>).map((r) => r.user_id))
  return allowed.map((p) => {
    const s = status.get(p.id)
    const state: MemberState =
      s === "approved" ? "added" : s === "pending" ? "requested" : invited.has(p.id) ? "invited" : null
    return { id: p.id, name: p.name ?? null, username: p.username ?? null, avatarUrl: p.avatar_url ?? null, kid: kids.has(p.id), state }
  })
}

export const PROFILE_COLUMNS = "id, name, username, avatar_url, status"

/**
 * Make `userId` an approved member of `groupId` (service role): updates
 * their row if they have one (a request, or a past removal), else adds one.
 * A row added at the same moment by another request is picked up and updated.
 */
export async function approveMembership(
  db: SupabaseClient,
  groupId: string,
  userId: string,
  now: string,
  role: "admin" | "member" = "member",
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data: existing, error: readError } = await db
      .from("group_members")
      .select("id, status")
      .eq("group_id", groupId)
      .eq("user_id", userId)
      .maybeSingle()
    if (readError) return false
    const row = existing as { id: string; status: string } | null
    if (row?.status === "approved") return true
    if (row) {
      const { error } = await db
        .from("group_members")
        .update({ status: "approved", role, updated_at: now })
        .eq("id", row.id)
      return !error
    }
    const { error } = await db
      .from("group_members")
      .insert({ group_id: groupId, user_id: userId, role, status: "approved", created_at: now, updated_at: now })
    if (!error) return true
    if ((error as { code?: string }).code !== "23505") return false
  }
  return false
}
