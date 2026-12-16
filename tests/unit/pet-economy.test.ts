import { describe, expect, it } from "vitest"
import { ECONOMY_CALIBRATION, PET_ECONOMY, careCoinsPerDay, monthlyKidEarningsSats, reviewEconomy } from "@/lib/pet-economy"
import { generateEconomyReviewHTML } from "@/lib/economy-review-email"

describe("pet economy", () => {
  it("sizes a kid's month from the $2 job default", () => {
    // 5 jobs a week for 30 days at $2, at $42,634: about 100k sats
    expect(monthlyKidEarningsSats(ECONOMY_CALIBRATION.btcUsd)).toBeGreaterThan(95_000)
    expect(monthlyKidEarningsSats(ECONOMY_CALIBRATION.btcUsd)).toBeLessThan(105_000)
    // Twice the price, half the sats
    expect(monthlyKidEarningsSats(ECONOMY_CALIBRATION.btcUsd * 2)).toBeCloseTo(
      monthlyKidEarningsSats(ECONOMY_CALIBRATION.btcUsd) / 2,
      -1,
    )
  })

  it("puts pet care near the target share at the calibration price", () => {
    const r = reviewEconomy(ECONOMY_CALIBRATION.btcUsd)
    expect(r.share).toBeGreaterThan(0.25)
    expect(r.share).toBeLessThan(0.5)
    expect(r.suggestedFactor).toBe(1)
    expect(r.suggestedFoodCosts).toEqual(PET_ECONOMY.foodCosts)
    expect(r.suggestedGameCost).toBe(PET_ECONOMY.gameCost)
    expect(careCoinsPerDay()).toBeGreaterThan(0)
  })

  it("suggests higher prices when bitcoin falls a lot", () => {
    const r = reviewEconomy(ECONOMY_CALIBRATION.btcUsd / 2)
    expect(r.share).toBeLessThan(0.25)
    expect(r.suggestedGameCost).toBeGreaterThan(PET_ECONOMY.gameCost)
    expect(r.suggestedFoodCosts[1]).toBeGreaterThan(PET_ECONOMY.foodCosts[1])
    // Back to about the target share, in round numbers
    expect(r.share * r.suggestedFactor).toBeCloseTo(ECONOMY_CALIBRATION.targetShare)
    for (const c of [...r.suggestedFoodCosts, r.suggestedGameCost]) expect(c % 10).toBe(0)
  })

  it("suggests lower prices when bitcoin doubles", () => {
    const r = reviewEconomy(ECONOMY_CALIBRATION.btcUsd * 2)
    expect(r.share).toBeGreaterThan(0.5)
    expect(r.suggestedGameCost).toBeLessThan(PET_ECONOMY.gameCost)
    expect(r.suggestedFoodCosts[0]).toBeGreaterThanOrEqual(10)
  })
})

describe("economy review email", () => {
  it("says no change when the share is in range", () => {
    const html = generateEconomyReviewHTML(ECONOMY_CALIBRATION.btcUsd * 1.1, new Date("2027-01-01T15:00:00Z"))
    expect(html).toContain("Pet Economy Review")
    expect(html).toContain("No change needed")
    expect(html).toContain("+10%")
  })

  it("suggests prices when bitcoin doubles", () => {
    const html = generateEconomyReviewHTML(ECONOMY_CALIBRATION.btcUsd * 2, new Date("2027-07-01T15:00:00Z"))
    expect(html).toContain("Pet care now takes too much")
    expect(html).toContain("Suggested prices")
    expect(html).toContain("+100%")
  })
})
