import { describe, expect, it } from "vitest"
import { petHomeSprite } from "@/lib/pet-shop/pet-art"
import { PET_TYPES } from "@/lib/pet-types"

describe("the pet on the sheet's home screen", () => {
  it("draws every pet type the app offers, on the screen's right", () => {
    for (const t of PET_TYPES) {
      const s = petHomeSprite(t, null)
      expect(s.w, t).toBeGreaterThan(30)
      expect(s.x, t).toBeGreaterThanOrEqual(54)
      expect(s.x + s.w, t).toBeLessThanOrEqual(128)
      expect(s.y + s.h, t).toBeLessThanOrEqual(64)
      expect(s.mask).toBe("")
    }
  })
  it("a hat sits on the head and stays on the screen", () => {
    const plain = petHomeSprite("dog", null)
    const party = petHomeSprite("dog", "party")
    expect(party.y).toBeLessThan(plain.y)
    expect(party.y).toBeGreaterThanOrEqual(0)
    expect(party.mask.length).toBeGreaterThan(0)
  })
  it("leaves off what isn't a hat, or has no art", () => {
    const plain = petHomeSprite("cat", null)
    expect(petHomeSprite("cat", "shades")).toEqual(plain)
    expect(petHomeSprite("cat", "no-such-item")).toEqual(plain)
  })
  it("an unknown type falls back to the cat", () => {
    expect(petHomeSprite("dragon", null)).toEqual(petHomeSprite("cat", null))
  })
})
