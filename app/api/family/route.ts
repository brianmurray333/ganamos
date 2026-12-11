import { NextResponse } from "next/server"
import { cookies } from "next/headers"
import { createRouteHandlerClient } from "@supabase/auth-helpers-nextjs"
import { createServerSupabaseClient } from "@/lib/supabase"

export const dynamic = "force-dynamic"

/**
 * The signed-in user's family: members, each kid's jobs and earnings, the
 * family's posts and recent rewards. Creates the family on first use (and
 * adds any new kids) through ganamos_ensure_family(), which runs as the
 * caller, so a family is only ever the caller's own.
 *
 * Balances are returned for the kids only, never for the other adults.
 */
export async function GET() {
  const supabase = createRouteHandlerClient({ cookies })
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
  }

  const { data: familyId, error: ensureError } = await supabase.rpc("ganamos_ensure_family")
  if (ensureError) {
    console.error("[family] ensure failed:", ensureError)
    return NextResponse.json({ success: false, error: "Failed to load your family" }, { status: 500 })
  }
  if (!familyId) {
    return NextResponse.json({ success: true, family: null })
  }

  const admin = createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY })

  // Belt and braces: the caller must be an approved member of this family
  const { data: me } = await admin
    .from("group_members")
    .select("role, status")
    .eq("group_id", familyId)
    .eq("user_id", user.id)
    .maybeSingle()
  if (!me || me.status !== "approved") {
    return NextResponse.json({ success: false, error: "Not a member of this family" }, { status: 403 })
  }
  const isAdmin = me.role === "admin"

  const { data: family } = await admin
    .from("groups")
    .select("id, name, created_by, invite_code")
    .eq("id", familyId)
    .single()
  if (!family) {
    return NextResponse.json({ success: false, error: "Family not found" }, { status: 404 })
  }

  const [{ data: memberRows }, { data: kidLinks }] = await Promise.all([
    admin
      .from("group_members")
      .select("user_id, role, status, profiles:user_id(id, name, username, avatar_url, balance)")
      .eq("group_id", familyId)
      .in("status", ["approved", "pending"]),
    admin.from("group_members").select("user_id").eq("group_id", familyId).eq("status", "approved"),
  ])
  // Kids: child accounts of the family's members (the creator's and a
  // co-parent's), as connected_accounts records them
  const parentIds = (kidLinks || []).map((m: any) => m.user_id as string)
  const { data: childLinks } = parentIds.length
    ? await admin.from("connected_accounts").select("connected_user_id").in("primary_user_id", parentIds)
    : { data: [] as any[] }

  const kidIds = new Set((childLinks || []).map((k: any) => k.connected_user_id))
  const approved = (memberRows || []).filter((m: any) => m.status === "approved" && m.profiles)
  const kids = approved.filter((m: any) => kidIds.has(m.user_id)).map((m: any) => m.user_id as string)

  // Each kid's finished jobs: count and sats earned
  const { data: fixedPosts } = kids.length
    ? await admin
        .from("posts")
        .select("id, title, reward, fixed_at, fixed_by")
        .in("fixed_by", kids)
        .eq("fixed", true)
        .is("deleted_at", null)
        .order("fixed_at", { ascending: false })
    : { data: [] as any[] }

  const stats = new Map<string, { jobs: number; earned: number }>()
  for (const id of kids) stats.set(id, { jobs: 0, earned: 0 })
  for (const p of fixedPosts || []) {
    const s = stats.get(p.fixed_by)
    if (s) {
      s.jobs += 1
      s.earned += p.reward || 0
    }
  }

  const members = approved
    .map((m: any) => {
      const isKid = kidIds.has(m.user_id)
      return {
        id: m.user_id,
        name: m.profiles.name,
        username: m.profiles.username,
        avatarUrl: m.profiles.avatar_url,
        role: isKid ? "kid" : m.role === "admin" ? "parent" : "member",
        isYou: m.user_id === user.id,
        // Kids' balances only: the other adults' stay private
        balance: isKid ? m.profiles.balance ?? 0 : null,
        jobsCompleted: isKid ? stats.get(m.user_id)?.jobs ?? 0 : null,
        satsEarned: isKid ? stats.get(m.user_id)?.earned ?? 0 : null,
      }
    })
    .sort((a, b) => (a.role === b.role ? (a.name || "").localeCompare(b.name || "") : a.role === "parent" ? -1 : b.role === "parent" ? 1 : a.role === "kid" ? -1 : 1))

  const nameOf = new Map(members.map((m) => [m.id, m.name]))

  const { data: posts } = await admin
    .from("posts")
    .select("id, title, reward, fixed, fixed_by, under_review, created_at")
    .eq("group_id", familyId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(20)

  return NextResponse.json({
    success: true,
    family: {
      id: family.id,
      name: family.name,
      isAdmin,
      // The invite link lets someone ask to join; only admins can share it
      inviteCode: isAdmin ? family.invite_code : null,
      pendingCount: (memberRows || []).filter((m: any) => m.status === "pending").length,
      members,
      posts: (posts || []).map((p: any) => ({
        id: p.id,
        title: p.title,
        reward: p.reward,
        status: p.fixed ? "fixed" : p.under_review ? "review" : "open",
        fixedBy: p.fixed_by ? nameOf.get(p.fixed_by) ?? null : null,
        createdAt: p.created_at,
      })),
      rewards: (fixedPosts || []).slice(0, 20).map((p: any) => ({
        id: p.id,
        title: p.title,
        reward: p.reward,
        kid: nameOf.get(p.fixed_by) ?? null,
        fixedAt: p.fixed_at,
      })),
    },
  })
}
