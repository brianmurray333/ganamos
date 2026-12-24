import { sendEmail } from "./email"
import { renderEmail, escapeHtml, EMAIL_BASE_URL } from "./email-layout"
import { getBitcoinPriceUSD } from "./transaction-emails"
import { ECONOMY_CALIBRATION, PET_ECONOMY, careCoinsPerDay, reviewEconomy } from "./pet-economy"

const n = (v: number) => Math.round(v).toLocaleString("en-US")
const usd = (v: number) => `$${n(v)}`
const pct = (v: number) => `${Math.round(v * 100)}%`
const band = () => `${pct(ECONOMY_CALIBRATION.shareBand[0])} to ${pct(ECONOMY_CALIBRATION.shareBand[1])}`
const list = (v: readonly number[]) => v.map(n).join(" / ")

/** The twice-yearly email: how bitcoin's price has moved pet care's share of a kid's earnings */
export function generateEconomyReviewHTML(btcUsd: number, date: Date = new Date()): string {
  const c = ECONOMY_CALIBRATION
  const r = reviewEconomy(btcUsd)
  const atCalibration = reviewEconomy(c.btcUsd)
  const move = btcUsd / c.btcUsd - 1
  const since = new Date(`${c.date}T12:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  })
  const dateLabel = date.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "America/New_York",
  })

  const details: Array<[string, string]> = [
    ["Bitcoin now", `<strong>${usd(btcUsd)}</strong>`],
    [`When prices were set (${since})`, usd(c.btcUsd)],
    ["Change", `<strong>${move >= 0 ? "+" : "−"}${pct(Math.abs(move))}</strong>`],
    [
      `A kid's month (${c.jobsPerWeek} jobs a week at $${c.jobUsd})`,
      `${n(r.monthlyEarnings)} sats (was ${n(atCalibration.monthlyEarnings)})`,
    ],
    ["A month of pet care", `${n(r.monthlyCare)} coins (${n(careCoinsPerDay())} a day)`],
    ["Share of earnings", `<strong>${pct(r.share)}</strong> (aim ${pct(c.targetShare)}; fine from ${band()})`],
    ["Food: snack / meal / feast", `${list(PET_ECONOMY.foodCosts)} coins`],
    ["Solo game (multiplayer is free)", `${n(PET_ECONOMY.gameCost)} coins`],
  ]

  const changed = r.suggestedFactor !== 1
  const callout = changed
    ? {
        tone: "warning" as const,
        title: r.share > c.shareBand[1] ? "Pet care now takes too much" : "Pet care is now too cheap",
        html:
          `Suggested prices, back to about ${pct(c.targetShare)} of earnings:<br>` +
          `Food: <strong>${list(r.suggestedFoodCosts)}</strong> coins (now ${list(PET_ECONOMY.foodCosts)})<br>` +
          `Solo game: <strong>${n(r.suggestedGameCost)}</strong> coins (now ${n(PET_ECONOMY.gameCost)})<br><br>` +
          `To apply, change PET_ECONOMY in lib/pet-economy.ts and set ECONOMY_CALIBRATION to today's price. ` +
          `Pets pick up new prices at their next sync, with no firmware update. ` +
          `Or change the $${c.jobUsd} default job reward instead, which keeps prices the same for kids.`,
      }
    : {
        tone: "success" as const,
        title: "No change needed",
        html: `Pet care takes ${pct(r.share)} of what a kid earns, inside the ${band()} range. Prices stay as they are, so kids keep the numbers they know.`,
      }

  return renderEmail({
    theme: "amber",
    title: "Pet Economy Review",
    preheader: changed
      ? `Bitcoin ${move >= 0 ? "up" : "down"} ${pct(Math.abs(move))}: pet care is ${pct(r.share)} of earnings`
      : `No change needed: pet care is ${pct(r.share)} of earnings`,
    paragraphs: [
      escapeHtml(dateLabel),
      `Twice a year: what bitcoin's price has done to the SatoshiPet coin economy. Coins are sats, so as bitcoin rises a $${c.jobUsd} job pays fewer coins while food and games cost the same.`,
    ],
    details,
    callout,
    button: { label: "Open Admin", href: `${EMAIL_BASE_URL}/admin` },
  })
}

export async function sendEconomyReviewEmail(toEmail: string) {
  const btcUsd = await getBitcoinPriceUSD()
  if (!btcUsd || !Number.isFinite(btcUsd) || btcUsd <= 0) {
    return { success: false as const, error: "No bitcoin price" }
  }
  const result = await sendEmail(toEmail, "Ganamos Pet Economy Review", generateEconomyReviewHTML(btcUsd))
  return result.success
    ? { success: true as const, messageId: result.messageId, btcUsd }
    : { success: false as const, error: "error" in result ? result.error : "Email failed" }
}
