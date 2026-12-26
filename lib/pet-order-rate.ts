/**
 * The BTC/USD rate a Satoshi Pet order is priced at (server-only): the
 * checked rate from lib/pet-pricing.ts (checkOrderBtcUsdRate: fresh, sane,
 * and no jump from the readings before it), and an email to the admin when a
 * jump refuses it.
 *
 * The alert is sent at most once per PRICE_JUMP_ALERT_INTERVAL_MS by each
 * server instance (an in-memory guard, like lib/rate-limiter.ts: no table
 * needed), and never holds up the caller: it is sent in the background and a
 * failure is only logged.
 */
import { sendEmail } from "@/lib/email"
import { renderEmail, escapeHtml } from "@/lib/email-layout"
import { adminEmailAddress } from "@/lib/referral-admin"
import { ORDER_RATE_MAX_JUMP, checkOrderBtcUsdRate, type OrderRateCheck } from "@/lib/pet-pricing"

export const PRICE_JUMP_ALERT_INTERVAL_MS = 60 * 60 * 1000

let lastAlertAt: number | null = null

/** For tests: forget the last alert */
export function resetPriceJumpAlertGuard(): void {
  lastAlertAt = null
}

const usd = (n: number | undefined) =>
  n === undefined || !Number.isFinite(n) ? "unknown" : `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function renderPriceJumpAlertEmail(check: OrderRateCheck & { ok: false }, at: Date): { subject: string; html: string } {
  const change =
    check.newest !== undefined && check.reference !== undefined && check.reference > 0
      ? `${(((check.newest - check.reference) / check.reference) * 100).toFixed(1)}%`
      : "unknown"
  const html = renderEmail({
    theme: "amber",
    title: "Bitcoin Price Alert",
    preheader: `Pet orders are paused: the bitcoin price moved ${change}`,
    paragraphs: [
      `The newest bitcoin price reading is more than ${Math.round(ORDER_RATE_MAX_JUMP * 100)}% away from the readings before it, so Satoshi Pet orders are being refused with the "can't get a current bitcoin price" message. Nobody is charged at this price.`,
      "If the move is real, orders resume on their own as new readings arrive (within about 6 hours). If the reading is wrong, check the price feed (the update-bitcoin-price cron and the bitcoin_prices table).",
    ],
    details: [
      ["Newest reading", escapeHtml(usd(check.newest))],
      [check.earlierCount !== undefined && check.earlierCount >= 2 ? "Median of earlier readings" : "Previous reading", escapeHtml(usd(check.reference))],
      ["Change", escapeHtml(change)],
      ["Earlier readings in the last 6 hours", String(check.earlierCount ?? 0)],
      ["Checked at", escapeHtml(at.toISOString())],
    ],
    afterParagraphs: ["You'll get at most one of these an hour."],
  })
  return { subject: `Bitcoin price alert: pet orders paused (${change} jump)`, html }
}

/**
 * Email the admin about a jump, unless one was sent in the last hour. The
 * guard is claimed before sending and released if the send fails, so a later
 * refusal can try again. Never throws.
 */
export async function maybeSendPriceJumpAlert(
  check: OrderRateCheck & { ok: false },
  now: number = Date.now()
): Promise<"sent" | "rate_limited" | "failed"> {
  if (lastAlertAt !== null && now - lastAlertAt < PRICE_JUMP_ALERT_INTERVAL_MS) return "rate_limited"
  const claimed = now
  lastAlertAt = claimed
  try {
    const to = adminEmailAddress()
    if (!to) {
      console.error("[pet-pricing] ALERT: bitcoin price jump refused an order but ADMIN_EMAIL is not set")
      return "failed"
    }
    const { subject, html } = renderPriceJumpAlertEmail(check, new Date(now))
    const result = await sendEmail(to, subject, html).catch((e: unknown) => ({ success: false, error: String(e) }))
    if (!result?.success) throw new Error(String((result as { error?: unknown })?.error ?? "send failed"))
    return "sent"
  } catch (e) {
    if (lastAlertAt === claimed) lastAlertAt = null
    console.error("[pet-pricing] Failed to send the bitcoin price jump alert:", e)
    return "failed"
  }
}

/**
 * The BTC/USD rate to price a pet order at, or null (the order is refused
 * with PRICE_UNAVAILABLE_ERROR, or a card order's reward waits). When a jump
 * refuses it, logs an ALERT and emails the admin in the background.
 */
export async function orderBtcUsdRate(db: any, now: number = Date.now()): Promise<number | null> {
  const check = await checkOrderBtcUsdRate(db, now)
  if (check.ok) return check.rate
  if (check.reason === "jump") {
    console.error(
      `[pet-pricing] ALERT: bitcoin price reading ${check.newest} is more than ${ORDER_RATE_MAX_JUMP * 100}% from ${check.reference} (${check.earlierCount ?? 0} earlier readings): order rate refused`
    )
    void maybeSendPriceJumpAlert(check, now).catch(() => {})
  }
  return null
}
