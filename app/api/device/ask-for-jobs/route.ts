import { NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { checkRateLimit, RATE_LIMITS } from "@/lib/rate-limiter"
import { getDeviceIdFromRequest, maskDeviceId } from "@/lib/device-identity"
import { getAskParents, askRecipientsLabel } from "@/lib/job-asks"
import { sendJobAskEmail } from "@/lib/transaction-emails"
import { parseStickerId, petKindFromType } from "@/lib/pet-stickers"

export const dynamic = "force-dynamic"

// What reviving a fainted pet costs (app/api/device/pet/revive, pet_revive)
const REVIVE_COST = 100
export const revalidate = 0

/**
 * "Ask for more jobs" from a kid's Satoshi Pet: emails the kid's parents.
 *
 * Only a paired pet whose owner is an active kid with a linked, active parent
 * can ask (403 otherwise; the jobs list tells the pet via canAskForJobs).
 * One ask per kid per hour (record_job_ask, counted in the database) → 429
 * with reason "too_soon" and nextAllowedAt.
 *
 * Body: { openJobs, sticker?, reason? }. sticker is an id from
 * lib/pet-stickers; any other value is ignored, and the email then shows the
 * pet on its own. reason "fainted" (asked from the pet's fainted screen) makes
 * it a "<pet> fainted and needs 100 coins" email; the pet's name and the kid's
 * coins come from the database, never from the request. Any other reason is
 * ignored.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))
    const deviceId = getDeviceIdFromRequest(request, body)
    if (!deviceId) {
      return NextResponse.json({ success: false, error: "Device ID required" }, { status: 400 })
    }

    // In-memory guard against a stuck button; the real limit is in the database
    const perMinute = checkRateLimit(`ask:${deviceId}`, RATE_LIMITS.DEVICE_NOTIFY)
    if (!perMinute.allowed) {
      return NextResponse.json({ success: false, error: "Rate limit exceeded" }, { status: 429 })
    }

    const supabase = createServerSupabaseClient()
    const { data: device, error: deviceError } = await supabase
      .from("devices")
      .select("id, user_id, pet_type, pet_name")
      .eq("id", deviceId)
      .eq("status", "paired")
      .single()
    if (deviceError || !device?.user_id) {
      console.log("[Device Ask For Jobs] Device not found:", maskDeviceId(deviceId))
      return NextResponse.json({ success: false, error: "Device not found" }, { status: 404 })
    }

    const parents = await getAskParents(supabase, device.user_id)
    if (!parents.length) {
      return NextResponse.json({ success: false, error: "No parent to ask", reason: "no_parent" }, { status: 403 })
    }

    const { data: recorded, error: recordError } = await supabase.rpc("record_job_ask", { p_child_id: device.user_id })
    if (recordError || !recorded) {
      console.error("[Device Ask For Jobs] Couldn't record the ask:", recordError)
      return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
    }
    const result = recorded as { ok: boolean; id?: string; reason?: string; next_allowed_at?: string }
    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: "Already asked", reason: result.reason || "too_soon", nextAllowedAt: result.next_allowed_at ?? null },
        { status: 429 }
      )
    }

    const { data: child } = await supabase.from("profiles").select("name, pet_coins").eq("id", device.user_id).single()
    // Only shapes the email's wording; the pet sends how many jobs it saw
    const rawOpen = Number((body as { openJobs?: unknown }).openJobs)
    const openJobs = Number.isFinite(rawOpen) ? Math.max(0, Math.min(99, Math.floor(rawOpen))) : 0
    const sticker = parseStickerId((body as { sticker?: unknown }).sticker)
    const pet = petKindFromType(device.pet_type)
    // The fainted wording only while the kid really can't pay for the revive
    const coins = Math.max(0, Math.floor(Number((child as { pet_coins?: unknown } | null)?.pet_coins ?? 0)) || 0)
    const fainted =
      (body as { reason?: unknown }).reason === "fainted" && coins < REVIVE_COST
        ? { petName: typeof device.pet_name === "string" ? device.pet_name : "", coins, cost: REVIVE_COST }
        : null

    const sent = await Promise.all(
      parents.map((p) =>
        sendJobAskEmail({ toEmail: p.email, parentName: p.name, childName: child?.name || "", openJobs, pet, sticker, fainted })
          .then((r: { success?: boolean } | undefined) => !!r?.success)
          .catch((e: unknown) => {
            console.error("[Device Ask For Jobs] Email failed:", e)
            return false
          })
      )
    )
    if (!sent.some(Boolean)) {
      // Nobody was told: take the ask back so the kid can try again soon
      if (result.id) {
        const { error: releaseError } = await supabase.from("job_asks").delete().eq("id", result.id)
        if (releaseError) console.error("[Device Ask For Jobs] Couldn't release the ask:", releaseError)
      }
      return NextResponse.json({ success: false, error: "Couldn't send the email" }, { status: 502 })
    }

    // Name only the parents whose email went out
    const reached = parents.filter((_, i) => sent[i])
    const response = NextResponse.json({ success: true, sentTo: askRecipientsLabel(reached) })
    response.headers.set("Cache-Control", "no-store")
    return response
  } catch (error) {
    console.error("[Device Ask For Jobs] Error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}
