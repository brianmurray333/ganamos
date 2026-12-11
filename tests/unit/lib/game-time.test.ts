import { describe, expect, it } from "vitest"
import { isUsableGameDay } from "@/lib/game-time"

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
