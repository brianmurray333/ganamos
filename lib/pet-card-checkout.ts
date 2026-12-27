/**
 * Satoshi Pet card payments through Stripe Checkout (server-only: not a
 * "use server" module, so nothing here is callable from a browser).
 *
 * The server decides every amount. A card order is created with its price in
 * US cents (lib/pet-pricing.ts pricePetCardOrder) and its Checkout Session;
 * the browser only gets the session's URL. A payment is recorded only from
 * Stripe's own data: a signed webhook event (app/api/stripe/webhook) or a
 * session the server retrieves from Stripe itself (the reconcile cron and the
 * order page's check). Every check below must pass, or nothing is recorded:
 * the session is the one stored on the order, it is complete and paid, in
 * USD, and what was paid for the order (tax excluded) covers its total.
 *
 * Idempotent at two levels: the webhook's event log (stripe_events) and
 * conditional UPDATEs for every state change, so retries, duplicate events,
 * the cron and the order page can only record each change once.
 */
import type Stripe from "stripe"
import { Resend } from "resend"
import { sendEmail } from "@/lib/email"
import { escapeHtml, renderEmail } from "@/lib/email-layout"
import { SUPPORT_EMAIL, formatUsdCents } from "@/lib/pet-order-constants"
import {
  PET_ORDER_COLUMNS,
  PET_SITE_URL,
  markPetOrderPaid,
  orderPageUrl,
  orderPaymentMethod,
  orderTotalUsdCents,
  type PetOrderRow,
} from "@/lib/pet-orders"
import { ADMIN_ORDERS_URL, adminEmailAddress, notifyPetOrderRefund } from "@/lib/referral-admin"
import { stripePaymentDashboardUrl } from "@/lib/stripe"

export const STORE_URL = "https://satoshipet.com"

/** How long a Checkout Session stays open (Stripe allows 30 minutes to 24 hours) */
export const CHECKOUT_SESSION_LIFETIME_SECONDS = 35 * 60

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/* ------------------------------ session params ------------------------------ */

export interface CardCheckoutInput {
  orderId: string
  orderNumber: string
  accessToken: string
  email: string
  fullName: string
  address: { line1: string; line2: string | null; city: string; state: string; postalCode: string }
  devicePriceUsdCents: number
  shippingUsdCents: number
  referred: boolean
  /** Stripe Tax on: the session gets automatic_tax and a customer with our address */
  taxEnabled: boolean
  /** With tax on: the Stripe customer created for this order */
  customerId?: string | null
  now?: Date
}

/**
 * The Checkout Session for a card order. Card only (Apple Pay, Google Pay
 * and Link ride on card). Stripe treats allowed_payment_method_types as a
 * filter on what it would offer, and still shows Link with it, including
 * Link's bank option ("Instant bank payments"). A bank payment completes the
 * session unpaid and clears days later: the order waits as 'processing' and
 * is never shippable until Stripe says it is paid (handleStripeEvent). Our
 * own form collected and checked the shipping address, so Stripe doesn't
 * collect another. Metadata carries the order id and number only (no buyer
 * details).
 */
/**
 * Product picture on Stripe's checkout page (a public, absolute URL). Stripe
 * shows it as a small fixed-size thumbnail, so it is a close crop of the
 * glowing bitcoin logo and the pet's screen rather than the whole device.
 */
export const PET_CHECKOUT_IMAGE_URL = "https://www.ganamos.earth/satoshi-pet/checkout-pet.jpg"
/** The paw icon shown next to the name at the top of Stripe's page (a public, absolute URL) */
export const PET_CHECKOUT_ICON_URL = "https://www.ganamos.earth/satoshi-pet/icon-512.png"

/**
 * Satoshi Pet's look on Stripe's hosted page, set per session so the shared
 * Stripe account's other branding is untouched: name, paw icon, the site's
 * cream background, bitcoin-orange button, pill shapes and Nunito.
 */
export const PET_CHECKOUT_BRANDING: Stripe.Checkout.SessionCreateParams.BrandingSettings = {
  display_name: "Satoshi Pet",
  icon: { type: "url", url: PET_CHECKOUT_ICON_URL },
  background_color: "#FFF7E8",
  button_color: "#F7931A",
  border_style: "pill",
  font_family: "nunito",
}

export function buildCheckoutSessionParams(input: CardCheckoutInput): Stripe.Checkout.SessionCreateParams {
  const now = input.now ?? new Date()
  const metadata = { order_id: input.orderId, order_number: input.orderNumber }
  const tax = input.taxEnabled
  const shippingAddress = {
    line1: input.address.line1,
    ...(input.address.line2 ? { line2: input.address.line2 } : {}),
    city: input.address.city,
    state: input.address.state,
    postal_code: input.address.postalCode,
    country: "US",
  }
  return {
    mode: "payment",
    branding_settings: PET_CHECKOUT_BRANDING,
    custom_text: { submit: { message: "We\u2019ll email you when your Satoshi Pet ships." } },
    allowed_payment_method_types: ["card"],
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: input.devicePriceUsdCents,
          product_data: {
            name: input.referred ? "Satoshi Pet (friend price)" : "Satoshi Pet",
            images: [PET_CHECKOUT_IMAGE_URL],
            ...(tax ? { tax_code: "txcd_99999999" } : {}),
          },
          ...(tax ? { tax_behavior: "exclusive" as const } : {}),
        },
      },
    ],
    shipping_options: [
      {
        shipping_rate_data: {
          type: "fixed_amount",
          display_name: input.address.state === "AK" || input.address.state === "HI" ? "US shipping (Alaska/Hawaii)" : "US shipping",
          fixed_amount: { amount: input.shippingUsdCents, currency: "usd" },
          ...(tax ? { tax_code: "txcd_92010001", tax_behavior: "exclusive" as const } : {}),
        },
      },
    ],
    ...(tax && input.customerId
      ? { customer: input.customerId, automatic_tax: { enabled: true } }
      : { customer_email: input.email }),
    client_reference_id: input.orderId,
    metadata,
    payment_intent_data: {
      metadata,
      description: `Satoshi Pet order ${input.orderNumber}`,
      shipping: { name: input.fullName, address: shippingAddress },
    },
    expires_at: Math.floor(now.getTime() / 1000) + CHECKOUT_SESSION_LIFETIME_SECONDS,
    success_url: orderPageUrl(input.orderNumber, input.accessToken),
    cancel_url: `${STORE_URL}/?checkout=cancelled`,
  }
}

/* -------------------------------- sessions --------------------------------- */

export type CardSessionResult =
  | { status: "paid"; order: PetOrderRow; newlyPaid: boolean }
  /** Complete but unpaid: a bank payment is clearing. Never shippable until it is paid */
  | { status: "processing"; order: PetOrderRow; newlyProcessing: boolean }
  /** The bank payment failed: the order is cancelled, never shippable */
  | { status: "failed"; order: PetOrderRow; newlyFailed: boolean }
  | { status: "pending"; order: PetOrderRow }
  | { status: "expired"; order: PetOrderRow }
  /** Not for one of our card orders, or it failed a check: nothing recorded (an ALERT is logged) */
  | { status: "ignored"; reason: string }
  /** A database error: retry later (the webhook answers 500 so Stripe retries) */
  | { status: "error"; error: string }

function idOf(v: unknown): string | null {
  if (typeof v === "string") return v
  if (v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string") return (v as { id: string }).id
  return null
}

const nonNegInt = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0

/**
 * The card order a Checkout Session names, checked: the session is the one
 * stored on a card order, and its metadata (when set) names the same order.
 */
async function loadSessionOrder(
  supabase: any,
  session: Stripe.Checkout.Session
): Promise<{ order: PetOrderRow } | { order: null; result: CardSessionResult }> {
  const orderId = session?.client_reference_id
  if (typeof orderId !== "string" || !UUID_RE.test(orderId)) {
    console.warn(`[stripe] Session ${session?.id} has no order reference: ignored`)
    return { order: null, result: { status: "ignored", reason: "no_order_reference" } }
  }
  const { data: order, error } = await supabase.from("pet_orders").select(PET_ORDER_COLUMNS).eq("id", orderId).maybeSingle()
  if (error) return { order: null, result: { status: "error", error: "Failed to load order" } }
  if (!order) {
    console.error(`[stripe] ALERT: session ${session.id} names an unknown order: nothing recorded`)
    return { order: null, result: { status: "ignored", reason: "no_order" } }
  }
  if (orderPaymentMethod(order) !== "card" || order.stripe_checkout_session_id !== session.id) {
    console.error(`[stripe] ALERT: session ${session.id} doesn't match order ${order.order_number}: nothing recorded`)
    return { order: null, result: { status: "ignored", reason: "session_mismatch" } }
  }
  const metaOrderId = session.metadata?.order_id
  if (metaOrderId != null && metaOrderId !== order.id) {
    console.error(`[stripe] ALERT: session ${session.id} metadata names another order: nothing recorded`)
    return { order: null, result: { status: "ignored", reason: "session_mismatch" } }
  }
  return { order }
}

/**
 * Check a Checkout Session against the order it names and record what it
 * says: paid (once, by markPetOrderPaid), processing (complete but unpaid: a
 * bank payment is clearing), expired, or still open. The session must come
 * from Stripe (a verified webhook event, or retrieved by the server), never
 * from a browser.
 */
export async function applyCheckoutSession(supabase: any, session: Stripe.Checkout.Session): Promise<CardSessionResult> {
  const loaded = await loadSessionOrder(supabase, session)
  if (!loaded.order) return loaded.result
  const order = loaded.order

  if (session.status === "expired") return expireCardOrder(supabase, order)
  if (session.status !== "complete") return { status: "pending", order }

  // Complete: every check must pass before anything is recorded. 'unpaid'
  // means a delayed (bank) payment is clearing: the same checks, then it is
  // recorded as processing, never as paid.
  const clearing = session.payment_status === "unpaid"
  const total = session.amount_total
  const tax = session.total_details?.amount_tax ?? 0
  const expected = orderTotalUsdCents(order)
  const problems: string[] = []
  if (session.mode !== "payment") problems.push(`mode ${session.mode}`)
  if (session.payment_status !== "paid" && !clearing) problems.push(`payment_status ${session.payment_status}`)
  if (String(session.currency).toLowerCase() !== "usd") problems.push(`currency ${session.currency}`)
  if (!nonNegInt(total) || !nonNegInt(tax) || tax > total) problems.push("amounts")
  if (expected === null) problems.push("order has no USD total")
  if (problems.length === 0 && (total as number) - tax < (expected as number)) {
    problems.push(`paid ${(total as number) - tax} for an order of ${expected}`)
  }
  if (problems.length) {
    console.error(`[stripe] ALERT: session ${session.id} for ${order.order_number} failed checks (${problems.join(", ")}): nothing recorded`)
    return { status: "ignored", reason: "checks_failed" }
  }

  if (clearing) return markCardOrderProcessing(supabase, order, idOf(session.payment_intent), tax as number)

  // A refund recorded before this payment (the refund event came first): the
  // order is cancelled before the payment is recorded, so the payment is kept
  // on a cancelled order (markPetOrderPaid's paid-after-cancel path, admin
  // only) and the order never comes back as confirmed. A dispute recorded
  // first leaves the order as it is: shipPetOrder refuses it while the
  // dispute is open or lost.
  const cancelError = isFullyRefunded(order, total as number) ? await cancelUnshipped(supabase, order) : null
  if (cancelError) return { status: "error", error: cancelError }

  const result = await markPetOrderPaid(supabase, order, {
    method: "card",
    checkoutSessionId: session.id,
    usdCents: (total as number) - tax,
    taxCents: tax,
    paymentIntentId: idOf(session.payment_intent),
  })
  if (result.status === "paid") return result
  if (result.status === "error") return { status: "error", error: result.error }
  return { status: "error", error: "Unexpected payment result" }
}

/**
 * pending → processing: the session completed with a bank payment that is
 * still clearing. Stores the PaymentIntent (so a refund or dispute finds the
 * order) and the session's checked sales tax (so the email and the order
 * page show the total the buyer authorized), then emails the buyer once (only the request whose UPDATE moved the
 * row). Never from paid or failed, so a late or replayed completed event
 * can't undo either. The order stays unshippable: shipPetOrder needs 'paid'.
 */
async function markCardOrderProcessing(
  supabase: any,
  order: PetOrderRow,
  paymentIntentId: string | null,
  taxCents: number
): Promise<CardSessionResult> {
  // Also goes into a filter below, so only a well-formed id
  if (!paymentIntentId || !/^pi_[A-Za-z0-9_]{1,250}$/.test(paymentIntentId)) {
    console.error(`[stripe] ALERT: unpaid session for ${order.order_number} has no usable PaymentIntent: nothing recorded`)
    return { status: "ignored", reason: "checks_failed" }
  }
  if (order.stripe_payment_intent_id != null && order.stripe_payment_intent_id !== paymentIntentId) {
    console.error(`[stripe] ALERT: unpaid session for ${order.order_number} names another PaymentIntent: nothing recorded`)
    return { status: "ignored", reason: "session_mismatch" }
  }
  const { data, error } = await supabase
    .from("pet_orders")
    .update({ payment_status: "processing", stripe_payment_intent_id: paymentIntentId, tax_usd_cents: taxCents })
    .eq("id", order.id)
    .eq("payment_method", "card")
    .eq("stripe_checkout_session_id", order.stripe_checkout_session_id)
    .in("payment_status", ["pending", "expired"])
    .or(`stripe_payment_intent_id.is.null,stripe_payment_intent_id.eq.${paymentIntentId}`)
    .select(PET_ORDER_COLUMNS)
  if (error) return { status: "error", error: "Failed to record the clearing payment" }
  const updated: PetOrderRow | undefined = data?.[0]
  if (!updated) {
    // Already processing, paid or failed (a retry, or the events came out of order): report what's stored
    const { data: current, error: readError } = await supabase.from("pet_orders").select(PET_ORDER_COLUMNS).eq("id", order.id).maybeSingle()
    if (readError || !current) return { status: "error", error: "Failed to load order" }
    return currentCardSessionResult(current)
  }
  // A cancelled order (refunded first, or cancelled by the admin) gets no "we'll ship" email
  if (updated.order_status !== "cancelled") await sendCardBuyerEmail(updated, "clearing")
  return { status: "processing", order: updated, newlyProcessing: true }
}

/** What a card order's stored payment status says, for a change that didn't apply */
function currentCardSessionResult(order: PetOrderRow): CardSessionResult {
  switch (order.payment_status) {
    case "paid":
      return { status: "paid", order, newlyPaid: false }
    case "processing":
      return { status: "processing", order, newlyProcessing: false }
    case "failed":
      return { status: "failed", order, newlyFailed: false }
    case "expired":
      return { status: "expired", order }
    default:
      return { status: "pending", order }
  }
}

/**
 * checkout.session.async_payment_failed: the bank payment didn't go through.
 * The order becomes failed and cancelled (never shippable) and the buyer is
 * emailed once, with a link to order again. Only from pending or processing:
 * a paid order is never touched. Nothing here records money.
 */
export async function applyAsyncPaymentFailed(supabase: any, session: Stripe.Checkout.Session): Promise<CardSessionResult> {
  const loaded = await loadSessionOrder(supabase, session)
  if (!loaded.order) return loaded.result
  const order = loaded.order
  if (session.payment_status === "paid") {
    console.error(`[stripe] ALERT: failed-payment event for ${order.order_number} has a paid session: nothing recorded`)
    return { status: "ignored", reason: "checks_failed" }
  }
  const pi = idOf(session.payment_intent)
  if (pi && order.stripe_payment_intent_id != null && order.stripe_payment_intent_id !== pi) {
    console.error(`[stripe] ALERT: failed-payment event for ${order.order_number} names another PaymentIntent: nothing recorded`)
    return { status: "ignored", reason: "session_mismatch" }
  }
  const { data, error } = await supabase
    .from("pet_orders")
    .update({
      payment_status: "failed",
      // An order the admin already moved on (shipped needs paid, so only cancelled) keeps its status
      ...(UNSHIPPED.includes(order.order_status) ? { order_status: "cancelled" } : {}),
    })
    .eq("id", order.id)
    .eq("payment_method", "card")
    .eq("stripe_checkout_session_id", order.stripe_checkout_session_id)
    .in("payment_status", ["pending", "processing"])
    .eq("order_status", order.order_status)
    .select(PET_ORDER_COLUMNS)
  if (error) return { status: "error", error: "Failed to record the failed payment" }
  const updated: PetOrderRow | undefined = data?.[0]
  if (!updated) {
    const { data: current, error: readError } = await supabase.from("pet_orders").select(PET_ORDER_COLUMNS).eq("id", order.id).maybeSingle()
    if (readError || !current) return { status: "error", error: "Failed to load order" }
    // Changed concurrently while still failable (e.g. the admin changed its status): Stripe retries
    if (current.payment_status === "pending" || current.payment_status === "processing") {
      return { status: "error", error: "Order changed while recording the failed payment" }
    }
    return currentCardSessionResult(current)
  }
  await sendCardBuyerEmail(updated, "failed")
  return { status: "failed", order: updated, newlyFailed: true }
}

/** pending → expired for a card order whose session expired unpaid (no email) */
async function expireCardOrder(supabase: any, order: PetOrderRow): Promise<CardSessionResult> {
  if (order.payment_status !== "pending") return currentCardSessionResult(order)
  const { data, error } = await supabase
    .from("pet_orders")
    .update({ payment_status: "expired" })
    .eq("id", order.id)
    .eq("payment_method", "card")
    .eq("stripe_checkout_session_id", order.stripe_checkout_session_id)
    .eq("payment_status", "pending")
    .select(PET_ORDER_COLUMNS)
  if (error) return { status: "error", error: "Failed to update order" }
  return { status: "expired", order: data?.[0] ?? order }
}

/* ------------------------------ refunds, disputes ------------------------------ */

export type CardEventResult =
  | { status: "recorded" | "unchanged" | "ignored"; detail?: string }
  | { status: "error"; error: string }

type ResolvedOrder = { order: PetOrderRow } | { order: null; result: CardEventResult }

/**
 * The card order a charge or dispute belongs to, by its PaymentIntent. An
 * order's PaymentIntent is stored when its payment is recorded; a refund or
 * dispute can arrive before that (its event first, or the completed event
 * delayed), so then the PaymentIntent's Checkout Session is looked up in
 * Stripe and must be the session stored on a card order (and name it in
 * client_reference_id and metadata). Stripe unreachable, or no Stripe key:
 * an error, so the event stays unprocessed and Stripe retries. A
 * PaymentIntent that isn't from one of our Checkout Sessions is ignored.
 */
async function resolveCardOrder(
  supabase: any,
  stripe: Pick<Stripe, "checkout"> | null,
  paymentIntentId: string | null,
  what: string
): Promise<ResolvedOrder> {
  if (!paymentIntentId) {
    console.warn(`[stripe] ${what} has no PaymentIntent: ignored`)
    return { order: null, result: { status: "ignored", detail: "no_payment_intent" } }
  }
  const { data, error } = await supabase
    .from("pet_orders")
    .select(PET_ORDER_COLUMNS)
    .eq("payment_method", "card")
    .eq("stripe_payment_intent_id", paymentIntentId)
    .maybeSingle()
  if (error) return { order: null, result: { status: "error", error: "Failed to load order" } }
  if (data) return { order: data }

  // Not recorded on an order yet: find its Checkout Session in Stripe
  if (!stripe) return { order: null, result: { status: "error", error: `${what}: order not found yet and no Stripe key to look it up` } }
  let session: Stripe.Checkout.Session | undefined
  try {
    const list = await stripe.checkout.sessions.list({ payment_intent: paymentIntentId, limit: 1 })
    session = list?.data?.[0]
  } catch (e) {
    return { order: null, result: { status: "error", error: `${what}: session lookup failed (${e instanceof Error ? e.message : "error"})` } }
  }
  const orderId = session?.client_reference_id
  if (!session || typeof orderId !== "string" || !UUID_RE.test(orderId)) {
    console.warn(`[stripe] ${what} is not from one of our Checkout Sessions: ignored`)
    return { order: null, result: { status: "ignored", detail: "no_order" } }
  }
  const { data: order, error: orderError } = await supabase.from("pet_orders").select(PET_ORDER_COLUMNS).eq("id", orderId).maybeSingle()
  if (orderError) return { order: null, result: { status: "error", error: "Failed to load order" } }
  if (
    !order ||
    orderPaymentMethod(order) !== "card" ||
    order.stripe_checkout_session_id !== session.id ||
    (session.metadata?.order_id != null && session.metadata.order_id !== order.id) ||
    (order.stripe_payment_intent_id != null && order.stripe_payment_intent_id !== paymentIntentId)
  ) {
    console.error(`[stripe] ALERT: ${what} names session ${session.id}, which doesn't match a card order: nothing recorded`)
    return { order: null, result: { status: "ignored", detail: "session_mismatch" } }
  }
  // Remember the PaymentIntent on the order (only if none is stored yet)
  const { data: linked, error: linkError } = await supabase
    .from("pet_orders")
    .update({ stripe_payment_intent_id: paymentIntentId })
    .eq("id", order.id)
    .eq("payment_method", "card")
    .is("stripe_payment_intent_id", null)
    .select(PET_ORDER_COLUMNS)
  if (linkError) return { order: null, result: { status: "error", error: "Failed to link the payment to its order" } }
  return { order: linked?.[0] ?? order }
}

const UNSHIPPED = ["pending", "confirmed", "processing"]

/** Fully refunded: the stored refund covers what was charged (or, before the payment is recorded, `chargedCents`) */
export function isFullyRefunded(order: PetOrderRow, chargedCents?: number | null): boolean {
  const refunded = Number(order.refunded_usd_cents) || 0
  if (refunded <= 0) return false
  const recorded = order.amount_paid_usd_cents != null
    ? Number(order.amount_paid_usd_cents) + (Number(order.tax_usd_cents) || 0)
    : null
  const charged = recorded ?? (chargedCents != null && chargedCents > 0 ? chargedCents : null)
  return charged !== null && refunded >= charged
}

/**
 * Idempotent: cancel a (fully refunded) order that hasn't shipped. Runs
 * whenever a full refund is handled (even when its amount was already
 * recorded, so a retry finishes a cancellation that failed) and before a
 * payment is recorded. Returns an error message, or null.
 */
async function cancelUnshipped(supabase: any, order: PetOrderRow): Promise<string | null> {
  if (!UNSHIPPED.includes(order.order_status)) return null
  const { error } = await supabase
    .from("pet_orders")
    .update({ order_status: "cancelled" })
    .eq("id", order.id)
    .eq("payment_method", "card")
    .in("order_status", UNSHIPPED)
  return error ? "Failed to cancel refunded order" : null
}

/**
 * charge.refunded: record the total refunded (it only goes up), then, in a
 * step that runs on every delivery, cancel the order if it is fully refunded
 * and unshipped, and send the refund email (once per order: the
 * refund_alerted_at claim, released if the send fails, so a retry can send
 * it). A new partial refund, or a refund after shipping, emails the admin. A
 * referral reward already paid is not clawed back; one not yet decided is
 * skipped ('refunded') when the order ships.
 */
export async function applyChargeRefunded(
  supabase: any,
  charge: Stripe.Charge,
  stripe: Pick<Stripe, "checkout"> | null = null
): Promise<CardEventResult> {
  const resolved = await resolveCardOrder(supabase, stripe, idOf(charge.payment_intent), `Refund on charge ${charge.id}`)
  if (!resolved.order) return resolved.result
  const order = resolved.order
  const refunded = charge.amount_refunded
  if (!nonNegInt(refunded) || refunded === 0) return { status: "unchanged" }

  const { data: updated, error: updateError } = await supabase
    .from("pet_orders")
    .update({ refunded_usd_cents: refunded, refunded_at: order.refunded_at ?? new Date().toISOString() })
    .eq("id", order.id)
    .or(`refunded_usd_cents.is.null,refunded_usd_cents.lt.${refunded}`)
    .select(PET_ORDER_COLUMNS)
  if (updateError) return { status: "error", error: "Failed to record refund" }
  const changed = !!updated?.length
  let current: PetOrderRow = updated?.[0] ?? order
  if (!changed) {
    const { data: latest, error: readError } = await supabase.from("pet_orders").select(PET_ORDER_COLUMNS).eq("id", order.id).maybeSingle()
    if (readError || !latest) return { status: "error", error: "Failed to load order" }
    current = latest
  }

  // What was charged, for an order whose payment isn't recorded yet: the charge itself
  const chargeAmount = nonNegInt(charge.amount) && charge.amount > 0 ? charge.amount : null
  const full = charge.refunded === true || isFullyRefunded(current, chargeAmount)
  const wasUnshipped = UNSHIPPED.includes(current.order_status)
  if (full && wasUnshipped) {
    const cancelError = await cancelUnshipped(supabase, current)
    if (cancelError) return { status: "error", error: cancelError }
  }
  if (full && (wasUnshipped || current.order_status === "cancelled")) {
    // Once per order (claimed in the database); a no-op for an unpaid order
    await notifyPetOrderRefund(supabase, order.id)
    return { status: changed ? "recorded" : "unchanged", detail: "full_refund_cancelled" }
  }
  if (changed) await sendCardAdminNotice(current, full ? "refund_shipped" : "partial_refund")
  return { status: changed ? "recorded" : "unchanged", detail: full ? "full_refund" : "partial_refund" }
}

/** Dispute statuses that are final: a later event never moves a dispute out of one */
export const TERMINAL_DISPUTE_STATUSES = ["won", "lost", "warning_closed"]

/**
 * charge.dispute.created / charge.dispute.closed: record the dispute status
 * (kept after it closes, so an undecided referral reward is skipped) and
 * email the admin; an unshipped order must not ship (shipPetOrder refuses it
 * while the dispute is open or lost). A final status (won, lost, closed
 * inquiry) is never replaced: a late or retried 'created' event can't reopen
 * it. The update is conditional on the status it read (compare and swap).
 */
export async function applyDispute(
  supabase: any,
  dispute: Stripe.Dispute,
  kind: "created" | "closed",
  stripe: Pick<Stripe, "checkout"> | null = null
): Promise<CardEventResult> {
  const resolved = await resolveCardOrder(supabase, stripe, idOf(dispute.payment_intent), `Dispute ${dispute.id}`)
  if (!resolved.order) return resolved.result
  let order = resolved.order
  const status = typeof dispute.status === "string" && /^[a-z_]{1,40}$/.test(dispute.status) ? dispute.status : "unknown"

  for (let attempt = 0; attempt < 3; attempt++) {
    const prev: string | null = order.dispute_status ?? null
    if (prev === status) return { status: "unchanged" }
    if (prev !== null && TERMINAL_DISPUTE_STATUSES.includes(prev)) {
      console.warn(`[stripe] Dispute ${dispute.id} on ${order.order_number}: kept final status ${prev} (event said ${status})`)
      return { status: "unchanged", detail: "terminal" }
    }
    let q = supabase
      .from("pet_orders")
      .update({ dispute_status: status, disputed_at: order.disputed_at ?? new Date().toISOString() })
      .eq("id", order.id)
      .eq("payment_method", "card")
    q = prev === null ? q.is("dispute_status", null) : q.eq("dispute_status", prev)
    const { data: updated, error: updateError } = await q.select(PET_ORDER_COLUMNS)
    if (updateError) return { status: "error", error: "Failed to record dispute" }
    if (updated?.length) {
      await sendCardAdminNotice(updated[0], kind === "created" ? "dispute_opened" : "dispute_closed")
      return { status: "recorded", detail: `dispute_${kind}` }
    }
    // Changed concurrently: read it again and decide again
    const { data: latest, error: readError } = await supabase.from("pet_orders").select(PET_ORDER_COLUMNS).eq("id", order.id).maybeSingle()
    if (readError || !latest) return { status: "error", error: "Failed to load order" }
    order = latest
  }
  return { status: "error", error: "Dispute status kept changing" }
}

/** A dispute that leaves the order shippable: none, won, or an inquiry closed without a chargeback */
export function disputeAllowsShipping(disputeStatus: unknown): boolean {
  return disputeStatus == null || disputeStatus === "won" || disputeStatus === "warning_closed"
}

/* --------------------------------- events --------------------------------- */

export const HANDLED_STRIPE_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
  "charge.refunded",
  "charge.dispute.created",
  "charge.dispute.closed",
] as const

/** Apply one verified event. Throws on a failure Stripe should retry. */
export async function handleStripeEvent(supabase: any, event: Stripe.Event, stripe: Pick<Stripe, "checkout"> | null = null): Promise<string> {
  switch (event.type) {
    // A bank payment that cleared: its session now says paid, and goes through
    // the same checks and the same paid path (markPetOrderPaid) as a card payment
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
    case "checkout.session.expired": {
      const r = await applyCheckoutSession(supabase, event.data.object as Stripe.Checkout.Session)
      if (r.status === "error") throw new Error(r.error)
      return r.status === "ignored" ? `ignored:${r.reason}` : r.status
    }
    case "checkout.session.async_payment_failed": {
      const r = await applyAsyncPaymentFailed(supabase, event.data.object as Stripe.Checkout.Session)
      if (r.status === "error") throw new Error(r.error)
      return r.status === "ignored" ? `ignored:${r.reason}` : r.status
    }
    case "charge.refunded": {
      const r = await applyChargeRefunded(supabase, event.data.object as Stripe.Charge, stripe)
      if (r.status === "error") throw new Error(r.error)
      return r.status
    }
    case "charge.dispute.created":
    case "charge.dispute.closed": {
      const r = await applyDispute(supabase, event.data.object as Stripe.Dispute, event.type === "charge.dispute.created" ? "created" : "closed", stripe)
      if (r.status === "error") throw new Error(r.error)
      return r.status
    }
    default:
      return "unhandled"
  }
}

/**
 * The webhook's idempotent processing: log the event id, skip one already
 * processed, apply it, then mark it processed. A failure leaves it
 * unprocessed and throws, so the route answers 500 and Stripe retries.
 * Overlapping deliveries of one event are safe: every change is conditional.
 */
export async function processStripeEvent(
  supabase: any,
  event: Stripe.Event,
  stripe: Pick<Stripe, "checkout"> | null = null
): Promise<{ duplicate: boolean; outcome: string }> {
  if (!(HANDLED_STRIPE_EVENTS as readonly string[]).includes(event.type)) {
    return { duplicate: false, outcome: "unhandled" }
  }
  const { error: logError } = await supabase
    .from("stripe_events")
    .upsert({ id: event.id, type: event.type }, { onConflict: "id", ignoreDuplicates: true })
  if (logError) throw new Error("Failed to log event")
  const { data: seen, error: readError } = await supabase.from("stripe_events").select("processed_at").eq("id", event.id).maybeSingle()
  if (readError) throw new Error("Failed to read event log")
  if (seen?.processed_at) return { duplicate: true, outcome: "duplicate" }

  const outcome = await handleStripeEvent(supabase, event, stripe)

  const { error: markError } = await supabase
    .from("stripe_events")
    .update({ processed_at: new Date().toISOString() })
    .eq("id", event.id)
    .is("processed_at", null)
  if (markError) console.error(`[stripe] Event ${event.id} applied but not marked processed:`, markError)
  return { duplicate: false, outcome }
}

/* -------------------------------- reconcile -------------------------------- */

export interface CardReconcileSummary {
  checked: number
  paid: number
  expired: number
  pending: number
  /** Bank payments still clearing (recorded as processing) */
  processing: number
  ignored: number
  errors: number
}

/** How long the cron keeps checking a bank payment that is clearing (they take 3 to 5 business days, sometimes more) */
const PROCESSING_RECONCILE_DAYS = 21
/** The cron's interval (vercel.json): each run checks the next batch of clearing orders */
const RECONCILE_INTERVAL_MS = 5 * 60_000
/** At most this many clearing orders are listed per run (pages of 1,000 ids) */
const PROCESSING_LIST_MAX = 10_000

/**
 * The clearing (processing) card orders to check this run: every eligible
 * order is listed (ids only, paged), and each run takes the next `batch` of
 * them in a rotation keyed to the run's time slot, wrapping around. So with
 * N orders, every one is checked within ceil(N / batch) runs, however long
 * the oldest ones keep clearing. No extra column: the rotation comes from
 * the clock.
 */
async function clearingOrdersForRun(supabase: any, now: Date, batch: number): Promise<PetOrderRow[]> {
  const since = new Date(now.getTime() - PROCESSING_RECONCILE_DAYS * 24 * 3600_000).toISOString()
  const ids: string[] = []
  for (let from = 0; from < PROCESSING_LIST_MAX; from += 1000) {
    const { data, error } = await supabase
      .from("pet_orders")
      .select("id")
      .eq("payment_method", "card")
      .eq("payment_status", "processing")
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + 999)
    if (error) throw new Error(`Failed to load clearing card orders: ${error.message}`)
    for (const row of data ?? []) ids.push(row.id)
    if (!data || data.length < 1000) break
  }
  if (ids.length === 0 || batch <= 0) return []
  let picked = ids
  if (ids.length > batch) {
    const slot = Math.floor(now.getTime() / RECONCILE_INTERVAL_MS)
    const start = (slot * batch) % ids.length
    picked = Array.from({ length: batch }, (_, i) => ids[(start + i) % ids.length])
  }
  const { data: rows, error } = await supabase.from("pet_orders").select(PET_ORDER_COLUMNS).in("id", picked)
  if (error) throw new Error(`Failed to load clearing card orders: ${error.message}`)
  // Still clearing (it may have changed since it was listed)
  return ((rows as PetOrderRow[]) ?? []).filter((o) => o.payment_status === "processing")
}

/**
 * Cron fallback for missed webhooks: pending card orders created between 10
 * minutes and 2 days ago, and processing ones (a bank payment clearing)
 * created in the last 21 days (a rotating batch per run, so every one is
 * reached: clearingOrdersForRun), are looked up in Stripe and run through the
 * same checks as the webhook. A cleared bank payment's session says paid; a
 * failed one is left to its webhook event (the session alone doesn't say).
 */
export async function reconcilePendingCardOrders(
  supabase: any,
  stripe: Pick<Stripe, "checkout">,
  options: { now?: Date; limit?: number } = {}
): Promise<CardReconcileSummary> {
  const now = options.now ?? new Date()
  const { data: orders, error } = await supabase
    .from("pet_orders")
    .select(PET_ORDER_COLUMNS)
    .eq("payment_method", "card")
    .eq("payment_status", "pending")
    .lte("created_at", new Date(now.getTime() - 10 * 60_000).toISOString())
    .gte("created_at", new Date(now.getTime() - 2 * 24 * 3600_000).toISOString())
    .order("created_at", { ascending: true })
    .limit(options.limit ?? 50)
  if (error) throw new Error(`Failed to load pending card orders: ${error.message}`)
  const clearing = await clearingOrdersForRun(supabase, now, options.limit ?? 50)

  const summary: CardReconcileSummary = { checked: 0, paid: 0, expired: 0, pending: 0, processing: 0, ignored: 0, errors: 0 }
  for (const order of [...((orders as PetOrderRow[]) ?? []), ...clearing]) {
    summary.checked++
    try {
      const session = await stripe.checkout.sessions.retrieve(order.stripe_checkout_session_id)
      const r = await applyCheckoutSession(supabase, session)
      if (r.status === "paid") summary.paid += r.newlyPaid ? 1 : 0
      else if (r.status === "expired") summary.expired++
      else if (r.status === "pending") summary.pending++
      else if (r.status === "processing") summary.processing++
      else if (r.status === "ignored" || r.status === "failed") summary.ignored++
      else summary.errors++
    } catch (e) {
      console.error(`[stripe] Reconcile failed for ${order.order_number}:`, e instanceof Error ? e.message : e)
      summary.errors++
    }
  }
  return summary
}

/**
 * The order page's check while a card payment is being confirmed: look the
 * session up in Stripe and record it the same way (useful when the webhook
 * is slow). Only for a pending card order; any other is reported as stored
 * (a clearing bank payment is left to its webhook and the cron).
 */
export async function syncCardOrderFromStripe(
  supabase: any,
  stripe: Pick<Stripe, "checkout">,
  order: PetOrderRow
): Promise<CardSessionResult> {
  if (orderPaymentMethod(order) !== "card" || !order.stripe_checkout_session_id) return { status: "ignored", reason: "not_card" }
  if (order.payment_status !== "pending") return currentCardSessionResult(order)
  const session = await stripe.checkout.sessions.retrieve(order.stripe_checkout_session_id)
  return applyCheckoutSession(supabase, session)
}

/* --------------------------------- emails --------------------------------- */

type CardNotice = "partial_refund" | "refund_shipped" | "dispute_opened" | "dispute_closed"

export function renderCardAdminNotice(order: PetOrderRow, kind: CardNotice): { subject: string; html: string } {
  const shipped = !UNSHIPPED.includes(order.order_status) && order.order_status !== "cancelled"
  const cents = (n: unknown) => (n == null ? "None" : escapeHtml(formatUsdCents(Number(n))))
  const stripeUrl = stripePaymentDashboardUrl(order.stripe_payment_intent_id)
  const titles: Record<CardNotice, string> = {
    partial_refund: "Card refund recorded (partial)",
    refund_shipped: "Card refund recorded (order already shipped)",
    dispute_opened: shipped ? "Card dispute opened" : "Card dispute opened: do not ship",
    dispute_closed: `Card dispute closed (${order.dispute_status ?? "unknown"})`,
  }
  const paragraphs: Record<CardNotice, string> = {
    partial_refund: "Part of this card payment was refunded in Stripe. The order stays as it is.",
    refund_shipped: "This card payment was refunded in Stripe after the order shipped. The order stays as it is.",
    dispute_opened: shipped
      ? "The buyer disputed this card payment. The order has already shipped: respond to the dispute in Stripe with the tracking details."
      : "The buyer disputed this card payment. Don't ship this order; it can't be marked shipped while the dispute is open. Respond in Stripe.",
    dispute_closed: "The dispute on this card payment was closed in Stripe.",
  }
  const html = renderEmail({
    theme: "amber",
    title: titles[kind],
    preheader: `${order.order_number}: ${titles[kind]}`,
    paragraphs: [paragraphs[kind]],
    details: [
      ["Order", `<strong>${escapeHtml(order.order_number)}</strong>`],
      ["Paid by card", cents(order.amount_paid_usd_cents)],
      ["Tax", cents(order.tax_usd_cents)],
      ["Refunded", cents(order.refunded_usd_cents)],
      ["Dispute", escapeHtml(order.dispute_status ?? "None")],
      ["Order status", escapeHtml(order.order_status)],
      ["Referral order", order.referrer_id ? "Yes (a reward not yet decided is skipped)" : "No"],
    ],
    button: stripeUrl ? { label: "Open in Stripe", href: escapeHtml(stripeUrl) } : { label: "Open Orders", href: ADMIN_ORDERS_URL },
  })
  return { subject: `${titles[kind]}: ${order.order_number}`, html }
}

async function sendCardAdminNotice(order: PetOrderRow, kind: CardNotice): Promise<void> {
  const to = adminEmailAddress()
  if (!to) {
    console.error(`[stripe] ALERT: ${kind} on ${order.order_number}, but ADMIN_EMAIL is not set`)
    return
  }
  try {
    const { subject, html } = renderCardAdminNotice(order, kind)
    const r = await sendEmail(to, subject, html)
    if (!r?.success) console.error(`[stripe] ${kind} email for ${order.order_number} failed`)
  } catch (e) {
    console.error(`[stripe] ${kind} email for ${order.order_number} failed:`, e)
  }
}

/* ------------------------------ buyer emails ------------------------------ */

type CardBuyerNotice = "clearing" | "failed"

/**
 * The buyer's email when a bank payment (Link's bank option) is clearing, or
 * when it failed. Same look as the shipping email (Satoshi Pet brand).
 */
export function renderCardBuyerEmail(order: PetOrderRow, kind: CardBuyerNotice): { subject: string; html: string } {
  const firstName = String(order.full_name || "").trim().split(/\s+/)[0]
  const linkStyle = "color:#6d28d9;font-weight:700;"
  const totalCents = orderTotalUsdCents(order)
  const details: Array<[string, string]> = [["Order", escapeHtml(order.order_number)]]
  if (totalCents !== null) details.push(["Amount", escapeHtml(formatUsdCents(totalCents + (Number(order.tax_usd_cents) || 0)))])
  const footer = `You're getting this because you ordered a <a href="${PET_SITE_URL}" style="color:#6d28d9;text-decoration:none;">Satoshi Pet</a>. The order link above shows your address, so please don't share it.`
  const help = `Questions? Reply to this email or write to <a href="mailto:${SUPPORT_EMAIL}" style="${linkStyle}">${SUPPORT_EMAIL}</a>.`

  if (kind === "clearing") {
    const html = renderEmail({
      title: "Payment received",
      preheader: `Order ${order.order_number}: your bank transfer is clearing. We'll ship as soon as it does.`,
      greeting: firstName ? escapeHtml(firstName) : undefined,
      paragraphs: [
        "Thanks for your Satoshi Pet order! Payment received \u2014 your bank transfer usually clears in 3\u20135 business days. We'll ship as soon as it does.",
      ],
      details: [...details, ["Status", "Payment clearing"]],
      callout: {
        tone: "purple",
        title: "What happens next",
        html: "We'll email you when your payment clears and your order is confirmed, and again when it ships. Nothing else to do.",
      },
      button: { label: "View your order", href: escapeHtml(orderPageUrl(order.order_number, order.access_token)) },
      afterParagraphs: [help],
      brand: "satoshipet",
      footer,
    })
    return { subject: `Payment received: ${order.order_number} - Satoshi Pet`, html }
  }

  const html = renderEmail({
    title: "Your payment didn't go through",
    preheader: `Order ${order.order_number}: the bank payment didn't go through, so the order was cancelled.`,
    greeting: firstName ? escapeHtml(firstName) : undefined,
    paragraphs: [
      "The bank payment for your Satoshi Pet order didn't go through, so we cancelled the order and won't ship it.",
      "You can order again whenever you like, by card or with bitcoin.",
    ],
    details: [...details, ["Status", "Cancelled (payment failed)"]],
    button: { label: "Order again", href: escapeHtml(STORE_URL) },
    afterParagraphs: [help],
    brand: "satoshipet",
    footer: `You're getting this because you ordered a <a href="${PET_SITE_URL}" style="color:#6d28d9;text-decoration:none;">Satoshi Pet</a>.`,
  })
  return { subject: `Payment didn't go through: ${order.order_number} - Satoshi Pet`, html }
}

/** Send a buyer email. Never throws: an email failure must not undo a recorded change. */
async function sendCardBuyerEmail(order: PetOrderRow, kind: CardBuyerNotice): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) {
    console.warn(`[stripe] RESEND_API_KEY not configured, skipping the ${kind} email for ${order.order_number}`)
    return
  }
  try {
    const { subject, html } = renderCardBuyerEmail(order, kind)
    const { error } = (await new Resend(apiKey).emails.send({
      from: "Satoshi Pet <orders@ganamos.earth>",
      to: order.email,
      replyTo: SUPPORT_EMAIL,
      subject,
      html,
    })) ?? {}
    if (error) console.error(`[stripe] ${kind} email for ${order.order_number} failed:`, error.message || error)
  } catch (e) {
    console.error(`[stripe] ${kind} email for ${order.order_number} failed:`, e instanceof Error ? e.message : e)
  }
}
