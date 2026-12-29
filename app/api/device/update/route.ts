import { NextResponse } from "next/server"
import { isPetType } from "@/lib/pet-types"
import { cookies } from "next/headers"
import { createRouteHandlerClient } from "@supabase/auth-helpers-nextjs"
import { isActiveChildOf } from "@/lib/connected-account-access"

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
    const { deviceId, petName, petType, activeUserId, buttonRight } = body

    if (!deviceId || !petName || !petType) {
      return NextResponse.json(
        {
          success: false,
          error: "Missing required fields",
        },
        { status: 400 }
      )
    }

    // Validate pet type
    if (!isPetType(petType)) {
      return NextResponse.json(
        {
          success: false,
          error: "Invalid pet type",
        },
        { status: 400 }
      )
    }

    // "Button on the right" (right-handed case): optional, and only a real
    // boolean. Anything else ("true", 1, null) is refused, not coerced.
    if (buttonRight !== undefined && typeof buttonRight !== "boolean") {
      return NextResponse.json(
        {
          success: false,
          error: "Invalid buttonRight",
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

    // Update the device
    const { data: device, error: updateError } = await supabase
      .from("devices")
      .update({
        pet_name: petName.trim(),
        pet_type: petType,
        ...(typeof buttonRight === "boolean" ? { button_right: buttonRight } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq("id", deviceId)
      .eq("user_id", targetUserId) // Use target user ID (supports connected accounts)
      .select()
      .single()

    if (updateError) {
      console.error("Error updating device:", updateError)
      return NextResponse.json(
        {
          success: false,
          error: "Failed to update device",
        },
        { status: 500 }
      )
    }

    if (!device) {
      return NextResponse.json(
        {
          success: false,
          error: "Device not found or you don't have permission",
        },
        { status: 404 }
      )
    }

    return NextResponse.json({
      success: true,
      device,
      message: "Pet settings updated successfully",
    })
  } catch (error) {
    console.error("Error in device update API:", error)
    return NextResponse.json(
      {
        success: false,
        error: "Internal server error",
      },
      { status: 500 }
    )
  }
}

