/**
 * Admin refund of a Satoshi Pet card order (server-only: not a "use server"
 * module, so nothing here is callable from a browser; the admin action in
 * app/actions/admin-actions.ts checks the admin first, then calls this).
 *
 * Full refunds only. The order is loaded here by id with the service-role
 * client, and everything else comes from that row: the PaymentIntent and the
 * amount (the unrefunded remainder of what Stripe charged). Nothing about the
 * order or the amount is taken from the browser.
 *
 * Nothing is written to the order here. Stripe sends charge.refunded, and its
 * webhook handler (applyChargeRefunded in lib/pet-card-checkout.ts) records
 * refunded_usd_cents / refunded_at, cancels an unshipped order and sends the
 * refund email, so the order has one source of truth for refunds.
 *
 * Double refunds are prevented three ways: the Stripe idempotency key is the
 * order id plus the amount refunded so far (a double click, a retry or two
 * tabs send the same key and get the same refund back); a per-order limit on
 * attempts; and Stripe itself never refunds more than is left on a charge.
 */
import type Stripe from "stripe"
import { checkRateLimit } from "@/lib/rate-limiter"
import { cardRefundEligibility, type CardRefundIneligible } from "@/lib/pet-order-money"

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Columns the refund needs (no card details are stored on orders) */
const REFUND_COLUMNS = [
  "id", "order_number", "payment_method", "payment_status", "order_status",
  "amount_paid_usd_cents", "tax_usd_cents", "refunded_usd_cents",
  "stripe_payment_intent_id", "dispute_status",
].join(", ")

/** Attempts per order per window (a refund is one click; this only stops hammering) */
export const REFUND_RATE_LIMIT = { maxRequests: 3, windowMs: 60_000 }

export const STRIPE_REFUND_PERMISSION_MESSAGE = "Stripe key needs Charges and Refunds: Write"

export type AdminRefundResult =
  | { success: true; refundId: string; amountCents: number; status: string | null; orderNumber: string }
  | { success: false; error: string }

const INELIGIBLE_MESSAGES: Record<CardRefundIneligible, string> = {
  not_card: "Only card orders can be refunded here.",
  not_paid: "This order isn't paid, so there's nothing to refund.",
  no_payment_intent: "This order has no Stripe payment recorded. Refund it in Stripe.",
  no_amount: "This order has no recorded card payment amount. Refund it in Stripe.",
  fully_refunded: "This order is already fully refunded.",
  disputed: "This payment is disputed. Handle it through the dispute in Stripe.",
}

/**
 * The Stripe idempotency key for a refund: the order and how much was
 * refunded before it. The same request (double click, retry) reuses the key;
 * once the webhook records the refund, the key changes, but by then nothing
 * is left to refund.
 */
export function refundIdempotencyKey(orderId: string, refundedSoFarCents: number): string {
  return `pet-order-refund:${orderId}:${refundedSoFarCents}`
}

/** A Stripe error, as a message for the admin (never Stripe's raw text: it can echo part of the key) */
export function stripeRefundErrorMessage(err: unknown): string {
  const e = (err ?? {}) as { type?: string; code?: string; statusCode?: number; message?: string }
  if (e.type === "StripePermissionError" || e.statusCode === 403 || /required permissions/i.test(e.message ?? "")) {
    return STRIPE_REFUND_PERMISSION_MESSAGE
  }
  if (e.type === "StripeAuthenticationError" || e.statusCode === 401) {
    return "Stripe rejected the API key. Check STRIPE_SECRET_KEY."
  }
  if (e.code === "charge_already_refunded") {
    return "Stripe says this payment is already fully refunded. The order updates when Stripe's refund notice arrives."
  }
  if (e.code === "charge_disputed") {
    return "This payment is disputed. Handle it through the dispute in Stripe."
  }
  if (e.type === "StripeIdempotencyError") {
    return "A refund for this order is already in progress. Refresh in a moment."
  }
  if (e.type === "StripeRateLimitError" || e.type === "StripeConnectionError" || e.type === "StripeAPIError") {
    return "Couldn't reach Stripe. Try again in a moment."
  }
  return "Stripe couldn't refund this payment. Check it in Stripe."
}

/**
 * Refund the rest of a paid card order in Stripe. The caller must have
 * verified the admin on the server; `supabase` is the service-role client.
 */
export async function refundPetCardOrder(
  supabase: any,
  stripe: Pick<Stripe, "refunds"> | null,
  orderId: unknown,
  adminUserId: string
): Promise<AdminRefundResult> {
  if (typeof orderId !== "string" || !UUID_RE.test(orderId)) {
    return { success: false, error: "Order not found" }
  }
  if (!stripe) return { success: false, error: "Stripe isn't configured (STRIPE_SECRET_KEY is not set)." }

  if (!checkRateLimit(`admin-pet-refund:${orderId}`, REFUND_RATE_LIMIT).allowed) {
    return { success: false, error: "Too many refund attempts for this order. Wait a minute and refresh." }
  }

  const { data: order, error } = await supabase
    .from("pet_orders")
    .select(REFUND_COLUMNS)
    .eq("id", orderId)
    .maybeSingle()
  if (error) return { success: false, error: "Failed to load the order" }
  if (!order) return { success: false, error: "Order not found" }

  const eligibility = cardRefundEligibility(order)
  if (!eligibility.eligible) return { success: false, error: INELIGIBLE_MESSAGES[eligibility.reason] }
  const { amountCents, refundedSoFarCents } = eligibility

  let refund: Stripe.Refund
  try {
    refund = await stripe.refunds.create(
      {
        payment_intent: order.stripe_payment_intent_id,
        amount: amountCents,
        reason: "requested_by_customer",
        metadata: { order_id: order.id, order_number: order.order_number, initiated_by: "admin" },
      },
      { idempotencyKey: refundIdempotencyKey(order.id, refundedSoFarCents) }
    )
  } catch (e) {
    const err = e as { type?: string; code?: string; statusCode?: number; requestId?: string }
    console.error(
      `[admin] Refund of ${order.order_number} by admin ${adminUserId} failed in Stripe:`,
      err?.type ?? "error", err?.code ?? "", err?.statusCode ?? "", err?.requestId ?? ""
    )
    return { success: false, error: stripeRefundErrorMessage(e) }
  }

  if (refund.status === "failed" || refund.status === "canceled") {
    console.error(`[admin] Refund ${refund.id} of ${order.order_number} by admin ${adminUserId}: status ${refund.status}`)
    return { success: false, error: `Stripe marked the refund ${refund.status}. Check it in Stripe.` }
  }

  console.log(
    `[admin] Refund ${refund.id} (${refund.status ?? "unknown"}) of ${amountCents} cents on ${order.order_number} requested by admin ${adminUserId}`
  )
  return { success: true, refundId: refund.id, amountCents, status: refund.status ?? null, orderNumber: order.order_number }
}
