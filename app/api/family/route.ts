import { NextResponse } from "next/server"
import { isGameLimitChoice, isUsableGameDay } from "@/lib/game-time"
import { quietHoursFromRow } from "@/lib/quiet-hours"
import { cookies } from "next/headers"
import { createRouteHandlerClient } from "@supabase/auth-helpers-nextjs"
import { createServerSupabaseClient } from "@/lib/supabase"

export const dynamic = "force-dynamic"

/**
 * The signed-in user's family: members with their jobs and sats, and the
 * family's recent activity. Creates the family on first use (and
 * adds any new kids) through ganamos_ensure_family(), which runs as the
 * caller, so a family is only ever the caller's own.
 *
 * Balances: the kids' for everyone in the family; the parents' only for
 * the parents (and your own for you), never for a kid.
 */
export async function GET(request: Request) {
  const supabase = createRouteHandlerClient({ cookies })
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
  }

  const admin = createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY })
  const url = new URL(request.url)

  // ?as=<kid>: a parent viewing as one of their own child accounts sees that
  // kid's family the way the kid does: read-only
  const asParam = url.searchParams.get("as")
  const viewingAs = !!asParam && asParam !== user.id
  const viewerId = viewingAs ? asParam! : user.id
  let familyId: string | null = null
  if (viewingAs) {
    const { data: link } = await admin
      .from("connected_accounts")
      .select("id")
      .eq("primary_user_id", user.id)
      .eq("connected_user_id", viewerId)
      .limit(1)
    if (!link || link.length === 0) {
      return NextResponse.json({ success: false, error: "Not allowed" }, { status: 403 })
    }
    // Make sure the signed-in parent's family exists and holds their kids
    // (this runs as the parent, so it only ever touches their own family)
    const { error: ensureError } = await supabase.rpc("ganamos_ensure_family")
    if (ensureError) console.error("[family] ensure (as kid) failed:", ensureError)
    const { data: rows } = await admin
      .from("group_members")
      .select("group_id, created_at, groups!inner(kind)")
      .eq("user_id", viewerId)
      .eq("status", "approved")
      .eq("groups.kind", "family")
      .order("created_at", { ascending: true })
      .limit(1)
    familyId = (rows?.[0] as any)?.group_id ?? null
  } else {
    const { data, error: ensureError } = await supabase.rpc("ganamos_ensure_family")
    if (ensureError) {
      console.error("[family] ensure failed:", ensureError)
      return NextResponse.json({ success: false, error: "Failed to load your family" }, { status: 500 })
    }
    familyId = data ?? null
  }
  if (!familyId) {
    return NextResponse.json({ success: true, family: null })
  }

  // ?only=roles: just who's a parent and who's a kid (pet setup's "Who's this
  // pet for?"), without the stats, activity and games below. Same members
  // and roles as the full answer, nothing more; fewer round trips.
  if (url.searchParams.get("only") === "roles") {
    const { data: rows } = await admin
      .from("group_members")
      .select("user_id, role, status")
      .eq("group_id", familyId)
      .eq("status", "approved")
    const approvedRows = rows || []
    if (!approvedRows.some((m: any) => m.user_id === viewerId)) {
      return NextResponse.json({ success: false, error: "Not a member of this family" }, { status: 403 })
    }
    const ids = approvedRows.map((m: any) => m.user_id as string)
    const { data: links } = await admin.from("connected_accounts").select("connected_user_id").in("primary_user_id", ids)
    const kidSet = new Set((links || []).map((c: any) => c.connected_user_id as string))
    return NextResponse.json({
      success: true,
      family: {
        members: approvedRows.map((m: any) => ({
          id: m.user_id,
          role: m.role !== "admin" && kidSet.has(m.user_id) ? "kid" : "parent",
        })),
      },
    })
  }

  // Belt and braces: the viewer must be an approved member of this family
  const { data: me } = await admin
    .from("group_members")
    .select("role, status")
    .eq("group_id", familyId)
    .eq("user_id", viewerId)
    .maybeSingle()
  if (!me || me.status !== "approved") {
    return NextResponse.json({ success: false, error: "Not a member of this family" }, { status: 403 })
  }
  // Viewing as a kid is always read-only
  const isAdmin = !viewingAs && me.role === "admin"

  const { data: family } = await admin
    .from("groups")
    .select("id, name, created_by, invite_code")
    .eq("id", familyId)
    .single()
  if (!family) {
    return NextResponse.json({ success: false, error: "Family not found" }, { status: 404 })
  }
  // Read on their own so the page still loads before the quiet-hours and
  // games-per-day migrations
  const { data: quietRow } = await admin.from("groups").select("quiet_start_hour, quiet_end_hour").eq("id", familyId).maybeSingle()
  const { data: limitRow } = await admin.from("groups").select("games_per_day").eq("id", familyId).maybeSingle()

  const { data: memberRows } = await admin
    .from("group_members")
    .select("id, user_id, role, status, profiles:user_id(id, name, username, avatar_url, balance)")
    .eq("group_id", familyId)
    .in("status", ["approved", "pending"])

  // Kids are the family members' child accounts (connected_accounts), unless
  // a parent moved them to the parents (made them an admin). Every other
  // adult is a parent, whatever their role, so an adult's balance is never
  // shown as a kid's.
  const approved = (memberRows || []).filter((m: any) => m.status === "approved" && m.profiles)
  const approvedIds = approved.map((m: any) => m.user_id as string)
  const { data: childLinks } = approvedIds.length
    ? await admin.from("connected_accounts").select("connected_user_id").in("primary_user_id", approvedIds)
    : { data: [] as any[] }
  const childIds = new Set((childLinks || []).map((c: any) => c.connected_user_id as string))
  const isKidRow = (m: any) => m.role !== "admin" && childIds.has(m.user_id)
  const parentIds = approved.filter((m: any) => !isKidRow(m)).map((m: any) => m.user_id as string)
  const kidIds = approved.filter(isKidRow).map((m: any) => m.user_id as string)
  const allIds = [...parentIds, ...kidIds]

  const [{ data: fixedPosts }, { data: postedPosts }, { data: activityRows }] = await Promise.all([
    // Kids: jobs done and sats earned
    kidIds.length
      ? admin
          .from("posts")
          .select("id, title, reward, fixed_at, fixed_by")
          .in("fixed_by", kidIds)
          .eq("fixed", true)
          .is("deleted_at", null)
          .order("fixed_at", { ascending: false })
      : Promise.resolve({ data: [] as any[] }),
    // Parents: jobs posted and sats paid out
    parentIds.length
      ? admin.from("posts").select("user_id, reward, fixed").in("user_id", parentIds).is("deleted_at", null)
      : Promise.resolve({ data: [] as any[] }),
    // The family's recent activity: posts, fix submissions and fixes
    allIds.length
      ? admin
          .from("activities")
          .select("id, user_id, type, related_id, timestamp, metadata")
          .in("user_id", allIds)
          .in("type", ["post", "post_created", "fix_submitted", "fix", "post_fixed"])
          .order("timestamp", { ascending: false })
          .limit(30)
      : Promise.resolve({ data: [] as any[] }),
  ])

  const kidStats = new Map<string, { jobs: number; sats: number }>(kidIds.map((id) => [id, { jobs: 0, sats: 0 }]))
  for (const p of fixedPosts || []) {
    const s = kidStats.get(p.fixed_by)
    if (s) {
      s.jobs += 1
      s.sats += p.reward || 0
    }
  }
  const parentStats = new Map<string, { jobs: number; sats: number }>(parentIds.map((id) => [id, { jobs: 0, sats: 0 }]))
  for (const p of postedPosts || []) {
    const s = parentStats.get(p.user_id)
    if (s) {
      s.jobs += 1
      if (p.fixed) s.sats += p.reward || 0
    }
  }

  const members = approved
    .map((m: any) => {
      const isParent = !isKidRow(m)
      const st = isParent ? parentStats.get(m.user_id) : kidStats.get(m.user_id)
      return {
        id: m.user_id,
        name: m.profiles.name,
        username: m.profiles.username,
        avatarUrl: m.profiles.avatar_url,
        role: isParent ? "parent" : "kid",
        isYou: m.user_id === viewerId,
        isCreator: m.user_id === family.created_by,
        // Everyone sees the kids' balances; a parent's only the parents
        // (and you your own), so a kid doesn't see the adults' wallets
        balance: !isParent || isAdmin || m.user_id === viewerId ? m.profiles.balance ?? 0 : null,
        // Parents: jobs posted and sats paid; kids: jobs done and sats earned
        jobs: st?.jobs ?? 0,
        sats: st?.sats ?? 0,
      }
    })
    .sort((a: any, b: any) => (b.isYou ? 1 : 0) - (a.isYou ? 1 : 0) || (a.name || "").localeCompare(b.name || ""))

  const nameOf = new Map(members.map((m: any) => [m.id, m.name]))

  // Games for the phone's local day (?day=YYYY-MM-DD): each kid's games
  // started and any "+3 today"
  const day = url.searchParams.get("day")
  const { data: gameRows } =
    kidIds.length && isUsableGameDay(day)
      ? await admin.from("game_time_daily").select("user_id, games_played, bonus_games").in("user_id", kidIds).eq("day", day)
      : { data: [] as any[] }
  const gameToday = Object.fromEntries(
    kidIds.map((id) => {
      const r = (gameRows || []).find((g: any) => g.user_id === id)
      return [id, { played: r?.games_played ?? 0, bonus: r?.bonus_games ?? 0 }]
    }),
  )
  const gamesPerDay = (limitRow as any)?.games_per_day


  const activityVerb: Record<string, string> = {
    post: "posted a job",
    post_created: "posted a job",
    fix_submitted: "sent a fix",
    fix: "finished a job",
    post_fixed: "finished a job",
  }

  return NextResponse.json({
    success: true,
    family: {
      id: family.id,
      isAdmin,
      // The family link lets someone ask to join; only parents can share it
      inviteCode: isAdmin ? family.invite_code : null,
      members,
      games: { perDay: isGameLimitChoice(gamesPerDay) ? gamesPerDay : null, day: isUsableGameDay(day) ? day : null, kids: gameToday },
      quietHours: quietHoursFromRow(quietRow),
      // Parents waiting to join, for a parent to approve or decline
      pending: isAdmin
        ? (memberRows || [])
            .filter((m: any) => m.status === "pending" && m.profiles)
            .map((m: any) => ({ requestId: m.id, name: m.profiles.name, avatarUrl: m.profiles.avatar_url }))
        : [],
      activity: (activityRows || []).map((a: any) => ({
        id: a.id,
        type: a.type,
        who: nameOf.get(a.user_id) ?? null,
        verb: activityVerb[a.type] ?? "did",
        // Some job titles were saved as "Post reward for: <title>"
        title: typeof a.metadata?.title === "string" ? a.metadata.title.replace(/^Post reward for:\s*/i, "").trim() : null,
        reward: a.type === "fix" || a.type === "post_fixed" ? a.metadata?.reward ?? null : null,
        postId: a.related_id ?? null,
        at: a.timestamp,
      })),
    },
  })
}
