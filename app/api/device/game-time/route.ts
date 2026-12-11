import { NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { checkRateLimit, RATE_LIMITS } from "@/lib/rate-limiter"
import { getDeviceIdFromRequest, maskDeviceId } from "@/lib/device-identity"
import { familyGameLimitFor, isUsableGameDay } from "@/lib/game-time"

export const dynamic = "force-dynamic"

/**
 * A pet reports how long its kid has played today: { day, seconds }, the
 * pet's running total for its local day. The server keeps the highest
 * total, so a retry or a reset pet never lowers it, and answers with the
 * family's limit and today's bonus so the pet can correct itself.
 */
export async function POST(request: NextRequest) {
  let body: any = null
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ success: false, error: "Invalid request" }, { status: 400 })
  }

  const deviceId = getDeviceIdFromRequest(request, body)
  if (!deviceId) return NextResponse.json({ success: false, error: "Missing device" }, { status: 400 })

  const rate = checkRateLimit(`game-time:${deviceId}`, RATE_LIMITS.DEVICE_CONFIG)
  if (!rate.allowed) return NextResponse.json({ success: false, error: "Rate limit exceeded" }, { status: 429 })

  const { day, seconds } = body || {}
  if (!isUsableGameDay(day) || !Number.isInteger(seconds) || seconds < 0 || seconds > 86400) {
    return NextResponse.json({ success: false, error: "Invalid day or seconds" }, { status: 400 })
  }

  const supabase = createServerSupabaseClient()
  const { data: device } = await supabase
    .from("devices")
    .select("id, user_id")
    .eq("id", deviceId)
    .eq("status", "paired")
    .maybeSingle()
  if (!device) {
    console.warn("[game-time] unknown device", maskDeviceId(deviceId))
    return NextResponse.json({ success: false, error: "Device not found" }, { status: 404 })
  }

  const { data: total, error } = await supabase.rpc("ganamos_record_game_seconds" as any, {
    p_user_id: device.user_id,
    p_day: day,
    p_seconds: seconds,
  })
  if (error) {
    console.error("[game-time] record failed:", error)
    return NextResponse.json({ success: false, error: "Failed to record" }, { status: 500 })
  }

  const limit = await familyGameLimitFor(supabase, device.user_id)
  const { data: row } = await supabase.from("game_time_daily" as any).select("bonus_minutes").eq("user_id", device.user_id).eq("day", day).maybeSingle()

  return NextResponse.json({
    success: true,
    gameSecondsToday: total ?? seconds,
    gameLimitMin: limit?.minutes ?? 0,
    gameBonusMin: (row as any)?.bonus_minutes ?? 0,
  })
}
