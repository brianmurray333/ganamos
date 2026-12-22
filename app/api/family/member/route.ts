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
 * - A kid (a managed child account): their account is deleted
 *   (lib/remove-kid.ts): their sats go to the parent removing them, their
 *   open jobs are refunded, their pet goes back to setup, and they're off
 *   every parent's account and out of the family. Before, the kid was only
 *   hidden from the family and stayed the parent's connected account.
 * - Someone linked as a kid but with their own login: they're disconnected
 *   from the family's parents and leave the family; their account stays.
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

  // Is the target one of the family members' kids (linked to a member)?
  const { data: memberIds } = await admin.from("group_members").select("user_id").eq("group_id", familyId).eq("status", "approved")
  const memberUserIds = (memberIds || []).map((m: any) => m.user_id as string)
  const { data: links } = await admin
    .from("connected_accounts")
    .select("id")
    .eq("connected_user_id", userId)
    .in("primary_user_id", memberUserIds)
  const isLinkedKid = (links || []).length > 0

  if (isLinkedKid) {
    const { data: profile } = await admin.from("profiles").select("email").eq("id", userId).maybeSingle()
    if (isManagedKidEmail(profile?.email)) {
      // A kid's account: deleted, with their sats, jobs and pet handled
      const result = await removeKidAccount(admin, user.id, userId)
      if (!result.ok) {
        return NextResponse.json({ success: false, code: result.code, error: result.error }, { status: result.status })
      }
      return NextResponse.json({ success: true, deleted: true, moved: result.moved, refundedJobs: result.refundedJobs })
    }
    // Their own login: disconnected from this family's parents, out of the family
    const { error: unlinkError } = await admin
      .from("connected_accounts")
      .delete()
      .eq("connected_user_id", userId)
      .in("primary_user_id", memberUserIds)
    if (unlinkError) {
      console.error("[family/member] unlink failed:", unlinkError)
      return NextResponse.json({ success: false, error: "Something went wrong. Please try again." }, { status: 500 })
    }
  }

  // Out of the family (an adult can rejoin with the family link)
  const { error } = await admin.from("group_members").delete().eq("id", target.id)
  if (error) {
    console.error("[family/member] update failed:", error)
    return NextResponse.json({ success: false, error: "Something went wrong. Please try again." }, { status: 500 })
  }
  return NextResponse.json({ success: true })
}
