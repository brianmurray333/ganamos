import { NextResponse } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import { authenticatedRequestClient } from "@/lib/request-auth"
import { createServerSupabaseClient } from "@/lib/supabase"
import { checkRateLimit } from "@/lib/rate-limiter"
import { isActiveProfileStatus } from "@/lib/connected-account-access"

export const dynamic = "force-dynamic"
export const revalidate = 0

/**
 * In-app "<kid> wants more jobs" notices for a parent (the email still goes
 * out from app/api/device/ask-for-jobs).
 *
 * GET  → { asks: [{ id, childId, childName, createdAt }] }: asks from the
 *        last 24 h by the caller's active kids that the caller hasn't seen.
 * POST { askIds } → marks those asks seen for the caller (at most 20 ids).
 *
 * SECURITY
 * - The parent is always the signed-in user; no kid or parent id is taken
 *   from the client. Kids are the caller's connected_accounts children that
 *   are active (the rule getAskParents uses to email them), and the caller
 *   must be active too.
 * - job_asks and job_ask_seen have no RLS policies (server-only), so reads
 *   and writes go through the service-role client after these checks.
 * - POST only marks asks that GET would show this caller (own kids, 24 h);
 *   any other id is ignored.
 */

const WINDOW_MS = 24 * 60 * 60 * 1000
const MAX_IDS = 20
const MAX_ASKS = 50
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v)

type Ask = { id: string; childId: string; childName: string; createdAt: string }

const json = (body: unknown, status = 200) => {
  const res = NextResponse.json(body, { status })
  res.headers.set("Cache-Control", "no-store")
  return res
}

/** Recent asks by the parent's active kids (seen or not). Fails closed (empty). */
async function recentAsks(db: SupabaseClient, parentId: string): Promise<Ask[] | null> {
  const { data: me, error: meError } = await db.from("profiles").select("id, status").eq("id", parentId).limit(1)
  if (meError) return null
  if (!me?.length || !isActiveProfileStatus((me[0] as { status?: string | null }).status)) return []

  const { data: links, error: linksError } = await db
    .from("connected_accounts")
    .select("connected_user_id")
    .eq("primary_user_id", parentId)
  if (linksError) return null
  const kidIds = [...new Set((links || []).map((l: { connected_user_id: string }) => l.connected_user_id))].filter(
    (id) => !!id && id !== parentId
  )
  if (!kidIds.length) return []

  const { data: kids, error: kidsError } = await db.from("profiles").select("id, name, status").in("id", kidIds)
  if (kidsError) return null
  const names = new Map<string, string>()
  for (const k of (kids || []) as Array<{ id: string; name: string | null; status?: string | null }>) {
    if (isActiveProfileStatus(k.status)) names.set(k.id, k.name || "")
  }
  if (!names.size) return []

  const since = new Date(Date.now() - WINDOW_MS).toISOString()
  const { data: asks, error: asksError } = await db
    .from("job_asks")
    .select("id, child_id, created_at")
    .in("child_id", [...names.keys()])
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(MAX_ASKS)
  if (asksError) return null
  return ((asks || []) as Array<{ id: string; child_id: string; created_at: string }>)
    .filter((a) => names.has(a.child_id) && new Date(a.created_at).getTime() >= Date.now() - WINDOW_MS)
    .map((a) => ({ id: a.id, childId: a.child_id, childName: names.get(a.child_id) || "", createdAt: a.created_at }))
}

async function seenIds(db: SupabaseClient, parentId: string, askIds: string[]): Promise<Set<string> | null> {
  if (!askIds.length) return new Set()
  const { data, error } = await db.from("job_ask_seen").select("ask_id").eq("parent_id", parentId).in("ask_id", askIds)
  if (error) return null
  return new Set(((data || []) as Array<{ ask_id: string }>).map((r) => r.ask_id))
}

async function caller(request: Request) {
  const { user } = await authenticatedRequestClient(request)
  if (!user?.id) return { error: json({ error: "Unauthorized" }, 401) }
  const limit = checkRateLimit(`job-asks:${user.id}`, { windowMs: 60_000, maxRequests: 30 })
  if (!limit.allowed) return { error: json({ error: "Too many requests" }, 429) }
  return { parentId: user.id as string }
}

export async function GET(request: Request) {
  try {
    const who = await caller(request)
    if (who.error) return who.error
    const db = createServerSupabaseClient()
    const asks = await recentAsks(db, who.parentId)
    if (!asks) return json({ error: "Internal server error" }, 500)
    const seen = await seenIds(db, who.parentId, asks.map((a) => a.id))
    if (!seen) return json({ error: "Internal server error" }, 500)
    return json({ asks: asks.filter((a) => !seen.has(a.id)) })
  } catch (error) {
    console.error("[Job Asks] GET error:", error)
    return json({ error: "Internal server error" }, 500)
  }
}

export async function POST(request: Request) {
  try {
    const who = await caller(request)
    if (who.error) return who.error
    const body = await request.json().catch(() => null)
    const raw = (body as { askIds?: unknown } | null)?.askIds
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_IDS || !raw.every(isUuid)) {
      return json({ error: "askIds must be 1-20 ids" }, 400)
    }
    const wanted = new Set((raw as string[]).map((id) => id.toLowerCase()))

    const db = createServerSupabaseClient()
    const asks = await recentAsks(db, who.parentId)
    if (!asks) return json({ error: "Internal server error" }, 500)
    const own = asks.filter((a) => wanted.has(a.id.toLowerCase())).map((a) => a.id)
    const seen = await seenIds(db, who.parentId, own)
    if (!seen) return json({ error: "Internal server error" }, 500)
    const toMark = own.filter((id) => !seen.has(id))
    if (toMark.length) {
      const { error } = await db.from("job_ask_seen").insert(toMark.map((ask_id) => ({ ask_id, parent_id: who.parentId })))
      // 23505: marked at the same moment from another tab or device
      if (error && (error as { code?: string }).code !== "23505") {
        console.error("[Job Asks] Couldn't mark seen:", error)
        return json({ error: "Internal server error" }, 500)
      }
    }
    return json({ success: true, marked: toMark.length })
  } catch (error) {
    console.error("[Job Asks] POST error:", error)
    return json({ error: "Internal server error" }, 500)
  }
}
