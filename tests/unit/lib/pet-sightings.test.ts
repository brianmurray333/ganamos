import { describe, it, expect, vi } from "vitest"
import { clientIp, hashIp, isPetWaitingNear, recordPetSighting, SIGHTING_WINDOW_SECONDS } from "@/lib/pet-sightings"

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
})
