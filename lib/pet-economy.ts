/**
 * The SatoshiPet coin economy: what things cost and how fast the pet's
 * meters fall. Pets get these with each config sync (/api/device/config), so
 * they can be changed here without a firmware update.
 *
 * Coins are earned 1:1 with sats from job rewards and family transfers (not
 * deposits). Prices are fixed in coins so a kid always knows what a snack
 * costs; twice a year /api/admin/economy-review emails the owner how bitcoin's
 * price has moved the share of a kid's earnings that pet care takes, with
 * suggested changes.
 */
export const PET_ECONOMY = {
  /** Snack, meal, feast: coins for +10, +25, +100 fullness. 15 coins a
   *  point for all three, so filling an empty pet costs 1,500 either way. */
  foodCosts: [150, 375, 1500] as [number, number, number],
  foodFullness: [10, 25, 100] as [number, number, number],
  /** Every solo game. Multiplayer is free, to encourage playing together
   *  (a bet room stakes real sats, settled by the server). */
  gameCost: 150,
  /** Happiness per game played (a best score adds 20 more) */
  gameHappiness: 10,
  /** Happiness a paid job gives the pet */
  jobHappiness: 10,
  /** Points per day (none during quiet hours, a little faster while awake):
   *  both meters go from full to empty in 2 days */
  hungerDecayPer24h: 50,
  happinessDecayPer24h: 50,
} as const

/** What the numbers above were sized for */
export const ECONOMY_CALIBRATION = {
  btcUsd: 49475,
  date: "2026-12-24",
  /** The suggested pace: 5 jobs a week at the $2 default (~4,000 sats each) */
  jobUsd: 2,
  jobsPerWeek: 5,
  /**
   * About 3 jobs a week should keep the pet fed and happy, so pet care is
   * roughly half of what a 5-jobs-a-week kid earns (3 of 5 jobs would be 60%).
   * At the calibration price careCoinsPerDay() is ~1,390 coins (750 food, 640
   * games), ~41,800 a month, against ~86,600 sats earned: 48%.
   */
  targetShare: 0.5,
  /**
   * The review leaves prices alone while the share stays in this band.
   * Above 60%, 3 jobs a week no longer cover the pet (bitcoin up ~25%);
   * below 35%, under 2 a week do and coins pile up (bitcoin down ~27%).
   */
  shareBand: [0.35, 0.6] as [number, number],
} as const

const WEEKS_PER_MONTH = 30 / 7

/** Coins a day to keep the pet full and happy with meals and solo games
 *  (multiplayer games are free, so a kid who plays with friends spends less) */
export function careCoinsPerDay(e = PET_ECONOMY): number {
  const coinsPerFullness = e.foodCosts[1] / e.foodFullness[1]
  const food = e.hungerDecayPer24h * coinsPerFullness
  const jobsPerDay = ECONOMY_CALIBRATION.jobsPerWeek / 7
  const happinessFromGames = Math.max(0, e.happinessDecayPer24h - jobsPerDay * e.jobHappiness)
  const games = (happinessFromGames / e.gameHappiness) * e.gameCost
  return Math.round(food + games)
}

/** Sats a kid earns a month at the $2-a-job default and this bitcoin price */
export function monthlyKidEarningsSats(btcUsd: number): number {
  const c = ECONOMY_CALIBRATION
  return Math.round(((c.jobUsd * c.jobsPerWeek * WEEKS_PER_MONTH) / btcUsd) * 100_000_000)
}

export type EconomyReview = {
  btcUsd: number
  monthlyEarnings: number
  monthlyCare: number
  share: number
  /** Multiply every price by this to get back to the target share (1 = leave) */
  suggestedFactor: number
  suggestedFoodCosts: [number, number, number]
  suggestedGameCost: number
}

const roundTo = (value: number, step: number) => Math.max(step, Math.round(value / step) * step)

export function reviewEconomy(btcUsd: number, e = PET_ECONOMY): EconomyReview {
  const monthlyEarnings = monthlyKidEarningsSats(btcUsd)
  const monthlyCare = careCoinsPerDay(e) * 30
  const share = monthlyCare / monthlyEarnings
  // Inside the band: fine as it is. Outside: back to the target share.
  const [low, high] = ECONOMY_CALIBRATION.shareBand
  const off = share < low || share > high
  const factor = off ? ECONOMY_CALIBRATION.targetShare / share : 1
  return {
    btcUsd,
    monthlyEarnings,
    monthlyCare,
    share,
    suggestedFactor: factor,
    suggestedFoodCosts: e.foodCosts.map((c) => roundTo(c * factor, 5)) as [number, number, number],
    suggestedGameCost: roundTo(e.gameCost * factor, 5),
  }
}
