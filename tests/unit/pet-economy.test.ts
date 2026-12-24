import { describe, expect, it } from "vitest"
import { ECONOMY_CALIBRATION, PET_ECONOMY, careCoinsPerDay, monthlyKidEarningsSats, reviewEconomy } from "@/lib/pet-economy"
import { generateEconomyReviewHTML } from "@/lib/economy-review-email"

describe("pet economy", () => {
  it("sizes a kid's month from the $2 job default", () => {
    // 5 jobs a week for 30 days at $2, at $49,475: about 86.6k sats
    expect(monthlyKidEarningsSats(ECONOMY_CALIBRATION.btcUsd)).toBeGreaterThan(85_000)
    expect(monthlyKidEarningsSats(ECONOMY_CALIBRATION.btcUsd)).toBeLessThan(88_000)
    // Twice the price, half the sats
    expect(monthlyKidEarningsSats(ECONOMY_CALIBRATION.btcUsd * 2)).toBeCloseTo(
      monthlyKidEarningsSats(ECONOMY_CALIBRATION.btcUsd) / 2,
      -1,
    )
  })

  it("puts pet care near the target share at the calibration price", () => {
    const r = reviewEconomy(ECONOMY_CALIBRATION.btcUsd)
    const [low, high] = ECONOMY_CALIBRATION.shareBand
    expect(r.share).toBeGreaterThan(low)
    expect(r.share).toBeLessThan(high)
    expect(Math.abs(r.share - ECONOMY_CALIBRATION.targetShare)).toBeLessThan(0.05)
    expect(r.suggestedFactor).toBe(1)
    expect(r.suggestedFoodCosts).toEqual(PET_ECONOMY.foodCosts)
    expect(r.suggestedGameCost).toBe(PET_ECONOMY.gameCost)
    expect(careCoinsPerDay()).toBeGreaterThan(0)
  })

  it("empties each meter in 2 days, and fills either for 1,500 coins", () => {
    expect(PET_ECONOMY.hungerDecayPer24h * 2).toBe(100)
    expect(PET_ECONOMY.happinessDecayPer24h * 2).toBe(100)
    PET_ECONOMY.foodCosts.forEach((c, i) => expect((c / PET_ECONOMY.foodFullness[i]) * 100).toBe(1500))
    expect((PET_ECONOMY.gameCost / PET_ECONOMY.gameHappiness) * 100).toBe(1500)
  })

  it("keeps the pet fed and happy on about 3 jobs a week", () => {
    const weeklyCare = careCoinsPerDay() * 7
    const jobSats = (ECONOMY_CALIBRATION.jobUsd / ECONOMY_CALIBRATION.btcUsd) * 100_000_000
    expect(weeklyCare / jobSats).toBeGreaterThan(2)
    expect(weeklyCare / jobSats).toBeLessThanOrEqual(3)
  })

  it("suggests higher prices when bitcoin falls a lot", () => {
    const r = reviewEconomy(ECONOMY_CALIBRATION.btcUsd / 2)
    expect(r.share).toBeLessThan(ECONOMY_CALIBRATION.shareBand[0])
    expect(r.suggestedGameCost).toBeGreaterThan(PET_ECONOMY.gameCost)
    expect(r.suggestedFoodCosts[1]).toBeGreaterThan(PET_ECONOMY.foodCosts[1])
    // Back to about the target share, in round numbers
    expect(r.share * r.suggestedFactor).toBeCloseTo(ECONOMY_CALIBRATION.targetShare)
    for (const c of [...r.suggestedFoodCosts, r.suggestedGameCost]) expect(c % 5).toBe(0)
  })

  it("suggests lower prices when bitcoin doubles", () => {
    const r = reviewEconomy(ECONOMY_CALIBRATION.btcUsd * 2)
    expect(r.share).toBeGreaterThan(ECONOMY_CALIBRATION.shareBand[1])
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
