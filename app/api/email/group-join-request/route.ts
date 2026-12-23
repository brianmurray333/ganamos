import { NextResponse } from "next/server"
import { cookies } from "next/headers"
import { createRouteHandlerClient } from "@supabase/auth-helpers-nextjs"
import { createServerSupabaseClient } from "@/lib/supabase"
import { checkRateLimit } from "@/lib/rate-limiter"
import { sendGroupJoinRequestEmail, sendGroupJoinRequestConfirmationEmail } from "@/lib/transaction-emails"
import { v4 as uuidv4 } from "@/lib/uuid"

export const dynamic = "force-dynamic"

/**
 * Email a group's admins (and confirm to the requester) that someone asked to
 * join, and add the matching activities. The app calls this right after
 * /api/groups/request-join reports a new request (lib/request-join.ts).
 *
 * Body: { groupId, requesterId? } (requesterId defaults to the caller).
 *
 * - Needs a signed-in user. The requester is the caller or one of the
 *   caller's own child accounts (connected_accounts.primary_user_id).
 * - Only for a real request: the requester's group_members row for the group
 *   is pending and was created or re-opened in the last PENDING_WINDOW_MS.
 * - Once per request: if the requester's "group_join_requested" activity for
 *   this group already exists since the row went pending, nothing is sent.
 * - Rate limited per signed-in user.
 */

/** How recent the pending request must be (the app calls this right after creating it). */
export const PENDING_WINDOW_MS = 10 * 60 * 1000
export const RATE_LIMIT = { maxRequests: 5, windowMs: 60 * 1000 }
export const RATE_LIMIT_HOURLY = { maxRequests: 20, windowMs: 60 * 60 * 1000 }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v)

export async function POST(request: Request) {
  try {
    const supabase = createRouteHandlerClient({ cookies })
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    let body: any
    try {
      body = await request.json()
    } catch {
      body = null
    }
    const groupId = body?.groupId
    const requesterId = body?.requesterId ?? user.id
    if (!isUuid(groupId) || !isUuid(requesterId)) {
      return NextResponse.json({ success: false, error: "Missing required parameters" }, { status: 400 })
    }

    const perMinute = checkRateLimit(`group-join-request-email:${user.id}`, RATE_LIMIT)
    const perHour = perMinute.allowed
      ? checkRateLimit(`group-join-request-email-hourly:${user.id}`, RATE_LIMIT_HOURLY)
      : perMinute
    if (!perMinute.allowed || !perHour.allowed) {
      return NextResponse.json({ success: false, error: "Too many requests" }, { status: 429 })
    }

    // Use service role key for admin access to bypass RLS (after the checks above)
    const adminSupabase = createServerSupabaseClient({
      supabaseKey: process.env.SUPABASE_SECRET_API_KEY,
    })

    // The requester is the caller or one of the caller's own child accounts
    if (requesterId !== user.id) {
      const { data: link, error: linkError } = await adminSupabase
        .from("connected_accounts")
        .select("id")
        .eq("primary_user_id", user.id)
        .eq("connected_user_id", requesterId)
        .limit(1)
      if (linkError) {
        console.error("Error checking connected account:", linkError)
        return NextResponse.json({ success: false, error: "Failed to send email notifications" }, { status: 500 })
      }
      if (!link || link.length === 0) {
        return NextResponse.json({ success: false, error: "Not allowed" }, { status: 403 })
      }
    }

    // Only for a pending request that was just made
    const { data: membership, error: membershipError } = await adminSupabase
      .from("group_members")
      .select("id, status, created_at, updated_at")
      .eq("group_id", groupId)
      .eq("user_id", requesterId)
      .maybeSingle()
    if (membershipError) {
      console.error("Error fetching join request:", membershipError)
      return NextResponse.json({ success: false, error: "Failed to send email notifications" }, { status: 500 })
    }
    if (!membership || membership.status !== "pending") {
      return NextResponse.json({ success: false, error: "No pending join request" }, { status: 404 })
    }
    const pendingSinceMs = Math.max(
      Date.parse(membership.created_at ?? "") || 0,
      Date.parse(membership.updated_at ?? "") || 0
    )
    if (!pendingSinceMs || Date.now() - pendingSinceMs > PENDING_WINDOW_MS) {
      return NextResponse.json({ success: false, error: "Join request is no longer recent" }, { status: 409 })
    }
    const pendingSince = new Date(pendingSinceMs).toISOString()

    // Already notified for this request?
    const { data: sent, error: sentError } = await adminSupabase
      .from("activities")
      .select("id")
      .eq("user_id", requesterId)
      .eq("type", "group_join_requested")
      .eq("related_id", groupId)
      .gte("timestamp", pendingSince)
      .limit(1)
    if (sentError) {
      console.error("Error checking earlier notifications:", sentError)
      return NextResponse.json({ success: false, error: "Failed to send email notifications" }, { status: 500 })
    }
    if (sent && sent.length > 0) {
      return NextResponse.json({ success: true, alreadyNotified: true })
    }

    // Get group details
    const { data: group, error: groupError } = await adminSupabase
      .from("groups")
      .select("id, name")
      .eq("id", groupId)
      .single()

    if (groupError || !group) {
      console.error("Error fetching group:", groupError)
      return NextResponse.json(
        { success: false, error: "Group not found" },
        { status: 404 }
      )
    }

    // Get requester profile
    const { data: requesterProfile, error: requesterError } = await adminSupabase
      .from("profiles")
      .select("id, name, email")
      .eq("id", requesterId)
      .single()

    if (requesterError) {
      console.error("Error fetching requester profile:", requesterError)
    }

    const requesterName = requesterProfile?.name || "Someone"

    // Get all admin members of the group
    const { data: adminMembers, error: adminsError } = await adminSupabase
      .from("group_members")
      .select("user_id")
      .eq("group_id", groupId)
      .eq("role", "admin")
      .eq("status", "approved")

    if (adminsError) {
      console.error("Error fetching admin members:", adminsError)
      return NextResponse.json(
        { success: false, error: "Failed to fetch admins" },
        { status: 500 }
      )
    }

    if (!adminMembers?.length) {
      return NextResponse.json(
        { success: false, error: "No admins found for group" },
        { status: 404 }
      )
    }

    // Get admin profiles with emails
    const adminIds = adminMembers.map((m) => m.user_id)
    const { data: adminProfiles, error: profilesError } = await adminSupabase
      .from("profiles")
      .select("id, email, name")
      .in("id", adminIds)

    if (profilesError) {
      console.error("Error fetching admin profiles:", profilesError)
      return NextResponse.json(
        { success: false, error: "Failed to fetch admin profiles" },
        { status: 500 }
      )
    }

    const requestDate = new Date()
    const nowIso = requestDate.toISOString()
    const emailPromises: Promise<any>[] = []
    const activityPromises: Promise<any>[] = []

    // Create activity for the requester
    activityPromises.push(
      adminSupabase.from("activities").insert({
        id: uuidv4(),
        user_id: requesterId,
        type: "group_join_requested",
        related_id: groupId,
        related_table: "groups",
        timestamp: nowIso,
        metadata: {
          group_name: group.name,
          status: "pending",
        },
      }).then(({ error }) => {
        if (error) console.error("Error creating requester activity:", error)
      })
    )

    // An admin whose in-app notice already added theirs (app/api/group-join-requests)
    const { data: received } = await adminSupabase
      .from("activities")
      .select("user_id, metadata")
      .eq("type", "group_join_request_received")
      .eq("related_id", groupId)
      .in("user_id", adminIds)
      .gte("timestamp", pendingSince)
    const hasActivity = new Set(
      (received || []).filter((a: any) => a.metadata?.requester_id === requesterId).map((a: any) => a.user_id)
    )

    // Create activity for each admin
    for (const admin of (adminProfiles || []).filter((a) => !hasActivity.has(a.id))) {
      activityPromises.push(
        adminSupabase.from("activities").insert({
          id: uuidv4(),
          user_id: admin.id,
          type: "group_join_request_received",
          related_id: groupId,
          related_table: "groups",
          timestamp: nowIso,
          metadata: {
            group_name: group.name,
            requester_name: requesterName,
            requester_id: requesterId,
            status: "pending",
          },
        }).then(({ error }) => {
          if (error) console.error("Error creating admin activity:", error)
        })
      )
    }

    // Send email to each admin (only if they have a valid email)
    for (const admin of adminProfiles || []) {
      // Skip child accounts (emails ending with @ganamos.app) and null emails
      if (!admin.email || admin.email.includes("@ganamos.app")) {
        continue
      }

      emailPromises.push(
        sendGroupJoinRequestEmail({
          toEmail: admin.email,
          adminName: admin.name || "Admin",
          requesterName,
          groupName: group.name,
          groupId: group.id,
          date: requestDate,
        }).catch((error) => {
          console.error(`Error sending email to ${admin.email}:`, error)
        })
      )
    }

    // Send confirmation email to the requester
    if (requesterProfile?.email && !requesterProfile.email.includes("@ganamos.app")) {
      emailPromises.push(
        sendGroupJoinRequestConfirmationEmail({
          toEmail: requesterProfile.email,
          requesterName,
          groupName: group.name,
          date: requestDate,
        }).catch((error) => {
          console.error(`Error sending confirmation email to ${requesterProfile.email}:`, error)
        })
      )
    }

    // Send all emails and create activities in parallel
    await Promise.all([...emailPromises, ...activityPromises])

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error("Error sending group join request emails:", error)
    return NextResponse.json(
      { success: false, error: "Failed to send email notifications" },
      { status: 500 }
    )
  }
}

