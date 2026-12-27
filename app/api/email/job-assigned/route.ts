import { NextResponse } from "next/server"
import { createRouteHandlerClient } from "@supabase/auth-helpers-nextjs"
import { cookies } from "next/headers"
import { createServerSupabaseClient } from "@/lib/supabase"
import { renderEmail, escapeHtml } from "@/lib/email-layout"
import { isActiveChildOf } from "@/lib/connected-account-access"

/** Assignment emails go out right after posting; older jobs aren't emailed again */
const SEND_WINDOW_MS = 30 * 60 * 1000

/**
 * Send email notification when a job is assigned to a specific person
 * Skips child accounts (emails ending with @ganamos.app)
 *
 * Security (anti-spam): the caller must be signed in and be the job's
 * poster, or a linked parent of the poster (posting as their kid); the
 * recipient must be one of the job's assignees (post_assignees, or the legacy
 * assigned_to); the job must be live and just posted.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}))
    const { postId, assignedToUserId, assignerUserId } = body ?? {}

    if (typeof postId !== "string" || typeof assignedToUserId !== "string") {
      return NextResponse.json(
        { success: false, error: "Missing required parameters" },
        { status: 400 }
      )
    }

    const authClient = createRouteHandlerClient({ cookies })
    const { data: { user }, error: authError } = await authClient.auth.getUser()
    if (authError || !user) {
      return NextResponse.json({ success: false, error: "Not authenticated" }, { status: 401 })
    }

    // Use service role key for admin access to bypass RLS
    const adminSupabase = createServerSupabaseClient({
      supabaseKey: process.env.SUPABASE_SECRET_API_KEY,
    })

    // SECURITY: Verify the post exists and the assignment is legitimate
    const { data: post, error: postError } = await adminSupabase
      .from("posts")
      .select("id, user_id, assigned_to, title, description, reward, created_at, deleted_at")
      .eq("id", postId)
      .single()

    if (postError || !post || post.deleted_at) {
      console.log("[Job Assigned Email] Post not found:", postId)
      return NextResponse.json(
        { success: false, error: "Post not found" },
        { status: 404 }
      )
    }

    // The caller posted it (themselves, or as their kid)
    const callerIsPoster =
      post.user_id === user.id || (await isActiveChildOf(adminSupabase as any, user.id, post.user_id))
    if (!callerIsPoster || (assignerUserId != null && assignerUserId !== post.user_id)) {
      console.log("[Job Assigned Email] Caller is not the poster:", { postId })
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 403 }
      )
    }

    if (!post.created_at || Date.now() - new Date(post.created_at).getTime() > SEND_WINDOW_MS) {
      return NextResponse.json({ success: false, error: "Too late to notify" }, { status: 400 })
    }

    // The recipient is one of the job's assignees
    let isAssignee = post.assigned_to === assignedToUserId
    if (!isAssignee) {
      const { data: rows } = await adminSupabase
        .from("post_assignees")
        .select("user_id")
        .eq("post_id", postId)
        .eq("user_id", assignedToUserId)
        .limit(1)
      isAssignee = !!rows?.length
    }
    if (!isAssignee) {
      console.log("[Job Assigned Email] Recipient is not an assignee:", { postId })
      return NextResponse.json(
        { success: false, error: "Assignment mismatch" },
        { status: 400 }
      )
    }

    // Use verified post data for the email
    const jobTitle = post.title
    const jobDescription = post.description
    const reward = post.reward

    // Get the assigned user's profile
    const { data: assignedProfile, error: assignedError } = await adminSupabase
      .from("profiles")
      .select("id, email, name, username")
      .eq("id", assignedToUserId)
      .single()

    if (assignedError || !assignedProfile) {
      console.log("[Job Assigned Email] Assigned user profile not found:", assignedToUserId)
      return NextResponse.json(
        { success: false, error: "Assigned user not found" },
        { status: 404 }
      )
    }

    // Check if this is a child account (skip email)
    if (assignedProfile.email?.endsWith("@ganamos.app")) {
      console.log("[Job Assigned Email] Skipping - child account:", assignedProfile.email)
      return NextResponse.json({
        success: true,
        skipped: true,
        message: "Skipped - child account does not receive emails"
      })
    }

    // Check if they have a valid email
    if (!assignedProfile.email) {
      console.log("[Job Assigned Email] Skipping - no email for user:", assignedToUserId)
      return NextResponse.json({
        success: true,
        skipped: true,
        message: "Skipped - user has no email"
      })
    }

    // Get the assigner's profile
    const { data: assignerProfile } = await adminSupabase
      .from("profiles")
      .select("name, username")
      .eq("id", post.user_id)
      .single()

    const assignerName = assignerProfile?.name || assignerProfile?.username || "Someone"

    // Check if Resend is configured
    const resendApiKey = process.env.RESEND_API_KEY
    if (!resendApiKey) {
      console.log("[Job Assigned Email] Resend not configured, skipping email")
      return NextResponse.json({
        success: true,
        skipped: true,
        message: "Email service not configured"
      })
    }

    const { Resend } = await import("resend")
    const resend = new Resend(resendApiKey)

    const postUrl = `${process.env.NEXT_PUBLIC_APP_URL || "https://ganamos.earth"}/post/${postId}`
    const recipientName = assignedProfile.name || assignedProfile.username || "there"

    await resend.emails.send({
      from: process.env.RESEND_FROM_EMAIL || "Ganamos <notifications@ganamos.earth>",
      to: assignedProfile.email,
      subject: `🎯 ${assignerName} assigned you a job!`,
      html: renderEmail({
        title: "New job assignment",
        preheader: `${assignerName} assigned you a job: ${jobTitle}`,
        greeting: escapeHtml(recipientName),
        paragraphs: [`<strong>${escapeHtml(assignerName)}</strong> has assigned you a job.`],
        details: [
          ["Job", escapeHtml(jobTitle)],
          ...(jobDescription && jobDescription !== jobTitle
            ? [["Details", escapeHtml(jobDescription.substring(0, 200) + (jobDescription.length > 200 ? "..." : ""))] as [string, string]]
            : []),
          ["Reward", `${reward.toLocaleString()} sats`],
        ],
        button: { label: "View Job Details", href: postUrl },
        afterParagraphs: ["Complete this job to earn the reward!"],
        footer: `You received this email because someone assigned a job to you on <a href="https://www.ganamos.earth" style="color:#16a34a;text-decoration:none;">Ganamos</a>.`,
      }),
    })

    console.log(`[Job Assigned Email] Sent to ${assignedProfile.email} for job ${postId}`)

    return NextResponse.json({
      success: true,
      message: "Email sent successfully"
    })

  } catch (error) {
    console.error("[Job Assigned Email] Error:", error)
    return NextResponse.json(
      { success: false, error: "Failed to send email" },
      { status: 500 }
    )
  }
}

