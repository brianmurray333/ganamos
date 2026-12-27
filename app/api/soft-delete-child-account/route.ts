import { NextResponse } from "next/server"
import { authenticatedRequestClient } from "@/lib/request-auth"
import { createAdminClient } from "@/lib/payouts"
import { removeKidAccount } from "@/lib/remove-kid"
import { fetchMyProfile } from "@/lib/my-profiles"
import { checkRateLimit } from "@/lib/rate-limiter"

export async function POST(request: Request) {
  try {
    // Get the request body
    const body = await request.json()
    const { childAccountId } = body

    if (!childAccountId) {
      return NextResponse.json({ error: "Child account ID is required" }, { status: 400 })
    }

    // Get the user's session
    const { supabase, user } = await authenticatedRequestClient(request)
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    const userId = user.id
    const limit = checkRateLimit(`delete-child-account:${userId}`, { windowMs: 60_000, maxRequests: 10 })
    if (!limit.allowed) return NextResponse.json({ error: "Too many requests" }, { status: 429 })

    // Only the parent who created the child account (their direct link; a
    // family's links have via_family set). remove_kid_account checks again.
    const { data: connectionData, error: connectionError } = await supabase
      .from("connected_accounts")
      .select("*")
      .eq("primary_user_id", userId)
      .eq("connected_user_id", childAccountId)
      .is("via_family", null)
      .single()

    if (connectionError || !connectionData) {
      return NextResponse.json({ error: "You don't have permission to delete this account" }, { status: 403 })
    }

    // Get the child account profile to verify it's a child account (your
    // linked account's full row)
    const { data: childProfile, error: profileError } = await fetchMyProfile(supabase, childAccountId)

    if (profileError || !childProfile) {
      return NextResponse.json({ error: "Child account profile not found" }, { status: 404 })
    }

    // Check if already deleted
    if (childProfile.status === 'deleted') {
      return NextResponse.json({ error: "Account is already deleted" }, { status: 400 })
    }

    // Verify this is actually a child account (email ends with @ganamos.app)
    if (!childProfile.email.endsWith("@ganamos.app")) {
      return NextResponse.json({ error: "This is not a child account and cannot be deleted" }, { status: 400 })
    }

    // Delete the kid's account the one way it's done (lib/remove-kid.ts):
    // their sats go to you, their open jobs are refunded, their pet goes back
    // to setup, and they're off every parent's account and out of the family.
    // A soft delete: the auth user and history stay, so it can be restored.
    // (The admin client: the parent's session can't update the kid's profile.)
    const result = await removeKidAccount(createAdminClient(), userId, childAccountId)
    if (!result.ok) {
      return NextResponse.json({ error: result.error, code: result.code }, { status: result.status })
    }

    return NextResponse.json({ 
      success: true, 
      message: "Child account deleted successfully",
      note: "Account data is preserved and can be restored if needed"
    })
  } catch (error) {
    console.error("Error in soft-delete-child-account route:", error)
    return NextResponse.json({ error: "An unexpected error occurred" }, { status: 500 })
  }
}
