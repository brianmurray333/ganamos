import { NextResponse } from "next/server"
import { cookies } from "next/headers"
import { createRouteHandlerClient } from "@supabase/auth-helpers-nextjs"
import { createServerSupabaseClient } from "@/lib/supabase"
import { isManagedKidEmail, removeKidAccount } from "@/lib/remove-kid"
import { checkRateLimit } from "@/lib/rate-limiter"

export const dynamic = "force-dynamic"

/**
 * A parent removes someone from their family ("remove").
 *
 * - A kid whose account you created (your direct link to them, a managed
 *   @ganamos.app account): their account is deleted (lib/remove-kid.ts):
 *   their sats go to you, their open jobs are refunded, their pet goes back
 *   to setup, and they're off every parent's account and out of the family.
 * - A kid whose account another parent in this family created: refused. Only
 *   that parent can remove them (the family would add them back anyway), and
 *   their link to the kid is never touched by anyone else.
 * - Any other kid (their own login, or linked to this family's parents only
 *   through the family): the family's links to them go (and your own direct
 *   link, if you hold one), and they leave the family. Their account and
 *   sats stay.
 * - An adult: their row is deleted, so they can rejoin with the link.
 * (To make a kid a parent: remove them, then they join with the link and a
 * parent approves; approved joins to a family are parents.)
 *
 * Only an approved parent of the family can act; nobody can act on
 * themselves, and the family's creator can't be removed.
 */
export async function POST(request: Request) {
  const supabase = createRouteHandlerClient({ cookies })
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
  const limit = checkRateLimit(`family-member:${user.id}`, { windowMs: 60_000, maxRequests: 10 })
  if (!limit.allowed) return NextResponse.json({ success: false, error: "Too many requests" }, { status: 429 })

  let body: any
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ success: false, error: "Invalid request" }, { status: 400 })
  }
  const { familyId, userId, action } = body || {}
  if (typeof familyId !== "string" || typeof userId !== "string" || action !== "remove") {
    return NextResponse.json({ success: false, error: "Invalid request" }, { status: 400 })
  }
  if (userId === user.id) {
    return NextResponse.json({ success: false, error: "You can't do that to yourself" }, { status: 400 })
  }

  const admin = createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY })

  const { data: family } = await admin.from("groups").select("id, kind, created_by").eq("id", familyId).maybeSingle()
  if (!family || (family as any).kind !== "family") {
    return NextResponse.json({ success: false, error: "Family not found" }, { status: 404 })
  }

  const { data: caller } = await admin
    .from("group_members")
    .select("role, status")
    .eq("group_id", familyId)
    .eq("user_id", user.id)
    .maybeSingle()
  if (!caller || caller.status !== "approved" || caller.role !== "admin") {
    return NextResponse.json({ success: false, error: "Only a parent can do that" }, { status: 403 })
  }

  const { data: target } = await admin
    .from("group_members")
    .select("id, role, status")
    .eq("group_id", familyId)
    .eq("user_id", userId)
    .maybeSingle()
  if (!target || target.status !== "approved") {
    return NextResponse.json({ success: false, error: "They're not in your family" }, { status: 404 })
  }
  if (userId === family.created_by) {
    return NextResponse.json({ success: false, error: "The family's creator can't be changed here" }, { status: 403 })
  }

  const { data: memberIds } = await admin.from("group_members").select("user_id").eq("group_id", familyId).eq("status", "approved")
  const memberUserIds = (memberIds || []).map((m: any) => m.user_id as string)

  // Who created the kid's account: the direct links (via_family null). Only
  // the app's child-account route writes those; a family's links have
  // via_family set.
  const { data: direct } = await admin
    .from("connected_accounts")
    .select("primary_user_id")
    .eq("connected_user_id", userId)
    .is("via_family", null)
  const creators = (direct || []).map((l: any) => l.primary_user_id as string)

  if (creators.includes(user.id)) {
    const { data: profile } = await admin.from("profiles").select("email").eq("id", userId).maybeSingle()
    if (isManagedKidEmail(profile?.email)) {
      // A kid's account you created: deleted, with their sats, jobs and pet handled
      const result = await removeKidAccount(admin, user.id, userId)
      if (!result.ok) {
        return NextResponse.json({ success: false, code: result.code, error: result.error }, { status: result.status })
      }
      return NextResponse.json({ success: true, deleted: true, moved: result.moved, refundedJobs: result.refundedJobs })
    }
  }
  // Another parent here created them: only that parent can remove them
  const otherCreator = creators.find((id) => id !== user.id && memberUserIds.includes(id))
  if (otherCreator) {
    const { data: who } = await admin.from("profiles").select("name").eq("id", otherCreator).maybeSingle()
    const by = ((who?.name || "").trim().split(/\s+/)[0]) || "The parent who added them"
    return NextResponse.json(
      { success: false, code: "not_creator", error: `Only ${by} can remove them, since ${by} added their account.` },
      { status: 403 },
    )
  }

  // Everyone else just leaves: the family's links to them go, and your own
  // direct link if you hold one. Nobody else's direct link is touched.
  const familyLinks = admin
    .from("connected_accounts")
    .delete()
    .eq("connected_user_id", userId)
    .in("primary_user_id", memberUserIds)
    .not("via_family", "is", null)
  const { error: unlinkError } = await familyLinks
  const { error: ownError } = creators.includes(user.id)
    ? await admin.from("connected_accounts").delete().eq("connected_user_id", userId).eq("primary_user_id", user.id).is("via_family", null)
    : { error: null }
  if (unlinkError || ownError) {
    console.error("[family/member] unlink failed:", unlinkError || ownError)
    return NextResponse.json({ success: false, error: "Something went wrong. Please try again." }, { status: 500 })
  }

  // Out of the family (an adult can rejoin with the family link)
  const { error } = await admin.from("group_members").delete().eq("id", target.id)
  if (error) {
    console.error("[family/member] update failed:", error)
    return NextResponse.json({ success: false, error: "Something went wrong. Please try again." }, { status: 500 })
  }
  return NextResponse.json({ success: true })
}
