/**
 * Game rooms (multiplayer Pickleball, Flappy Pet, Sat Catcher with bets).
 *
 * Devices authenticate every game call with their id plus a per-device secret
 * (X-Device-Id + X-Device-Secret). The id alone is not enough: ids used to be
 * shared with other players. The pet generates the secret and claims it once
 * through the device config endpoint (see claimGameSecret); only its sha256 is
 * stored.
 *
 * All money moves inside the database functions in
 * supabase/migrations/20261126000000_game_rooms.sql; these helpers only
 * authenticate, call them, and translate their errors.
 */
import { NextRequest, NextResponse } from "next/server"
import { createHash, randomBytes, timingSafeEqual } from "crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { getShopItem } from "@/lib/pet-shop/catalog"
import { checkRateLimit } from "@/lib/rate-limiter"

export const GAME_TYPES = ["pickleball", "flappy", "satcatcher"] as const
export type GameType = (typeof GAME_TYPES)[number]
export const BET_SIZES = [0, 10, 50, 100, 500] as const

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SECRET_RE = /^[0-9a-f]{64}$/

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v)
}

export function isGameType(v: unknown): v is GameType {
  return typeof v === "string" && (GAME_TYPES as readonly string[]).includes(v)
}

export function hashGameSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex")
}

function secretsMatch(secret: string, storedHash: string): boolean {
  const a = Buffer.from(hashGameSecret(secret), "hex")
  const b = Buffer.from(storedHash, "hex")
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * A device claims its game secret: the pet generates it and sends it in the
 * config request (X-Game-Secret-Claim). Only the pet's owner can let a secret
 * in: a claim is stored only when the same request proves the owner just
 * linked the pet (`ownerLinked`: the pairing code they entered in the app
 * matches). Otherwise a claim is accepted only if it repeats the stored
 * secret, so a retry after a lost response still works and nobody else can
 * set or replace it. Only the hash is stored; the server never sends a secret.
 */
export async function claimGameSecret(
  supabase: SupabaseClient,
  deviceId: string,
  secret: string,
  opts: { ownerLinked: boolean }
): Promise<boolean> {
  if (!SECRET_RE.test(secret)) return false
  const hash = hashGameSecret(secret)
  if (opts.ownerLinked) {
    const { data, error } = await supabase
      .from("devices")
      .update({ game_secret_hash: hash, game_secret_issued_at: new Date().toISOString() })
      .eq("id", deviceId)
      .select("id")
    return !error && !!data && data.length === 1
  }
  const { data: device } = await supabase.from("devices").select("game_secret_hash").eq("id", deviceId).maybeSingle()
  if (!device?.game_secret_hash) return false
  const a = Buffer.from(hash, "hex")
  const b = Buffer.from(device.game_secret_hash, "hex")
  return a.length === b.length && timingSafeEqual(a, b)
}

/** A pairing code that has been used to link a pet: random, never shown or guessable. */
export function consumedPairingCode(): string {
  return `USED-${randomBytes(9).toString("hex").toUpperCase()}`
}

/**
 * A pet's pairing code as it is stored once the pet has proven its device id
 * (devices.pairing_code). The bare code then no longer finds the pet, so it
 * can't be used to read the pet's details; but the pet can still link its
 * game secret later (a firmware update), by sending its id with the code:
 * see isOwnerLinkCode.
 */
export function linkedPairingCode(deviceId: string, code: string): string {
  return `LINK-${createHash("sha256").update(`${deviceId}:${code.toUpperCase()}`, "utf8").digest("hex")}`
}

/** A code a pet shows on its screen (not yet used up) */
export function isLivePairingCode(v: unknown): v is string {
  return typeof v === "string" && /^[A-Z0-9]{6}$/.test(v)
}

/** Whether `code`, sent with this device's id, matches what is stored for it */
export function isOwnerLinkCode(stored: unknown, deviceId: string, code: string | null): boolean {
  if (!code || typeof stored !== "string") return false
  const want = isLivePairingCode(stored) ? code.toUpperCase() : linkedPairingCode(deviceId, code)
  const a = Buffer.from(stored, "utf8")
  const b = Buffer.from(want, "utf8")
  return a.length === b.length && timingSafeEqual(a, b)
}

// ----- Nearby play -----
// A room's "nearby code": 12 random bytes the API makes when a room opens and
// gives to the host pet only. The host broadcasts it in its ESP-NOW invite, so
// only pets in radio range learn it; with it a pet may join that open room even
// across families. Only its sha256 is stored (game_rooms.nearby_code_hash).
const NEARBY_CODE_RE = /^[0-9a-f]{24}$/

export function makeNearbyCode(): { code: string; hash: string } {
  const code = randomBytes(12).toString("hex")
  return { code, hash: createHash("sha256").update(code, "utf8").digest("hex") }
}

/** A well-formed nearby code (24 hex characters), lowercased, or null */
export function normaliseNearbyCode(v: unknown): string | null {
  if (typeof v !== "string") return null
  const c = v.trim().toLowerCase()
  return NEARBY_CODE_RE.test(c) ? c : null
}

/**
 * Each pet may present a nearby code only so often (a pet hears a handful of
 * invites at most). On top of this the database stops accepting codes for a
 * room after 20 wrong ones; codes are 96 random bits, so guessing is hopeless
 * anyway.
 */
export function nearbyAttemptAllowed(deviceId: string): boolean {
  return checkRateLimit(`game-nearby-${deviceId}`, { maxRequests: 30, windowMs: 10 * 60 * 1000 }).allowed
}

export type GameDevice = { id: string; user_id: string; pet_name: string }

/** The X-Device-Id / X-Device-Secret pair on a request, when well-formed */
export function readDeviceSecretHeaders(request: NextRequest): { deviceId: string; secret: string } | null {
  const deviceId = request.headers.get("x-device-id")?.trim() || ""
  const secret = request.headers.get("x-device-secret")?.trim().toLowerCase() || ""
  return isUuid(deviceId) && SECRET_RE.test(secret) ? { deviceId, secret } : null
}

/**
 * The paired device these headers prove (id plus its claimed secret), or null.
 * Used by every device call that moves sats (game rooms, the pet shop).
 */
export async function verifyDeviceSecret(
  supabase: SupabaseClient,
  creds: { deviceId: string; secret: string }
): Promise<GameDevice | null> {
  const { data: device } = await supabase
    .from("devices")
    .select("id, user_id, pet_name, status, game_secret_hash")
    .eq("id", creds.deviceId)
    .maybeSingle()
  if (!device || device.status !== "paired" || !device.user_id || !device.game_secret_hash) return null
  if (!secretsMatch(creds.secret, device.game_secret_hash)) return null
  return { id: device.id, user_id: device.user_id, pet_name: device.pet_name }
}

/** Authenticate a game call. Returns the device, or a ready error response. */
export async function authenticateGameDevice(
  request: NextRequest,
  supabase: SupabaseClient
): Promise<{ device: GameDevice } | { response: NextResponse }> {
  const creds = readDeviceSecretHeaders(request)
  if (!creds) return { response: gameError("unauthorized") }
  const rl = checkRateLimit(`game-rooms-${creds.deviceId}`, { maxRequests: 120, windowMs: 60 * 1000 })
  if (!rl.allowed) return { response: gameError("rate_limited") }

  const device = await verifyDeviceSecret(supabase, creds)
  if (!device) return { response: gameError("unauthorized") }
  return { device }
}

// What a device shows for each failure. Short: the screen fits ~21 characters a line.
const ERRORS: Record<string, { status: number; message: string }> = {
  unauthorized: { status: 401, message: "Update your pet to play with friends" },
  rate_limited: { status: 429, message: "Slow down a moment" },
  invalid_game: { status: 400, message: "Unknown game" },
  invalid_bet: { status: 400, message: "Bets are Free, 10, 50, 100 or 500 sats" },
  invalid_score: { status: 400, message: "Invalid score" },
  invalid_result: { status: 400, message: "Invalid result" },
  invalid_request: { status: 400, message: "Invalid request" },
  insufficient_balance: { status: 402, message: "Not enough sats" },
  already_in_room: { status: 409, message: "Already in a room" },
  room_not_found: { status: 404, message: "Room not found" },
  room_closed: { status: 409, message: "Room is closed" },
  room_full: { status: 409, message: "Room is full" },
  not_in_room: { status: 409, message: "Not in this room" },
  not_host: { status: 403, message: "Only the host can start" },
  need_two_players: { status: 409, message: "Need 2 players" },
  game_in_progress: { status: 409, message: "Game in progress" },
  not_your_turn: { status: 409, message: "Not your turn" },
  turn_not_started: { status: 409, message: "Turn not started" },
  implausible_score: { status: 422, message: "Score not accepted" },
  turn_expired: { status: 409, message: "Time ran out" },
  device_not_found: { status: 404, message: "Pet not found" },
}

export function gameError(code: string): NextResponse {
  const e = ERRORS[code] || { status: 500, message: "Something went wrong" }
  return NextResponse.json({ success: false, error: code, message: e.message }, { status: e.status })
}

/** Call a game_room_* database function; map its exception to an error response. */
export async function callGameRpc(
  supabase: SupabaseClient,
  fn: string,
  args: Record<string, unknown>
): Promise<NextResponse> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) {
    const code = Object.keys(ERRORS).find((k) => error.message === k || error.message?.includes(k))
    if (!code) console.error(`[game-rooms] ${fn} failed:`, error.message)
    return gameError(code || "server_error")
  }
  if (data && typeof data === "object" && "error" in (data as Record<string, unknown>)) {
    const code = String((data as Record<string, unknown>).error)
    // A refusal that must still commit (a wrong nearby code is counted): no room view to send
    if (code === "room_not_found") return gameError(code)
    return NextResponse.json({ success: false, error: code, message: ERRORS[code]?.message || "Something went wrong", room: data }, { status: 409 })
  }
  return NextResponse.json({ success: true, room: data ?? null })
}

/** Normalise a MAC like aa:bb:cc:dd:ee:ff, or null. */
export function normaliseMac(v: unknown): string | null {
  if (typeof v !== "string") return null
  const m = v.trim().toUpperCase()
  return /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(m) ? m : null
}

/**
 * Adds each joined player's pet look (petType, wearing) to a room view, for
 * the pets' versus screen. Only the pet's type, the shop item it wears and,
 * for a pet wearing the Ambassador rosette, the number on it (referralCount:
 * friends that kid brought in, as their own pet shows) are added; never device
 * or account ids. Players are matched by seat. Returns
 * the room unchanged if anything can't be read.
 */
export async function withPlayerLooks(supabase: SupabaseClient, roomId: string, room: any): Promise<any> {
  try {
    if (!room || !Array.isArray(room.players) || room.players.length === 0) return room
    const { data: seats } = await supabase
      .from("game_room_players")
      .select("seat, device_id")
      .eq("room_id", roomId)
      .eq("status", "joined")
    if (!seats?.length) return room
    const deviceIds = seats.map((s: { device_id: string }) => s.device_id)
    const { data: devices } = await supabase.from("devices").select("id, user_id, pet_type").in("id", deviceIds)
    const userIds = [...new Set((devices || []).map((d: { user_id: string }) => d.user_id).filter(Boolean))]
    const { data: outfits } = userIds.length
      ? await supabase.from("pet_outfits").select("user_id, item_id").in("user_id", userIds)
      : { data: [] as Array<{ user_id: string; item_id: string | null }> }
    const deviceById = new Map((devices || []).map((d: any) => [d.id, d]))
    const wornByUser = new Map((outfits || []).map((o: any) => [o.user_id, o.item_id]))
    // The rosette's number, only for kids wearing it
    const ambassadors = userIds.filter((u) => wornByUser.get(u) === "ambassador")
    const referralsByUser = new Map<string, number>()
    if (ambassadors.length) {
      const { data: rewards } = await supabase
        .from("referral_rewards")
        .select("referrer_id")
        .in("referrer_id", ambassadors)
        .eq("status", "rewarded")
      for (const r of (rewards || []) as Array<{ referrer_id: string }>) {
        referralsByUser.set(r.referrer_id, (referralsByUser.get(r.referrer_id) ?? 0) + 1)
      }
    }
    const lookBySeat = new Map<number, { petType: string | null; wearing: string | null; referralCount?: number }>()
    for (const s of seats as Array<{ seat: number; device_id: string }>) {
      const d: any = deviceById.get(s.device_id)
      const worn = d ? wornByUser.get(d.user_id) : null
      const wearing = worn && getShopItem(worn) ? worn : null
      lookBySeat.set(s.seat, {
        petType: d?.pet_type ?? null,
        wearing,
        ...(wearing === "ambassador" ? { referralCount: referralsByUser.get(d.user_id) ?? 0 } : {}),
      })
    }
    return { ...room, players: room.players.map((p: any) => ({ ...p, ...(lookBySeat.get(p.seat) ?? { petType: null, wearing: null }) })) }
  } catch {
    return room
  }
}

/**
 * Adds the host pet's look (hostPetType, hostWearing) to each listed room,
 * for the join invite. Only rooms already in the list (which the device may
 * see) are looked up, and only the pet's type and worn shop item are added;
 * never device or account ids. Returns the rooms unchanged on any error.
 */
export async function withHostLooks(supabase: SupabaseClient, rooms: any[]): Promise<any[]> {
  const blank = (r: any) => ({ ...r, hostPetType: null, hostWearing: null })
  try {
    if (!Array.isArray(rooms) || rooms.length === 0) return rooms
    const roomIds = rooms.map((r) => r?.roomId).filter((id) => typeof id === "string")
    if (!roomIds.length) return rooms.map(blank)
    const { data: hosts } = await supabase
      .from("game_room_players")
      .select("room_id, device_id")
      .in("room_id", roomIds)
      .eq("seat", 0)
    if (!hosts?.length) return rooms.map(blank)
    const deviceIds = [...new Set(hosts.map((h: { device_id: string }) => h.device_id))]
    const { data: devices } = await supabase.from("devices").select("id, user_id, pet_type").in("id", deviceIds)
    const userIds = [...new Set((devices || []).map((d: { user_id: string }) => d.user_id).filter(Boolean))]
    const { data: outfits } = userIds.length
      ? await supabase.from("pet_outfits").select("user_id, item_id").in("user_id", userIds)
      : { data: [] as Array<{ user_id: string; item_id: string | null }> }
    const deviceById = new Map((devices || []).map((d: any) => [d.id, d]))
    const wornByUser = new Map((outfits || []).map((o: any) => [o.user_id, o.item_id]))
    const hostByRoom = new Map(hosts.map((h: any) => [h.room_id, h.device_id]))
    return rooms.map((r) => {
      const d: any = deviceById.get(hostByRoom.get(r?.roomId))
      const worn = d ? wornByUser.get(d.user_id) : null
      return { ...r, hostPetType: d?.pet_type ?? null, hostWearing: worn && getShopItem(worn) ? worn : null }
    })
  } catch {
    return rooms
  }
}
