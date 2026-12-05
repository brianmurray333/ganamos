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
