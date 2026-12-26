import { describe, it, expect } from "vitest"
import { US_STATES, stateTypeAhead } from "@/lib/us-states"

describe("stateTypeAhead (checkout State select)", () => {
  it("lands on the first state for a letter", () => {
    expect(stateTypeAhead("c", "")).toBe("CA")
    expect(stateTypeAhead("C", "")).toBe("CA")
  })

  it("builds up a name search", () => {
    expect(stateTypeAhead("ca", "")).toBe("CA")
    expect(stateTypeAhead("cal", "")).toBe("CA")
    expect(stateTypeAhead("mas", "")).toBe("MA")
    expect(stateTypeAhead("new y", "")).toBe("NY")
  })

  it("falls back to the two-letter code", () => {
    expect(stateTypeAhead("ny", "")).toBe("NY")
    expect(stateTypeAhead("tx", "")).toBe("TX")
  })

  it("steps through the states for the same letter, as a native select does", () => {
    expect(stateTypeAhead("c", "CA")).toBe("CO")
    expect(stateTypeAhead("cc", "CO")).toBe("CT")
    expect(stateTypeAhead("c", "CT")).toBe("CA")
  })

  it("returns null when nothing matches", () => {
    expect(stateTypeAhead("q", "")).toBeNull()
    expect(stateTypeAhead("", "")).toBeNull()
  })

  it("lists 50 states and DC", () => {
    expect(US_STATES).toHaveLength(51)
  })
})
