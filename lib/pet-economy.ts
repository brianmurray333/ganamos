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
  /** Snack, meal, feast: coins for +10, +25, +100 fullness */
  foodCosts: [200, 500, 1800] as [number, number, number],
  foodFullness: [10, 25, 100] as [number, number, number],
  /** Every solo game. Multiplayer is free, to encourage playing together
   *  (a bet room stakes real sats, settled by the server). */
  gameCost: 150,
  /** Happiness per game played (a best score adds 20 more) */
  gameHappiness: 10,
  /** Happiness a paid job gives the pet */
  jobHappiness: 10,
  /** Points per day (none during quiet hours, a little faster while awake) */
  hungerDecayPer24h: 40,
  happinessDecayPer24h: 25,
} as const

/** What the numbers above were sized for */
export const ECONOMY_CALIBRATION = {
  btcUsd: 42634,
  date: "2026-12-16",
  /** A kid's monthly earnings target: 5 jobs a week at the $2 default */
  jobUsd: 2,
  jobsPerWeek: 5,
  /** Pet care should take about a third of what a kid earns */
  targetShare: 0.35,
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
  // Within 25-50%: fine as it is. Outside: back to the target share.
  const off = share < 0.25 || share > 0.5
  const factor = off ? ECONOMY_CALIBRATION.targetShare / share : 1
  return {
    btcUsd,
    monthlyEarnings,
    monthlyCare,
    share,
    suggestedFactor: factor,
    suggestedFoodCosts: e.foodCosts.map((c) => roundTo(c * factor, 10)) as [number, number, number],
    suggestedGameCost: roundTo(e.gameCost * factor, 10),
  }
}
