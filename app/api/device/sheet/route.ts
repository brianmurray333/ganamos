import { NextResponse } from "next/server"
import { cookies } from "next/headers"
import { createRouteHandlerClient } from "@supabase/auth-helpers-nextjs"
import { createAdminClient } from "@/lib/payouts"
import { fetchMyProfile } from "@/lib/my-profiles"
import { isActiveProfileStatus } from "@/lib/connected-account-access"
import { loadPetSheetData, SHEET_DEVICE_COLUMNS, telemetryOf, type PetSheetResponse } from "@/lib/pet-sheet-data"

export const dynamic = "force-dynamic"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * GET /api/device/sheet?deviceId=... — read-only extras for the pet sheet
 * (lib/pet-sheet-data.ts): the pet's picture with its hat, best scores, the
 * kid's latest job and whether a firmware update is waiting, tagged with the
 * device id, plus the pet's latest check-in (last seen, battery, firmware,
 * coins, name, type) so the sheet's status is current on each open.
 *
 * Who may ask: the pet's owner, the owner's linked parent
 * (connected_accounts) and a co-parent (an approved admin of a family the
 * owner is an approved admin of). That is exactly whose profile
 * get_my_profiles returns to the caller, so it decides; a linked kid who was
 * removed (soft-deleted) no longer counts. Anyone else gets the same 404 as
 * an unknown pet.
 */
export async function GET(request: Request) {
  const supabase = createRouteHandlerClient({ cookies })
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser()
  if (userError || !user) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
  }

  const deviceId = new URL(request.url).searchParams.get("deviceId") || ""
  const notFound = () => NextResponse.json({ success: false, error: "Pet not found" }, { status: 404 })
  if (!UUID.test(deviceId)) return notFound()

  try {
    const admin = createAdminClient()
    const { data: device, error } = await admin
      .from("devices")
      .select(SHEET_DEVICE_COLUMNS)
      .eq("id", deviceId)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!device?.user_id) return notFound()

    if (device.user_id !== user.id) {
      const { data: owner, error: ownerError } = await fetchMyProfile(supabase, device.user_id)
      if (ownerError) throw new Error(ownerError.message)
      if (!owner || !isActiveProfileStatus(owner.status)) return notFound()
    }

    const data = await loadPetSheetData(admin, device)
    // Tagged with the pet it's for, plus its latest check-in (read in the
    // same query, after the access check) so the status line isn't stale
    const body: PetSheetResponse = { ...data, deviceId: device.id, telemetry: telemetryOf(device) }
    const res = NextResponse.json({ success: true, ...body })
    res.headers.set("Cache-Control", "private, no-store")
    return res
  } catch (error) {
    console.error("[pet sheet] failed:", error)
    return NextResponse.json({ success: false, error: "Could not load the pet" }, { status: 500 })
  }
}
