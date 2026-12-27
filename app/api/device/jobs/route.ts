import { NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { checkRateLimit, RATE_LIMITS } from "@/lib/rate-limiter"
import { approvedGroupIds, isAssignedJob, listOpenJobPosts, petJobText, PET_JOB_CARD_CHARS } from "@/lib/device-jobs"
import { getDeviceIdFromRequest, maskDeviceId } from "@/lib/device-identity"
import { getAskParents } from "@/lib/job-asks"

// Force dynamic rendering and disable caching
export const dynamic = 'force-dynamic'
export const revalidate = 0

export async function GET(request: NextRequest) {
  try {
    const deviceId = getDeviceIdFromRequest(request)

    if (!deviceId) {
      return NextResponse.json(
        { success: false, error: "Device ID required" },
        { status: 400 }
      )
    }

    // Rate limiting
    const rateLimit = checkRateLimit(deviceId, RATE_LIMITS.DEVICE_CONFIG)
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { success: false, error: "Rate limit exceeded" },
        { status: 429 }
      )
    }

    const supabase = createServerSupabaseClient()

    // Find the device and get user_id
    const { data: device, error: deviceError } = await supabase
      .from("devices")
      .select("id, user_id")
      .eq("id", deviceId)
      .eq("status", "paired")
      .single()

    if (deviceError || !device) {
      console.log("[Device Jobs] Device not found:", maskDeviceId(deviceId))
      return NextResponse.json(
        { success: false, error: "Device not found" },
        { status: 404 }
      )
    }

    const userId = device.user_id

    const groupIds = await approvedGroupIds(supabase, userId)
    if (!groupIds) {
      console.error("[Device Jobs] Error fetching memberships")
      return NextResponse.json(
        { success: false, error: "Failed to fetch group memberships" },
        { status: 500 }
      )
    }

    // Open jobs from the kid's groups and jobs assigned to the kid (lib/device-jobs.ts,
    // which the config's openJobCount uses too)
    const limitedPosts = await listOpenJobPosts(supabase, userId, groupIds)

    // Transform posts to jobs format for device
    const jobs = limitedPosts.map(post => ({
      id: post.id,
      title: petJobText(post, PET_JOB_CARD_CHARS),
      reward: post.reward,
      location: post.location || "",
      createdAt: post.created_at,
      groupName: isAssignedJob(post) ? "Assigned to you" : ((post.groups as any)?.name || "")
    }))

    console.log(`[Device Jobs] Returning ${jobs.length} jobs for device ${maskDeviceId(deviceId)}`)

    // Update last_jobs_seen_at to mark that device has seen current jobs
    // This prevents repeated "new job" notifications. Not for a pet's
    // background refresh (?background=1): nobody is looking at the list, and
    // a job posted just before it must still be announced.
    if (request.nextUrl.searchParams.get("background") !== "1") {
      await supabase
        .from("devices")
        .update({ last_jobs_seen_at: new Date().toISOString() })
        .eq("id", deviceId)
    }

    // Kids with a linked parent get an "Ask for more jobs" card on the pet
    const canAskForJobs = (await getAskParents(supabase, userId)).length > 0

    const response = NextResponse.json({
      success: true,
      jobs,
      totalCount: jobs.length,
      canAskForJobs
    })

    // No-cache headers
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate')
    response.headers.set('Pragma', 'no-cache')
    
    return response

  } catch (error) {
    console.error("[Device Jobs] Error:", error)
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    )
  }
}

