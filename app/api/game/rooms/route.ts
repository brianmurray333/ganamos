import { NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import {
  authenticateGameDevice,
  callGameRpc,
  withHostLooks,
  gameError,
  isGameType,
  isUuid,
  makeNearbyCode,
  nearbyAttemptAllowed,
  normaliseMac,
  normaliseNearbyCode,
  BET_SIZES,
} from "@/lib/game-rooms"

export const dynamic = "force-dynamic"

/**
 * GET /api/game/rooms?game=flappy
 * Open rooms this device may join (family and shared Ganamos groups), the
 * device's spendable balance, and the room it is already in, if any.
 * Headers: X-Device-Id, X-Device-Secret.
 * Nearby play: X-Nearby-Room + X-Nearby-Code (from a host's ESP-NOW invite)
 * also list that one room, whoever's it is, if the code is right and the room
 * is open; it carries `nearby: true` when it's listed only because of the code.
 */
export async function GET(request: NextRequest) {
  const supabase = createServerSupabaseClient()
  const auth = await authenticateGameDevice(request, supabase)
  if ("response" in auth) return auth.response

  const game = request.nextUrl.searchParams.get("game")
  if (game !== null && !isGameType(game)) return gameError("invalid_game")

  // A nearby room is only looked at with a well-formed id and code, within the
  // per-pet limit; otherwise the list is the usual one.
  const nearbyRoom = request.headers.get("x-nearby-room")?.trim().toLowerCase() || ""
  const nearbyCode = normaliseNearbyCode(request.headers.get("x-nearby-code"))
  const nearby = isUuid(nearbyRoom) && nearbyCode && nearbyAttemptAllowed(auth.device.id)
    ? { p_nearby_room: nearbyRoom, p_nearby_code: nearbyCode }
    : {}

  const [list, current] = await Promise.all([
    supabase.rpc("game_room_list", { p_device: auth.device.id, p_game: game, ...nearby }),
    supabase.rpc("game_room_current", { p_device: auth.device.id }),
  ])
  if (list.error || current.error) {
    console.error("[game-rooms] list failed:", list.error?.message || current.error?.message)
    return gameError("server_error")
  }
  // Each room's host pet look, for the pet's join invite
  const rooms = await withHostLooks(supabase, list.data?.rooms ?? [])
  return NextResponse.json({ success: true, ...list.data, rooms, current: current.data ?? null })
}

/**
 * POST /api/game/rooms  { game, bet, mac? }
 * Open a room as host. A bet is held from the host's balance right away.
 * The response's room carries `nearbyCode` (this response only, never again):
 * the host pet puts it in its ESP-NOW invite so pets nearby can join.
 */
export async function POST(request: NextRequest) {
  const supabase = createServerSupabaseClient()
  const auth = await authenticateGameDevice(request, supabase)
  if ("response" in auth) return auth.response

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return gameError("invalid_request")
  }
  const { game, bet } = body
  if (!isGameType(game)) return gameError("invalid_game")
  if (typeof bet !== "number" || !(BET_SIZES as readonly number[]).includes(bet)) return gameError("invalid_bet")
  const mac = normaliseMac(body.mac)
  if (game === "pickleball" && !mac) return gameError("invalid_request")

  const nearby = makeNearbyCode()
  const res = await callGameRpc(supabase, "game_room_create", {
    p_device: auth.device.id,
    p_game: game,
    p_bet: bet,
    p_mac: mac,
    p_nearby_hash: nearby.hash,
  })
  if (res.status !== 200) return res
  const created = await res.json()
  return NextResponse.json({ ...created, room: { ...created.room, nearbyCode: nearby.code } })
}
