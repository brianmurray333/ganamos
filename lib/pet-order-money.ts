/**
 * Pet order money for the admin Orders page: revenue totals and whether a
 * card order can be refunded. Pure functions, safe in a client component
 * (no server imports). The server re-checks everything it relies on: the
 * refund action (lib/pet-card-refund.ts) runs these on the row it loads
 * itself, never on data from the browser.
 *
 * A card order's charge is amount_paid_usd_cents + tax_usd_cents (what
 * Stripe charged; the same rule as isFullyRefunded in lib/pet-card-checkout.ts),
 * and refunded_usd_cents is the total Stripe has refunded on it, recorded by
 * the charge.refunded webhook.
 */

export interface PetOrderMoneyRow {
  payment_status?: string | null
  order_status?: string | null
  payment_method?: string | null
  total_price_sats?: number | null
  amount_paid_usd_cents?: number | null
  tax_usd_cents?: number | null
  refunded_usd_cents?: number | null
  stripe_payment_intent_id?: string | null
  dispute_status?: string | null
}

function cents(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

export function isCardOrder(order: PetOrderMoneyRow): boolean {
  return order.payment_method === "card"
}

/** What Stripe charged for a paid card order (incl. tax), or null if no payment is recorded */
export function cardChargedUsdCents(order: PetOrderMoneyRow): number | null {
  if (order.amount_paid_usd_cents == null) return null
  return cents(order.amount_paid_usd_cents) + cents(order.tax_usd_cents)
}

/** Refunded so far, in cents (0 when none) */
export function refundedUsdCents(order: PetOrderMoneyRow): number {
  return cents(order.refunded_usd_cents)
}

/** The charge less what was refunded, never below 0 (0 when no payment is recorded) */
export function cardNetUsdCents(order: PetOrderMoneyRow): number {
  const charged = cardChargedUsdCents(order)
  if (charged === null) return 0
  return Math.max(0, charged - refundedUsdCents(order))
}

/** A card order whose refunds cover the whole charge */
export function isCardFullyRefunded(order: PetOrderMoneyRow): boolean {
  if (!isCardOrder(order)) return false
  const refunded = refundedUsdCents(order)
  if (refunded <= 0) return false
  const charged = cardChargedUsdCents(order)
  return charged !== null && refunded >= charged
}

/**
 * Counts toward "Paid Orders" and revenue: paid, not cancelled, and (card)
 * not fully refunded. Lightning orders have no refund record, so only
 * cancellation removes them.
 */
export function countsAsPaidOrder(order: PetOrderMoneyRow): boolean {
  if (order.payment_status !== "paid") return false
  if (order.order_status === "cancelled") return false
  if (isCardFullyRefunded(order)) return false
  return true
}

export interface PetOrderRevenue {
  /** Orders counted as paid (see countsAsPaidOrder) */
  paidOrders: number
  /** Lightning revenue in sats */
  sats: number
  /** Card revenue in US cents, after partial refunds */
  cardUsdCents: number
}

export function summarizePetOrderRevenue(orders: PetOrderMoneyRow[]): PetOrderRevenue {
  let paidOrders = 0
  let sats = 0
  let cardUsdCents = 0
  for (const o of orders) {
    if (!countsAsPaidOrder(o)) continue
    paidOrders++
    if (isCardOrder(o)) cardUsdCents += cardNetUsdCents(o)
    else sats += cents(o.total_price_sats)
  }
  return { paidOrders, sats, cardUsdCents }
}

/* ------------------------------ admin refunds ------------------------------ */

export const PAYMENT_INTENT_ID_RE = /^pi_[A-Za-z0-9_]+$/

export type CardRefundIneligible =
  | "not_card"
  | "not_paid"
  | "no_payment_intent"
  | "no_amount"
  | "fully_refunded"
  | "disputed"

export type CardRefundEligibility =
  | { eligible: true; amountCents: number; refundedSoFarCents: number }
  | { eligible: false; reason: CardRefundIneligible }

/**
 * Whether the admin can refund this card order from the Orders page, and the
 * amount: always the whole unrefunded remainder of the charge (full refunds
 * only). A disputed payment is refunded through the dispute in Stripe, not here.
 */
export function cardRefundEligibility(order: PetOrderMoneyRow): CardRefundEligibility {
  if (!isCardOrder(order)) return { eligible: false, reason: "not_card" }
  if (order.payment_status !== "paid") return { eligible: false, reason: "not_paid" }
  if (typeof order.stripe_payment_intent_id !== "string" || !PAYMENT_INTENT_ID_RE.test(order.stripe_payment_intent_id)) {
    return { eligible: false, reason: "no_payment_intent" }
  }
  const charged = cardChargedUsdCents(order)
  if (charged === null || charged <= 0) return { eligible: false, reason: "no_amount" }
  if (order.dispute_status) return { eligible: false, reason: "disputed" }
  const refundedSoFarCents = refundedUsdCents(order)
  const amountCents = charged - refundedSoFarCents
  if (amountCents <= 0) return { eligible: false, reason: "fully_refunded" }
  return { eligible: true, amountCents, refundedSoFarCents }
}
