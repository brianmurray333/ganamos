import { NextResponse } from "next/server"
import { cookies } from "next/headers"
import { createRouteHandlerClient } from "@supabase/auth-helpers-nextjs"
import { createServerSupabaseClient } from "@/lib/supabase"

export const dynamic = "force-dynamic"

/**
 * A parent's actions on someone in their family:
 * - "remove": a child account leaves the family (kept as a declined row so
 *   the family doesn't add them back, even if they'd been moved to the
 *   parents); an adult's row is deleted, so they can rejoin with the link
 * - "make_parent": a kid becomes a parent (a family admin)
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

  let body: any
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ success: false, error: "Invalid request" }, { status: 400 })
  }
  const { familyId, userId, action } = body || {}
  if (typeof familyId !== "string" || typeof userId !== "string" || !["remove", "make_parent"].includes(action)) {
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

  // Is the target one of the family members' child accounts? The family adds
  // those back on every load, so removing one must leave a declined row,
  // even if they'd been moved to the parents.
  const { data: memberIds } = await admin.from("group_members").select("user_id").eq("group_id", familyId).eq("status", "approved")
  const { data: link } = await admin
    .from("connected_accounts")
    .select("id")
    .eq("connected_user_id", userId)
    .in("primary_user_id", (memberIds || []).map((m: any) => m.user_id))
    .limit(1)
  const isChildAccount = (link || []).length > 0

  const now = new Date().toISOString()
  let error
  if (action === "make_parent") {
    if (target.role === "admin") return NextResponse.json({ success: true })
    ;({ error } = await admin.from("group_members").update({ role: "admin", updated_at: now }).eq("id", target.id))
  } else if (isChildAccount) {
    ;({ error } = await admin.from("group_members").update({ status: "rejected", updated_at: now }).eq("id", target.id))
  } else {
    // An adult: delete, so they can be added again with the family link
    ;({ error } = await admin.from("group_members").delete().eq("id", target.id))
  }
  if (error) {
    console.error("[family/member] update failed:", error)
    return NextResponse.json({ success: false, error: "Something went wrong. Please try again." }, { status: 500 })
  }
  return NextResponse.json({ success: true })
}
