import { describe, expect, it, vi } from "vitest"
import {
  GAMES_PER_DAY_MAX,
  familyGameLimitFor,
  gameDayFor,
  isGameLimitChoice,
  isUsableGameDay,
  recordGamesStarted,
} from "@/lib/game-time"
import { createFakeSupabase } from "@/tests/unit/helpers/fake-supabase-db"

describe("isUsableGameDay", () => {
  const now = new Date("2026-12-11T15:00:00Z")
  it("accepts today and the days either side (time zones)", () => {
    expect(isUsableGameDay("2026-12-11", now)).toBe(true)
    expect(isUsableGameDay("2026-12-10", now)).toBe(true)
    expect(isUsableGameDay("2026-12-12", now)).toBe(true)
  })
  it("rejects other days and anything that isn't a date", () => {
    expect(isUsableGameDay("2026-12-01", now)).toBe(false)
    expect(isUsableGameDay("2027-01-11", now)).toBe(false)
    expect(isUsableGameDay("2026-02-30", now)).toBe(false)
    expect(isUsableGameDay("today", now)).toBe(false)
    expect(isUsableGameDay(null, now)).toBe(false)
  })
})

describe("isGameLimitChoice", () => {
  it("allows only 3, 5, 10 and 20", () => {
    for (const n of [3, 5, 10, 20]) expect(isGameLimitChoice(n)).toBe(true)
    for (const n of [0, 1, 4, 15, 30, 21, "5", null, undefined, 5.5]) expect(isGameLimitChoice(n)).toBe(false)
  })
})

// A kid (child account of PARENT) in PARENT's family; the joined `groups`
// row sits on the membership as PostgREST would return it.
const FAMILY = "fam-1"
const PARENT = "parent-1"
const KID = "kid-1"
function db(gamesPerDay: unknown) {
  return createFakeSupabase({
    groups: [{ id: FAMILY, kind: "family", created_by: PARENT, games_per_day: gamesPerDay, game_minutes_per_day: 30 }],
    group_members: [
      { id: "m1", group_id: FAMILY, user_id: PARENT, role: "admin", status: "approved", created_at: "2026-01-01", groups: { kind: "family", created_by: PARENT } },
      { id: "m2", group_id: FAMILY, user_id: KID, role: "member", status: "approved", created_at: "2026-01-02", groups: { kind: "family", created_by: PARENT } },
    ],
    connected_accounts: [{ id: "c1", primary_user_id: PARENT, connected_user_id: KID }],
  })
}

describe("familyGameLimitFor", () => {
  it("gives a kid their family's games per day", async () => {
    expect(await familyGameLimitFor(db(5).adminClient, KID)).toEqual({ familyId: FAMILY, games: 5 })
  })
  it("is null games (no limit) when the family has none, and never reads the old minutes", async () => {
    expect(await familyGameLimitFor(db(null).adminClient, KID)).toEqual({ familyId: FAMILY, games: null })
  })
  it("treats an unexpected stored value as no limit", async () => {
    expect(await familyGameLimitFor(db(7).adminClient, KID)).toEqual({ familyId: FAMILY, games: null })
  })
  it("never limits a parent's own pet", async () => {
    expect(await familyGameLimitFor(db(3).adminClient, PARENT)).toBeNull()
  })
  it("doesn't limit someone with no parent in the family", async () => {
    const fake = db(3)
    fake.tables.connected_accounts = []
    expect(await familyGameLimitFor(fake.adminClient, KID)).toBeNull()
  })
  it("is no limit if the games_per_day column can't be read (before the migration)", async () => {
    const fake = db(5)
    fake.failOp = (op) => (op.table === "groups" ? { message: "column groups.games_per_day does not exist" } : null)
    expect(await familyGameLimitFor(fake.adminClient, KID)).toEqual({ familyId: FAMILY, games: null })
  })
})

describe("gameDayFor", () => {
  it("reads the kid's games started and bonus for the day, 0 when there's no row", async () => {
    const fake = createFakeSupabase({
      game_time_daily: [{ user_id: KID, day: "2026-12-30", seconds: 900, games_played: 4, bonus_games: 3 }],
    })
    expect(await gameDayFor(fake.adminClient, KID, "2026-12-30")).toEqual({ gamesPlayed: 4, bonusGames: 3 })
    expect(await gameDayFor(fake.adminClient, KID, "2026-12-29")).toEqual({ gamesPlayed: 0, bonusGames: 0 })
  })
})

describe("recordGamesStarted", () => {
  it("calls ganamos_record_game_started with the count and returns the saved count", async () => {
    const rpc = vi.fn(async () => ({ data: 6, error: null }))
    expect(await recordGamesStarted({ rpc }, KID, "2026-12-30", 4)).toEqual({ gamesToday: 6 })
    expect(rpc).toHaveBeenCalledWith("ganamos_record_game_started", { p_user_id: KID, p_day: "2026-12-30", p_count: 4 })
  })
  it("caps the count at 200 and never sends a negative", async () => {
    const rpc = vi.fn(async (_fn: string, args: any) => ({ data: args.p_count, error: null }))
    expect(await recordGamesStarted({ rpc }, KID, "2026-12-30", 5000)).toEqual({ gamesToday: GAMES_PER_DAY_MAX })
    expect(await recordGamesStarted({ rpc }, KID, "2026-12-30", -3)).toEqual({ gamesToday: 0 })
  })
  it("passes an error through", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: "boom" } }))
    expect(await recordGamesStarted({ rpc }, KID, "2026-12-30", 1)).toEqual({ error: { message: "boom" } })
  })
})
