import { NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { checkRateLimit, RATE_LIMITS } from "@/lib/rate-limiter"
import { getDeviceIdFromRequest, maskDeviceId } from "@/lib/device-identity"
import { GAMES_PER_DAY_MAX, familyGameLimitFor, gameDayFor, isUsableGameDay, recordGamesStarted } from "@/lib/game-time"

export const dynamic = "force-dynamic"

/**
 * A pet reports how many games its kid has started today:
 *   POST { day: "YYYY-MM-DD", gamesToday: n }  (the pet's local day, its running count)
 * The server keeps the highest count it has seen for that day (a retry or a
 * reset pet never lowers it; counts above 200 are saved as 200) and answers
 *   { success, gamesToday, gameLimitGames, gameBonusGames }
 * so the pet can correct itself. gameLimitGames 0 is no limit.
 * Only the device's own paired owner is ever written.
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

  const rate = checkRateLimit(`game-count:${deviceId}`, RATE_LIMITS.DEVICE_CONFIG)
  if (!rate.allowed) return NextResponse.json({ success: false, error: "Rate limit exceeded" }, { status: 429 })

  const { day, gamesToday } = body || {}
  if (!isUsableGameDay(day) || !Number.isInteger(gamesToday) || gamesToday < 0) {
    return NextResponse.json({ success: false, error: "Invalid day or gamesToday" }, { status: 400 })
  }

  const supabase = createServerSupabaseClient()
  const { data: device } = await supabase
    .from("devices")
    .select("id, user_id")
    .eq("id", deviceId)
    .eq("status", "paired")
    .maybeSingle()
  if (!device?.user_id) {
    console.warn("[game-count] unknown device", maskDeviceId(deviceId))
    return NextResponse.json({ success: false, error: "Device not found" }, { status: 404 })
  }

  const saved = await recordGamesStarted(supabase, device.user_id, day, Math.min(gamesToday, GAMES_PER_DAY_MAX))
  if ("error" in saved) {
    console.error("[game-count] record failed:", saved.error)
    return NextResponse.json({ success: false, error: "Failed to record" }, { status: 500 })
  }

  const limit = await familyGameLimitFor(supabase, device.user_id)
  const today = await gameDayFor(supabase, device.user_id, day)

  return NextResponse.json({
    success: true,
    gamesToday: saved.gamesToday,
    gameLimitGames: limit?.games ?? 0,
    gameBonusGames: today.bonusGames,
  })
}
