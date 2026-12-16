import { NextRequest, NextResponse } from "next/server"
import { createAdminClient } from "@/lib/payouts"
import { getDeviceIdFromRequest } from "@/lib/device-identity"
import { FIRMWARE_BUCKET, firmwareVersionCode, inRollout } from "@/lib/firmware"

export const dynamic = "force-dynamic"

type Params = { params: Promise<{ version: string }> }

/**
 * GET /api/device/firmware/:version — the firmware file, for a paired pet the
 * release is offered to. The pet checks its signature before installing it;
 * this only keeps the download to our own pets. Header: X-Device-Id.
 */
export async function GET(request: NextRequest, { params }: Params) {
  const { version } = await params
  if (firmwareVersionCode(version) === null) {
    return NextResponse.json({ success: false, error: "Unknown version" }, { status: 404 })
  }
  const deviceId = getDeviceIdFromRequest(request)
  if (!deviceId) return NextResponse.json({ success: false, error: "Device ID required" }, { status: 400 })

  const admin = createAdminClient()
  const [{ data: device }, { data: release }] = await Promise.all([
    admin.from("devices").select("id").eq("id", deviceId).eq("status", "paired").maybeSingle(),
    admin.from("firmware_releases").select("version, size, rollout_percent").eq("version", version).maybeSingle(),
  ])
  if (!device) return NextResponse.json({ success: false, error: "Device not found" }, { status: 404 })
  if (!release || !inRollout(deviceId, release.rollout_percent)) {
    return NextResponse.json({ success: false, error: "Unknown version" }, { status: 404 })
  }

  const { data: file, error } = await admin.storage.from(FIRMWARE_BUCKET).download(`${release.version}.bin`)
  if (error || !file) {
    console.error("[firmware] download failed:", error?.message)
    return NextResponse.json({ success: false, error: "Not available" }, { status: 503 })
  }
  const body = new Uint8Array(await file.arrayBuffer())
  if (body.length !== release.size) {
    console.error(`[firmware] stored ${release.version} is ${body.length} bytes, release says ${release.size}`)
    return NextResponse.json({ success: false, error: "Not available" }, { status: 503 })
  }
  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(body.length),
      "Cache-Control": "no-store",
    },
  })
}
