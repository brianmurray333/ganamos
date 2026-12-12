import { NextResponse } from "next/server"
import { cookies } from "next/headers"
import { createRouteHandlerClient } from "@supabase/auth-helpers-nextjs"
import { isActiveChildOf } from "@/lib/connected-account-access"
import { createAdminClient } from "@/lib/payouts"
import { markDevicesUnpaired } from "@/lib/device-unpairs"

// Force dynamic rendering
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  try {
    const supabase = createRouteHandlerClient({ cookies })

    // Get the current user
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser()

    if (userError || !user) {
      return NextResponse.json(
        {
          success: false,
          error: "Unauthorized",
        },
        { status: 401 }
      )
    }

    const body = await request.json()
    const { deviceId, activeUserId } = body

    if (!deviceId) {
      return NextResponse.json(
        {
          success: false,
          error: "Device ID is required",
        },
        { status: 400 }
      )
    }

    // Determine the target user ID (supports connected accounts)
    const targetUserId = activeUserId || user.id

    // Verify permission: must be own account OR a connected account they manage
    // Must be an active (not deleted/suspended) connected child
    if (targetUserId !== user.id) {
      if (!(await isActiveChildOf(supabase, user.id, targetUserId))) {
        return NextResponse.json(
          {
            success: false,
            error: "Unauthorized to modify this account's devices",
          },
          { status: 403 }
        )
      }
    }

    // Delete the device
    const { data: removed, error: deleteError } = await supabase
      .from("devices")
      .delete()
      .eq("id", deviceId)
      .eq("user_id", targetUserId) // Use target user ID (supports connected accounts)
      .select("id")

    if (deleteError) {
      console.error("Error deleting device:", deleteError)
      return NextResponse.json(
        {
          success: false,
          error: "Failed to remove device",
        },
        { status: 500 }
      )
    }

    // Only a row that was really deleted (this account's) is noted: the pet
    // then hears "unpaired" on its next check-in and shows a new code
    const removedIds = ((removed as { id: string }[] | null) || []).map((d) => d.id)
    if (removedIds.length) {
      try {
        await markDevicesUnpaired(createAdminClient(), removedIds)
      } catch (e) {
        console.warn("Could not note the unpaired device:", e)
      }
    }

    return NextResponse.json({
      success: true,
      message: "Device unpaired successfully",
    })
  } catch (error) {
    console.error("Error in device remove API:", error)
    return NextResponse.json(
      {
        success: false,
        error: "Internal server error",
      },
      { status: 500 }
    )
  }
}

