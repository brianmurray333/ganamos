/**
 * "Is an unpaired pet waiting on this network?"
 *
 * An unpaired pet calls /api/device/config with its pairing code every few
 * seconds and gets a 404 until someone pairs it. Each of those calls records
 * a sighting: an HMAC of the caller's public IP and the time. The Connect Pet
 * sheet then asks /api/device/nearby, which checks for a recent sighting from
 * the phone's own public IP: the same home network, behind the same router.
 *
 * This is only a hint for the screen (it moves on to "enter the code"). It
 * never reveals a pairing code or pairs anything, so neighbours sharing one
 * address learn nothing they could use. See 20261205000000_pet_sightings.sql.
 */
import { createHmac } from "crypto"
import type { SupabaseClient } from "@supabase/supabase-js"

/** A pet counts as waiting if it called within this many seconds. */
export const SIGHTING_WINDOW_SECONDS = 45

/** The caller's public IP as Vercel reports it, or null if unknown. */
export function clientIp(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim()
  const ip = forwarded || headers.get("x-real-ip")?.trim() || ""
  return ip && ip !== "unknown" ? ip : null
}

/** Keyed hash of an IP; the key never leaves the server. */
export function hashIp(ip: string, key = process.env.SUPABASE_SECRET_API_KEY || ""): string | null {
  if (!key) return null
  return createHmac("sha256", key).update(`pet-sighting:${ip}`).digest("hex")
}

/** Records that an unpaired pet called from this IP. Never throws. */
export async function recordPetSighting(admin: SupabaseClient, ip: string | null): Promise<void> {
  const ipHash = ip ? hashIp(ip) : null
  if (!ipHash) return
  try {
    await admin.from("pet_sightings").upsert({ ip_hash: ipHash, last_seen: new Date().toISOString() })
  } catch (error) {
    console.error("[pet-sightings] record failed:", error)
  }
}

/** True if an unpaired pet called from this IP within the window. */
export async function isPetWaitingNear(admin: SupabaseClient, ip: string | null, now = Date.now()): Promise<boolean> {
  const ipHash = ip ? hashIp(ip) : null
  if (!ipHash) return false
  const since = new Date(now - SIGHTING_WINDOW_SECONDS * 1000).toISOString()
  const { data, error } = await admin
    .from("pet_sightings")
    .select("ip_hash")
    .eq("ip_hash", ipHash)
    .gte("last_seen", since)
    .limit(1)
  if (error) {
    console.error("[pet-sightings] lookup failed:", error)
    return false
  }
  return !!data?.length
}

/*
 * Pairing-code sightings share the pet_sightings table (no schema change).
 * The same keyed HMAC, over a different prefix (`pet-code:` instead of
 * `pet-sighting:`), keeps the two kinds of row apart: a code row can never
 * collide with or be mistaken for an IP row, and neither reveals its input.
 * Register uses it to refuse a code that no pet is actually showing.
 */

/** A code counts as on a pet's screen if the pet asked about it this recently. */
export const CODE_SIGHTING_WINDOW_SECONDS = 90

/** Upper-cases a typed pairing code and drops spaces. */
export function normalizePairingCode(code: string): string {
  return code.trim().toUpperCase()
}

/** Keyed hash of a pairing code, in its own namespace in pet_sightings. */
export function hashPairingCode(code: string, key = process.env.SUPABASE_SECRET_API_KEY || ""): string | null {
  const clean = normalizePairingCode(code)
  if (!key || !clean) return null
  return createHmac("sha256", key).update(`pet-code:${clean}`).digest("hex")
}

/** Records that an unpaired pet is showing this code. Never throws. */
export async function recordPairingCodeSeen(admin: SupabaseClient, code: string | null): Promise<void> {
  const codeHash = code ? hashPairingCode(code) : null
  if (!codeHash) return
  try {
    await admin.from("pet_sightings").upsert({ ip_hash: codeHash, last_seen: new Date().toISOString() })
  } catch (error) {
    console.error("[pet-sightings] code record failed:", error)
  }
}

/** True if a pet asked about this code within the window. */
export async function wasPairingCodeSeenRecently(
  admin: SupabaseClient,
  code: string | null,
  now = Date.now(),
): Promise<boolean> {
  const codeHash = code ? hashPairingCode(code) : null
  if (!codeHash) return false
  const since = new Date(now - CODE_SIGHTING_WINDOW_SECONDS * 1000).toISOString()
  const { data, error } = await admin
    .from("pet_sightings")
    .select("ip_hash")
    .eq("ip_hash", codeHash)
    .gte("last_seen", since)
    .limit(1)
  if (error) {
    console.error("[pet-sightings] code lookup failed:", error)
    return false
  }
  return !!data?.length
}

/*
 * "Someone has this pet's setup open" (/pet/CODE): a third namespace in the
 * same table (`pet-scan:`). The pet's next 404 says `scanned: true`, and it
 * swaps its QR code for a rocking egg while the grown-up finishes setup.
 * It reveals nothing but that, and only to whoever already has the code.
 *
 * The mark is short-lived: the open setup sheet refreshes it every
 * PAIRING_SCAN_HEARTBEAT_SECONDS and clears it when it closes, so a parent
 * who backs out leaves the pet showing its QR again within one check-in.
 */

/** A scan counts this long after its last refresh. */
export const PAIRING_SCAN_WINDOW_SECONDS = 45
/** How often an open setup sheet refreshes its scan (well inside the window). */
export { PAIRING_SCAN_HEARTBEAT_SECONDS } from "./pet-scan-heartbeat"

export function hashPairingScan(code: string, key = process.env.SUPABASE_SECRET_API_KEY || ""): string | null {
  const clean = normalizePairingCode(code)
  if (!key || !clean) return null
  return createHmac("sha256", key).update(`pet-scan:${clean}`).digest("hex")
}

/** Records that this pet's QR link was opened. Never throws. */
export async function recordPairingCodeScanned(admin: SupabaseClient, code: string | null): Promise<void> {
  const scanHash = code ? hashPairingScan(code) : null
  if (!scanHash) return
  try {
    await admin.from("pet_sightings").upsert({ ip_hash: scanHash, last_seen: new Date().toISOString() })
  } catch (error) {
    console.error("[pet-sightings] scan record failed:", error)
  }
}

/** Setup was closed: the pet goes back to its QR code. Never throws. */
export async function clearPairingCodeScanned(admin: SupabaseClient, code: string | null): Promise<void> {
  const scanHash = code ? hashPairingScan(code) : null
  if (!scanHash) return
  try {
    await admin.from("pet_sightings").delete().eq("ip_hash", scanHash)
  } catch (error) {
    console.error("[pet-sightings] scan clear failed:", error)
  }
}

/** True if this pet's setup was open within the window. Never throws. */
export async function wasPairingCodeScannedRecently(
  admin: SupabaseClient,
  code: string | null,
  now = Date.now(),
): Promise<boolean> {
  const scanHash = code ? hashPairingScan(code) : null
  if (!scanHash) return false
  try {
    const since = new Date(now - PAIRING_SCAN_WINDOW_SECONDS * 1000).toISOString()
    const { data, error } = await admin
      .from("pet_sightings")
      .select("ip_hash")
      .eq("ip_hash", scanHash)
      .gte("last_seen", since)
      .limit(1)
    if (error) return false
    return !!data?.length
  } catch {
    return false
  }
}
