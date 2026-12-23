import { describe, it, expect, vi } from "vitest"
import {
  clientIp,
  CODE_SIGHTING_WINDOW_SECONDS,
  hashIp,
  hashPairingCode,
  isPetWaitingNear,
  recordPairingCodeSeen,
  recordPetSighting,
  SIGHTING_WINDOW_SECONDS,
  wasPairingCodeSeenRecently,
  hashPairingScan,
  recordPairingCodeScanned,
  wasPairingCodeScannedRecently,
  PAIRING_SCAN_WINDOW_SECONDS,
  PAIRING_SCAN_HEARTBEAT_SECONDS,
  clearPairingCodeScanned,
} from "@/lib/pet-sightings"

const KEY = "test-secret"

/** A tiny stand-in for the admin client: one table, upsert + filtered select */
function fakeAdmin(rows: Array<{ ip_hash: string; last_seen: string }> = []) {
  const table = [...rows]
  return {
    rows: table,
    from: vi.fn(() => ({
      upsert: async (row: { ip_hash: string; last_seen: string }) => {
        const i = table.findIndex((r) => r.ip_hash === row.ip_hash)
        if (i >= 0) table[i] = row
        else table.push(row)
        return { error: null }
      },
      delete: () => ({
        eq: async (col: "ip_hash", v: string) => {
          for (let i = table.length - 1; i >= 0; i--) if (table[i][col] === v) table.splice(i, 1)
          return { error: null }
        },
      }),
      select: () => {
        const filters: Array<(r: { ip_hash: string; last_seen: string }) => boolean> = []
        const q = {
          eq: (col: "ip_hash", v: string) => (filters.push((r) => r[col] === v), q),
          gte: (col: "last_seen", v: string) => (filters.push((r) => r[col] >= v), q),
          limit: async () => ({ data: table.filter((r) => filters.every((f) => f(r))), error: null }),
        }
        return q
      },
    })),
  }
}

describe("pet sightings", () => {
  it("reads the caller's IP from the first x-forwarded-for entry, then x-real-ip", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }))).toBe("203.0.113.7")
    expect(clientIp(new Headers({ "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2")
    expect(clientIp(new Headers())).toBeNull()
  })

  it("stores a keyed hash, never the IP itself", () => {
    const h = hashIp("203.0.113.7", KEY)
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(h).not.toContain("203")
    expect(hashIp("203.0.113.7", KEY)).toBe(h)
    expect(hashIp("203.0.113.8", KEY)).not.toBe(h)
    expect(hashIp("203.0.113.7", "other-key")).not.toBe(h)
    expect(hashIp("203.0.113.7", "")).toBeNull() // no key: no hashing at all
  })

  it("finds a pet seen recently from the same network, and only that", async () => {
    process.env.SUPABASE_SECRET_API_KEY = KEY
    const admin = fakeAdmin()
    await recordPetSighting(admin as any, "203.0.113.7")
    expect(admin.rows).toHaveLength(1)
    expect(admin.rows[0].ip_hash).not.toContain("203")

    expect(await isPetWaitingNear(admin as any, "203.0.113.7")).toBe(true)
    expect(await isPetWaitingNear(admin as any, "198.51.100.2")).toBe(false)
    expect(await isPetWaitingNear(admin as any, null)).toBe(false)
  })

  it("forgets a pet that stopped calling in", async () => {
    process.env.SUPABASE_SECRET_API_KEY = KEY
    const old = new Date(Date.now() - (SIGHTING_WINDOW_SECONDS + 5) * 1000).toISOString()
    const admin = fakeAdmin([{ ip_hash: hashIp("203.0.113.7", KEY)!, last_seen: old }])
    expect(await isPetWaitingNear(admin as any, "203.0.113.7")).toBe(false)
  })

  it("keeps pairing codes in their own keyed namespace", () => {
    const h = hashPairingCode("abc123", KEY)
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(hashPairingCode(" ABC123 ", KEY)).toBe(h) // normalised
    expect(hashPairingCode("ABC124", KEY)).not.toBe(h)
    expect(hashPairingCode("ABC123", "")).toBeNull()
    // The same string as an IP and as a code never share a row
    expect(hashIp("ABC123", KEY)).not.toBe(h)
  })

  it("remembers a code a pet asked about, and only for the window", async () => {
    process.env.SUPABASE_SECRET_API_KEY = KEY
    const admin = fakeAdmin()
    await recordPairingCodeSeen(admin as any, "abc123")
    expect(admin.rows).toHaveLength(1)
    expect(admin.rows[0].ip_hash).not.toContain("ABC123")

    expect(await wasPairingCodeSeenRecently(admin as any, "ABC123")).toBe(true)
    expect(await wasPairingCodeSeenRecently(admin as any, "XYZ789")).toBe(false)
    expect(await wasPairingCodeSeenRecently(admin as any, null)).toBe(false)
    // A code sighting is not a network sighting
    expect(await isPetWaitingNear(admin as any, "ABC123")).toBe(false)

    const later = Date.now() + (CODE_SIGHTING_WINDOW_SECONDS + 5) * 1000
    expect(await wasPairingCodeSeenRecently(admin as any, "ABC123", later)).toBe(false)
  })

  it("remembers that a pet's QR link was opened, apart from its code sightings", async () => {
    process.env.SUPABASE_SECRET_API_KEY = KEY
    const admin = fakeAdmin()
    expect(await wasPairingCodeScannedRecently(admin as any, "AB12CD")).toBe(false)
    await recordPairingCodeSeen(admin as any, "AB12CD")
    expect(await wasPairingCodeScannedRecently(admin as any, "AB12CD")).toBe(false) // seen isn't scanned
    await recordPairingCodeScanned(admin as any, "ab12cd")
    expect(await wasPairingCodeScannedRecently(admin as any, "AB12CD")).toBe(true)
    expect(await wasPairingCodeScannedRecently(admin as any, "ZZ99ZZ")).toBe(false)
    expect(hashPairingScan("AB12CD", KEY)).not.toBe(hashPairingCode("AB12CD", KEY))
    const later = Date.now() + (PAIRING_SCAN_WINDOW_SECONDS + 5) * 1000
    expect(await wasPairingCodeScannedRecently(admin as any, "AB12CD", later)).toBe(false)
  })

  it("lets a scan lapse within a minute unless the open setup refreshes it", async () => {
    // Short enough that a parent who backs out frees the pet quickly; the
    // heartbeat stays well inside it so a slow request doesn't drop the egg
    expect(PAIRING_SCAN_WINDOW_SECONDS).toBeLessThanOrEqual(60)
    expect(PAIRING_SCAN_HEARTBEAT_SECONDS * 2).toBeLessThan(PAIRING_SCAN_WINDOW_SECONDS)
    process.env.SUPABASE_SECRET_API_KEY = KEY
    const admin = fakeAdmin()
    await recordPairingCodeScanned(admin as any, "AB12CD")
    const justInside = Date.now() + (PAIRING_SCAN_WINDOW_SECONDS - 5) * 1000
    expect(await wasPairingCodeScannedRecently(admin as any, "AB12CD", justInside)).toBe(true)
  })

  it("clears a scan when setup closes, and only that code's scan", async () => {
    process.env.SUPABASE_SECRET_API_KEY = KEY
    const admin = fakeAdmin()
    await recordPairingCodeSeen(admin as any, "AB12CD")
    await recordPairingCodeScanned(admin as any, "AB12CD")
    await recordPairingCodeScanned(admin as any, "ZZ99ZZ")
    await clearPairingCodeScanned(admin as any, "ab12cd")
    expect(await wasPairingCodeScannedRecently(admin as any, "AB12CD")).toBe(false)
    expect(await wasPairingCodeScannedRecently(admin as any, "ZZ99ZZ")).toBe(true)
    // The pet's own sighting (needed to pair) is untouched
    expect(await wasPairingCodeSeenRecently(admin as any, "AB12CD")).toBe(true)
    await clearPairingCodeScanned(admin as any, null) // no-op
  })
})
