/**
 * Stripe configuration (server-only: never import from a client component).
 *
 * Card checkout is off unless all of these are set:
 *   CARD_CHECKOUT_ENABLED=true   the kill switch (anything else: off)
 *   STRIPE_SECRET_KEY            a restricted key (rk_test_… / rk_live_…)
 *   STRIPE_WEBHOOK_SECRET        the endpoint's signing secret (whsec_…)
 * With none of them set the site works exactly as before: no card option,
 * new card checkouts are refused, and the webhook refuses every request.
 *
 * Turning the switch off stops new card checkouts only. The webhook and the
 * reconcile cron keep working while the keys are set, so payments, refunds
 * and disputes on existing card orders are still recorded.
 *
 * STRIPE_TAX_ENABLED=true turns on Stripe Tax (automatic_tax) for new
 * sessions; default off.
 */
import Stripe from "stripe"

function envSet(name: string): boolean {
  const v = process.env[name]
  return typeof v === "string" && v.trim().length > 0
}

/** The Stripe API key and the webhook secret are both set */
export function stripeConfigured(): boolean {
  return envSet("STRIPE_SECRET_KEY") && envSet("STRIPE_WEBHOOK_SECRET")
}

/** New card checkouts are allowed: the kill switch is on and Stripe is configured */
export function cardCheckoutEnabled(): boolean {
  return process.env.CARD_CHECKOUT_ENABLED === "true" && stripeConfigured()
}

/** Stripe Tax on new sessions (default off) */
export function stripeTaxEnabled(): boolean {
  return process.env.STRIPE_TAX_ENABLED === "true"
}

let client: Stripe | null = null
let clientKey: string | null = null

/** The Stripe client, or null when STRIPE_SECRET_KEY isn't set */
export function getStripe(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY?.trim()
  if (!key) return null
  if (!client || clientKey !== key) {
    client = new Stripe(key, { maxNetworkRetries: 2, timeout: 20_000, appInfo: { name: "satoshipet-store" } })
    clientKey = key
  }
  return client
}

/** The webhook signing secret, or null when it isn't set */
export function stripeWebhookSecret(): string | null {
  const v = process.env.STRIPE_WEBHOOK_SECRET?.trim()
  return v ? v : null
}

/** The Stripe Dashboard page for a payment (for admin emails); null without an id */
export function stripePaymentDashboardUrl(paymentIntentId: unknown): string | null {
  if (typeof paymentIntentId !== "string" || !/^pi_[A-Za-z0-9_]+$/.test(paymentIntentId)) return null
  const test = /^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY?.trim() ?? "")
  return `https://dashboard.stripe.com/${test ? "test/" : ""}payments/${paymentIntentId}`
}
