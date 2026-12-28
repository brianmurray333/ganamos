import { describe, expect, it, vi } from "vitest"
import { loadPetSheetData, topScores } from "@/lib/pet-sheet-data"
import { inRollout } from "@/lib/firmware"

describe("best scores on the pet sheet", () => {
  it("released games with a score, best place first, at most 3", () => {
    const rows = topScores({
      flappy: { pb: 41, rank: 12, ladder: [] },
      pickleball: { pb: 2550, rank: 3, ladder: [] },
      satcatcher: { pb: null, rank: null, ladder: [] },
      pong: { pb: 99, rank: 1, ladder: [] }, // not released
      satfighter: { pb: 120, rank: null, ladder: [] },
    })
    expect(rows.map((r) => [r.name, r.score, r.rank])).toEqual([
      ["Pickleball", 2550, 3],
      ["Flappy Pet", 41, 12],
      ["Sat Fighter", 120, null],
    ])
  })
  it("none without scores", () => expect(topScores({})).toEqual([]))
})

/** A tiny stand-in for the service-role client: each table answers once per query */
function fakeDb(tables: Record<string, { data: any; error: any }>, rpcData: any = {}) {
  const q = (table: string) => {
    const result = tables[table] ?? { data: [], error: null }
    const chain: any = {}
    for (const m of ["select", "eq", "in", "is", "gt", "order", "limit"]) chain[m] = () => chain
    chain.maybeSingle = async () => ({ data: Array.isArray(result.data) ? result.data[0] ?? null : result.data, error: result.error })
    chain.then = (res: any, rej: any) => Promise.resolve(result).then(res, rej)
    return chain
  }
  return { from: vi.fn(q), rpc: vi.fn(async () => ({ data: rpcData, error: null })) } as any
}

const DEVICE = "00000000-0000-4000-8000-000000000001"

describe("loadPetSheetData", () => {
  it("an update waits when a newer release's rollout includes the pet", async () => {
    const db = fakeDb({
      firmware_releases: { data: [{ version: "0.1.33", version_code: 133, size: 1, sha256: "a", signature: "b", rollout_percent: 100 }], error: null },
    })
    const d = await loadPetSheetData(db, { id: DEVICE, user_id: "kid", pet_type: "dog", firmware_version: "0.1.32" })
    expect(d.updateWaiting).toBe(true)
  })

  it("up to date with no newer release (or one not rolled out to it); unknown without a version", async () => {
    const none = fakeDb({ firmware_releases: { data: [], error: null } })
    expect((await loadPetSheetData(none, { id: DEVICE, user_id: "kid", firmware_version: "0.1.32" })).updateWaiting).toBe(false)
    const staged = fakeDb({
      firmware_releases: { data: [{ version: "0.1.33", version_code: 133, size: 1, sha256: "a", signature: "b", rollout_percent: 1 }], error: null },
    })
    const expected = inRollout(DEVICE, 1)
    expect((await loadPetSheetData(staged, { id: DEVICE, user_id: "kid", firmware_version: "0.1.32" })).updateWaiting).toBe(expected)
    expect((await loadPetSheetData(none, { id: DEVICE, user_id: "kid", firmware_version: null })).updateWaiting).toBeNull()
    const broken = fakeDb({ firmware_releases: { data: null, error: { message: "x" } } })
    expect((await loadPetSheetData(broken, { id: DEVICE, user_id: "kid", firmware_version: "0.1.32" })).updateWaiting).toBeNull()
  })

  it("the latest job: an open one first, else the last one done", async () => {
    const open = fakeDb({
      group_members: { data: [], error: null },
      posts: { data: [{ id: "p1", title: "Feed the cat", description: "", reward: 500, created_at: "2026-12-01" }], error: null },
    })
    expect((await loadPetSheetData(open, { id: DEVICE, user_id: "kid" })).job).toEqual({ id: "p1", title: "Feed the cat", reward: 500, done: false })
  })

  it("draws a worn hat, and ignores a worn item that isn't one", async () => {
    const hat = fakeDb({ pet_outfits: { data: { item_id: "party" }, error: null } })
    const glasses = fakeDb({ pet_outfits: { data: { item_id: "shades" }, error: null } })
    const bare = fakeDb({ pet_outfits: { data: null, error: null } })
    const [a, b, c] = await Promise.all([hat, glasses, bare].map((db) => loadPetSheetData(db, { id: DEVICE, user_id: "kid", pet_type: "dog" })))
    expect(a.sprite.mask).not.toBe("")
    expect(b.sprite).toEqual(c.sprite)
  })
})
