import { NextRequest, NextResponse } from "next/server"
import { createAdminClient } from "@/lib/payouts"
import {
  FIRMWARE_BUCKET,
  FIRMWARE_MAX_BYTES,
  firmwareManifest,
  firmwareVersionCode,
  publicKeyReadable,
  publishTokenOk,
  sha256Hex,
  verifyFirmwareSignature,
} from "@/lib/firmware"

export const dynamic = "force-dynamic"

/**
 * POST /api/admin/firmware — publish a signed SatoshiPet release.
 * Sent by tools/ota/publish.py from the owner's computer, where the signing
 * key lives. Body: the firmware .bin (application/octet-stream).
 * Headers:
 *   Authorization: Bearer <FIRMWARE_PUBLISH_TOKEN>
 *   X-Firmware-Version: 0.2.0
 *   X-Firmware-Signature: base64 DER ECDSA signature of the manifest
 *   X-Rollout-Percent: optional, 1-100 (default 100)
 *
 * The token only lets a release be stored; it can't make one a pet will
 * install. That takes the signature, which is checked here too
 * (FIRMWARE_PUBLIC_KEY_PEM) so a wrong key or file is caught now.
 */
export async function POST(request: NextRequest) {
  if (!publishTokenOk(request.headers.get("authorization"), process.env.FIRMWARE_PUBLISH_TOKEN)) {
    return NextResponse.json({ success: false, error: "Not allowed" }, { status: 401 })
  }
  const publicKey = process.env.FIRMWARE_PUBLIC_KEY_PEM
  if (!publicKey) {
    return NextResponse.json({ success: false, error: "FIRMWARE_PUBLIC_KEY_PEM is not set" }, { status: 500 })
  }
  if (!publicKeyReadable(publicKey)) {
    return NextResponse.json(
      { success: false, error: "FIRMWARE_PUBLIC_KEY_PEM isn't a public key this server can read: paste it again" },
      { status: 500 }
    )
  }

  const version = (request.headers.get("x-firmware-version") || "").trim()
  const code = firmwareVersionCode(version)
  if (code === null) {
    return NextResponse.json({ success: false, error: "Version must look like 0.2.0" }, { status: 400 })
  }
  const signature = (request.headers.get("x-firmware-signature") || "").trim()
  const rolloutHeader = request.headers.get("x-rollout-percent")
  const rollout = rolloutHeader === null ? 100 : Math.round(Number(rolloutHeader))
  if (!Number.isFinite(rollout) || rollout < 1 || rollout > 100) {
    return NextResponse.json({ success: false, error: "Rollout must be 1-100" }, { status: 400 })
  }

  const body = new Uint8Array(await request.arrayBuffer())
  // An ESP32 app image starts with the 0xE9 magic byte
  if (body.length < 1024 || body.length > FIRMWARE_MAX_BYTES || body[0] !== 0xe9) {
    return NextResponse.json({ success: false, error: "That isn't a SatoshiPet firmware file" }, { status: 400 })
  }
  const sha256 = sha256Hex(body)
  const manifest = firmwareManifest(version, code, body.length, sha256)
  if (!signature || !verifyFirmwareSignature(manifest, signature, publicKey)) {
    return NextResponse.json({ success: false, error: "Signature doesn't match (wrong key, version or file?)" }, { status: 400 })
  }

  const admin = createAdminClient()
  const { data: newest } = await admin
    .from("firmware_releases")
    .select("version, version_code")
    .order("version_code", { ascending: false })
    .limit(1)
  if (newest?.length && newest[0].version_code >= code) {
    return NextResponse.json(
      { success: false, error: `Version must be newer than ${newest[0].version}` },
      { status: 409 }
    )
  }

  const { error: uploadError } = await admin.storage
    .from(FIRMWARE_BUCKET)
    .upload(`${version}.bin`, body, { contentType: "application/octet-stream", upsert: false })
  if (uploadError) {
    console.error("[firmware] upload failed:", uploadError.message)
    return NextResponse.json({ success: false, error: "Couldn't store the file" }, { status: 500 })
  }
  const { error: insertError } = await admin.from("firmware_releases").insert({
    version,
    version_code: code,
    size: body.length,
    sha256,
    signature,
    rollout_percent: rollout,
  })
  if (insertError) {
    await admin.storage.from(FIRMWARE_BUCKET).remove([`${version}.bin`])
    console.error("[firmware] release insert failed:", insertError.message)
    return NextResponse.json({ success: false, error: "Couldn't save the release" }, { status: 500 })
  }
  return NextResponse.json({ success: true, version, code, size: body.length, sha256, rollout })
}
