import { NextRequest, NextResponse } from "next/server"
import { isPetType } from "@/lib/pet-types"
import { createRouteHandlerClient } from "@supabase/auth-helpers-nextjs"
import { cookies } from "next/headers"
import { isActiveChildOf } from "@/lib/connected-account-access"
import { createAdminClient } from "@/lib/payouts"
import { normalizePairingCode, wasPairingCodeSeenRecently } from "@/lib/pet-sightings"
import { markDevicesUnpaired } from "@/lib/device-unpairs"

export async function POST(request: NextRequest) {
  try {
    // Debug: Check cookies before creating client
    const cookieStore = await cookies()
    const cookieNames = cookieStore.getAll().map(c => c.name)
    console.log("[Device Register] Available cookies:", cookieNames)
    
    const supabase = createRouteHandlerClient({ cookies })

    // Debug: Try to get session first
    const {
      data: { session },
      error: sessionError,
    } = await supabase.auth.getSession()

    console.log("[Device Register] Session:", session ? `Found (user: ${session.user?.id})` : "Not found", "Error:", sessionError?.message || sessionError)

    if (sessionError || !session) {
      console.error("[Device Register] Authentication failed:", sessionError)
      return NextResponse.json(
        { success: false, error: "Unauthorized", debug: { sessionError: sessionError?.message } },
        { status: 401 }
      )
    }

    const user = session.user

    const body = await request.json()
    const { deviceCode: rawDeviceCode, petName, petType, targetUserId, replace } = body
    const deviceCode = typeof rawDeviceCode === "string" ? normalizePairingCode(rawDeviceCode) : ""

    if (!deviceCode || !petName || !petType) {
      return NextResponse.json(
        { success: false, error: "Missing required fields" },
        { status: 400 }
      )
    }

    // Determine which account this device should belong to
    let deviceOwnerId: string = user.id
    if (targetUserId && targetUserId !== user.id) {
      // Must be an active (not deleted/suspended) connected child
      if (!(await isActiveChildOf(supabase, user.id, targetUserId))) {
        return NextResponse.json(
          {
            success: false,
            error: "You are not authorized to connect a device for this account.",
          },
          { status: 403 }
        )
      }

      deviceOwnerId = targetUserId
    }

    // Validate pet type
    if (!isPetType(petType)) {
      return NextResponse.json(
        { success: false, error: "Invalid pet type" },
        { status: 400 }
      )
    }

    // Check if this pairing code already exists and is connected to another user
    const { data: existingDevice, error: checkError } = await supabase
      .from('devices')
      .select('id, user_id, pet_name')
      .eq('pairing_code', deviceCode)
      .single()

    if (checkError && checkError.code !== 'PGRST116') { // PGRST116 = not found
      console.error('Error checking existing device:', checkError)
      return NextResponse.json(
        { success: false, error: "Database error" },
        { status: 500 }
      )
    }

    if (existingDevice && existingDevice.user_id !== deviceOwnerId) {
      return NextResponse.json(
        {
          success: false,
          error: `This device (${existingDevice.pet_name}) is already connected to another user. Each pet can only be connected to one account.`,
        },
        { status: 409 }
      )
    }

    // When the pairing was saved: the pet's next check-in comes after this
    // (setup waits for it to show the pet hatching)
    const pairedAt = new Date().toISOString()

    // If device exists for this user, update it instead of creating new
    if (existingDevice && existingDevice.user_id === deviceOwnerId) {
      // Status and check-in time are server-written columns (signed-in
      // clients may only change a pet's settings), so this uses the service
      // role. The owner check above is what authorizes it.
      const { error: updateError } = await createAdminClient()
        .from('devices')
        .update({
          pet_name: petName,
          pet_type: petType,
          status: 'paired',
          last_seen_at: pairedAt,
        })
        .eq('id', existingDevice.id)

      if (updateError) {
        console.error('Error updating device:', updateError)
        return NextResponse.json(
          { success: false, error: "Failed to update device" },
          { status: 500 }
        )
      }

      return NextResponse.json({
        success: true,
        message: `${petName} has been reconnected!`,
        deviceId: existingDevice.id,
        pairedAt,
      })
    }

    // Anything else must be a code a pet is showing right now: unpaired pets
    // ask /api/device/config about their code every few seconds, which
    // records it (lib/pet-sightings.ts). This stops a mistyped code from
    // "connecting" to a pet that doesn't exist.
    const codeSeen = await wasPairingCodeSeenRecently(createAdminClient(), deviceCode)
    if (!codeSeen) {
      return NextResponse.json(
        {
          success: false,
          code: "CODE_NOT_SEEN",
          error: `No pet is showing that code. Check ${petName}'s screen and try again.`,
        },
        { status: 400 }
      )
    }

    // Each account has one pet (devices.user_id is unique). If this account
    // already has a different one, the app must confirm replacing it.
    const { data: userDevice, error: userDeviceError } = await supabase
      .from('devices')
      .select('id, pet_name, pet_type, last_seen_at')
      .eq('user_id', deviceOwnerId)
      .single()

    if (userDeviceError && userDeviceError.code !== 'PGRST116') {
      console.error('Error fetching user device:', userDeviceError)
      return NextResponse.json(
        { success: false, error: "Database error" },
        { status: 500 }
      )
    }

    if (userDevice) {
      if (replace !== true) {
        return NextResponse.json(
          {
            success: false,
            code: "HAS_PET",
            existingPetName: userDevice.pet_name,
            // So the app can tell a pet that went quiet (most likely this
            // same pet, wiped) from one still in use, and offer to keep its
            // name and animal. Only this account's (or its kid's) own pet.
            existingPetType: userDevice.pet_type ?? null,
            existingLastSeenAt: userDevice.last_seen_at ?? null,
            error: `This account already has ${userDevice.pet_name}. Each account has one pet.`,
          },
          { status: 409 }
        )
      }

      // Replace = unpair the old pet, then pair the new one as a new row.
      // Removing the row (rather than rewriting it in place) matters: the old
      // pet asks for its config by device id, so it then gets a 404, clears
      // its saved pairing and goes back to showing a new code.
      const { data: replaced, error: removeError } = await supabase
        .from('devices')
        .delete()
        .eq('id', userDevice.id)
        .eq('user_id', deviceOwnerId)
        .select('id')

      if (removeError) {
        console.error('Error removing previous device:', removeError)
        return NextResponse.json(
          { success: false, error: "Failed to replace your pet" },
          { status: 500 }
        )
      }
      // The old pet then hears "unpaired" on its next check-in
      const replacedIds = ((replaced as { id: string }[] | null) || []).map((d) => d.id)
      if (replacedIds.length) {
        try {
          await markDevicesUnpaired(createAdminClient(), replacedIds)
        } catch (e) {
          console.warn('Could not note the replaced device:', e)
        }
      }
    }

    // Create new device. Signed-in clients can't insert devices directly; the
    // checks above (owner, code shown by a pet right now, not someone else's)
    // are what authorize this service-role insert.
    const { data: newDevice, error: createError } = await createAdminClient()
      .from('devices')
      .insert({
        user_id: deviceOwnerId,
        pairing_code: deviceCode,
        pet_name: petName,
        pet_type: petType,
        status: 'paired',
        last_seen_at: pairedAt,
      })
      .select()
      .single()

    if (createError) {
      console.error('Error creating device:', createError)
      return NextResponse.json(
        { success: false, error: "Failed to register device" },
        { status: 500 }
      )
    }

    return NextResponse.json({
      success: true,
      message: `${petName} has been connected successfully!`,
      deviceId: newDevice.id,
      pairedAt,
    })
  } catch (error) {
    console.error('Error in device registration:', error)
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    )
  }
}
