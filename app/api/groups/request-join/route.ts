import { NextResponse } from "next/server"
import { cookies } from "next/headers"
import { createRouteHandlerClient } from "@supabase/auth-helpers-nextjs"
import { createServerSupabaseClient } from "@/lib/supabase"

export const dynamic = "force-dynamic"

/**
 * Ask to join a group, for yourself or for one of your own child accounts.
 * It's always a pending "member" request that an admin of the group has to
 * approve, the same as the database lets a user insert directly.
 *
 * Unlike a plain insert, this also works for someone who was declined or
 * removed earlier (their row stays as "rejected", so a family doesn't add a
 * child account back on its own): the old row goes back to pending.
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
  const { groupId } = body || {}
  const userId = body?.userId ?? user.id
  if (typeof groupId !== "string" || typeof userId !== "string") {
    return NextResponse.json({ success: false, error: "Invalid request" }, { status: 400 })
  }

  const admin = createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY })

  // For someone else, only for your own child account
  if (userId !== user.id) {
    const { data: link } = await admin
      .from("connected_accounts")
      .select("id")
      .eq("primary_user_id", user.id)
      .eq("connected_user_id", userId)
      .limit(1)
    if (!link || link.length === 0) {
      return NextResponse.json({ success: false, error: "Not allowed" }, { status: 403 })
    }
  }

  const { data: group } = await admin.from("groups").select("id").eq("id", groupId).maybeSingle()
  if (!group) return NextResponse.json({ success: false, error: "Group not found" }, { status: 404 })

  const now = new Date().toISOString()
  const existing = async () =>
    (await admin.from("group_members").select("id, status").eq("group_id", groupId).eq("user_id", userId).maybeSingle()).data

  let row = await existing()
  if (!row) {
    const { error } = await admin
      .from("group_members")
      .insert({ group_id: groupId, user_id: userId, role: "member", status: "pending", created_at: now, updated_at: now })
    if (!error) return NextResponse.json({ success: true, status: "pending", requested: true })
    if (error.code !== "23505") {
      console.error("[groups/request-join] insert failed:", error)
      return NextResponse.json({ success: false, error: "Something went wrong. Please try again." }, { status: 500 })
    }
    row = await existing() // added in the meantime
    if (!row) return NextResponse.json({ success: false, error: "Something went wrong. Please try again." }, { status: 500 })
  }

  if (row.status !== "rejected") {
    return NextResponse.json({ success: true, status: row.status, requested: false })
  }

  // Declined or removed before: ask again. Only a still-declined row changes.
  const { data: updated, error } = await admin
    .from("group_members")
    .update({ status: "pending", role: "member", updated_at: now })
    .eq("id", row.id)
    .eq("status", "rejected")
    .select("id")
  if (error) {
    console.error("[groups/request-join] update failed:", error)
    return NextResponse.json({ success: false, error: "Something went wrong. Please try again." }, { status: 500 })
  }
  if (!updated || updated.length === 0) {
    const now2 = await existing()
    return NextResponse.json({ success: true, status: now2?.status ?? "pending", requested: false })
  }
  return NextResponse.json({ success: true, status: "pending", requested: true })
}
