import { describe, expect, it } from "vitest"
import { PET_TYPES, isPetType, petLastConnectedLabel } from "@/lib/pet-types"

describe("pet types", () => {
  it("includes the new pets", () => {
    for (const t of ["panda", "fox", "bear"]) expect(isPetType(t)).toBe(true)
    expect(PET_TYPES).toHaveLength(9)
  })
  it("rejects anything else", () => {
    expect(isPetType("dragon")).toBe(false)
    expect(isPetType(undefined)).toBe(false)
  })
})

describe("petLastConnectedLabel", () => {
  const now = new Date("2026-12-09T12:00:00Z")
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString()
  it("is empty without a check-in", () => {
    expect(petLastConnectedLabel(null, now)).toBeNull()
    expect(petLastConnectedLabel("not a date", now)).toBeNull()
  })
  it("reads naturally at each range", () => {
    expect(petLastConnectedLabel(ago(30_000), now)).toBe("Last connected just now")
    expect(petLastConnectedLabel(ago(5 * 60_000), now)).toBe("Last connected 5 min ago")
    expect(petLastConnectedLabel(ago(60 * 60_000), now)).toBe("Last connected 1 hr ago")
    expect(petLastConnectedLabel(ago(5 * 3600_000), now)).toBe("Last connected 5 hrs ago")
    expect(petLastConnectedLabel(ago(2 * 86400_000), now)).toBe("Last connected 2 days ago")
  })
  it("treats a clock a little ahead as just now", () => {
    expect(petLastConnectedLabel(ago(-10_000), now)).toBe("Last connected just now")
  })
})
