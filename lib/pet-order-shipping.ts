/**
 * Satoshi Pet "order shipped": mark a paid order shipped and send the buyer
 * the shipping email exactly once. Server-only (not a "use server" module);
 * the admin server actions in app/actions/admin-actions.ts call it after
 * their admin check, with the service-role client.
 *
 * Send-once: before any send, pet_orders.shipped_email_sending_at (migration
 * 20261225030000) is claimed with a conditional UPDATE (only when NULL or
 * stale), so overlapping requests can't both send; the first send also
 * requires shipped_email_sent_at IS NULL, so a retry after it went out sends
 * nothing. A failed send only clears the in-flight marker.
 */
import { Resend } from "resend"
import { escapeHtml, renderEmail } from "@/lib/email-layout"
import { PET_ORDER_COLUMNS, PET_SITE_URL, orderPageUrl, orderPaymentMethod, type PetOrderRow } from "@/lib/pet-orders"
import { payReferralReward } from "@/lib/referrals"
import { disputeAllowsShipping, isFullyRefunded } from "@/lib/pet-card-checkout"
import { SUPPORT_EMAIL } from "@/lib/pet-order-constants"
import {
  DEFAULT_SHIPPING_CARRIER,
  normalizeCarrier,
  normalizeTrackingNumber,
  trackingUrl,
} from "@/lib/pet-order-shipping-shared"

export const PET_SETUP_URL = `${PET_SITE_URL}/setup`

export {
  SHIPPING_CARRIERS,
  DEFAULT_SHIPPING_CARRIER,
  trackingUrl,
  normalizeTrackingNumber,
  normalizeCarrier,
  type ShippingCarrier,
} from "@/lib/pet-order-shipping-shared"

/* ---------------------------------- email ---------------------------------- */

const SHIPPED_EMAIL_FROM = "Satoshi Pet <orders@ganamos.earth>"

export function renderOrderShippedEmail(order: PetOrderRow): { subject: string; html: string } {
  const firstName = String(order.full_name || "").trim().split(/\s+/)[0]
  const tracking = order.tracking_number ? String(order.tracking_number) : null
  const carrier = order.tracking_carrier || DEFAULT_SHIPPING_CARRIER
  const link = trackingUrl(carrier, tracking)
  const linkStyle = "color:#6d28d9;font-weight:700;"

  const details: Array<[string, string]> = [["Order", escapeHtml(order.order_number)]]
  if (tracking) {
    details.push(["Carrier", escapeHtml(carrier)])
    details.push([
      "Tracking",
      link
        ? `<a href="${escapeHtml(link)}" style="${linkStyle}">${escapeHtml(tracking)}</a>`
        : escapeHtml(tracking),
    ])
  }

  const html = renderEmail({
    title: "Your Satoshi Pet is on its way!",
    preheader: `Order ${order.order_number} has shipped.`,
    greeting: firstName ? escapeHtml(firstName) : undefined,
    paragraphs: [
      "Good news: your Satoshi Pet has shipped and is heading your way.",
      ...(link ? [`You can follow it with ${escapeHtml(carrier)} tracking below.`] : []),
    ],
    details,
    callout: {
      tone: "purple",
      title: "When it arrives",
      html: `Plug it in, connect it to your Wi&#8209;Fi, then link it to your Ganamos account. The steps are at <a href="${PET_SETUP_URL}" style="${linkStyle}">satoshipet.com/setup</a>.`,
    },
    button: { label: "View your order", href: escapeHtml(orderPageUrl(order.order_number, order.access_token)) },
    afterParagraphs: [
      `Questions? Reply to this email or write to <a href="mailto:${SUPPORT_EMAIL}" style="${linkStyle}">${SUPPORT_EMAIL}</a>.`,
    ],
    brand: "satoshipet",
    footer: `You're getting this because you ordered a <a href="${PET_SITE_URL}" style="color:#6d28d9;text-decoration:none;">Satoshi Pet</a>. The order link above shows your address, so please don't share it.`,
  })

  return { subject: "Your Satoshi Pet is on its way! 🐾", html }
}

/** Send the shipping email. Never throws; Resend reports API errors in `error`, not by throwing. */
export async function sendOrderShippedEmail(order: PetOrderRow): Promise<{ success: true } | { success: false; error: string }> {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) return { success: false, error: "RESEND_API_KEY is not configured" }
  try {
    const { subject, html } = renderOrderShippedEmail(order)
    const { error } = await new Resend(apiKey).emails.send({
      from: SHIPPED_EMAIL_FROM,
      to: order.email,
      replyTo: SUPPORT_EMAIL,
      subject,
      html,
    })
    if (error) return { success: false, error: error.message || "Email provider error" }
    return { success: true }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Email send failed" }
  }
}

/* --------------------------------- actions --------------------------------- */

const SHIPPABLE_STATUSES = ["pending", "confirmed", "processing", "shipped"]
const SHIPPING_COLUMNS = `${PET_ORDER_COLUMNS}, tracking_carrier, shipped_email_sent_at`

export interface ShipOrderSummary {
  order_status: string
  shipped_at: string | null
  tracking_number: string | null
  tracking_carrier: string | null
  shipped_email_sent_at: string | null
}

export type ShipResult =
  /** emailSent: true if the email went out now, false if it had already been sent (nothing sent) */
  | { success: true; emailSent: boolean; order: ShipOrderSummary }
  /** order is set when the order was saved but the email failed */
  | { success: false; error: string; order?: ShipOrderSummary }

function orderSummary(order: PetOrderRow): ShipOrderSummary {
  return {
    order_status: order.order_status,
    shipped_at: order.shipped_at ?? null,
    tracking_number: order.tracking_number ?? null,
    tracking_carrier: order.tracking_carrier ?? null,
    shipped_email_sent_at: order.shipped_email_sent_at ?? null,
  }
}

/** A send still marked in flight after this long is treated as dead (crashed request) and can be retried. */
export const SHIPPED_EMAIL_SENDING_STALE_MS = 2 * 60 * 1000

export const EMAIL_IN_FLIGHT_ERROR = "A shipping email is already being sent for this order. Refresh in a moment."

type SendOutcome =
  | { sent: true; sentAt: string }
  | { sent: false; reason: "already_sent" }
  | { sent: false; reason: "in_flight" }
  | { sent: false; reason: "failed"; error: string }

/**
 * Send the shipping email under an in-flight claim. shipped_email_sending_at
 * is set atomically, only when it is NULL or stale, before any send (first or
 * resend), so two overlapping requests can't both send. mode "first" also
 * requires that no email was ever sent (shipped_email_sent_at IS NULL).
 * Success sets shipped_email_sent_at and clears the marker; failure only
 * clears the marker, so shipped_email_sent_at keeps its previous value.
 */
async function sendUnderClaim(supabase: any, order: PetOrderRow, mode: "first" | "resend"): Promise<SendOutcome> {
  const claimedAt = new Date().toISOString()
  const staleBefore = new Date(Date.now() - SHIPPED_EMAIL_SENDING_STALE_MS).toISOString()
  let claim = supabase
    .from("pet_orders")
    .update({ shipped_email_sending_at: claimedAt })
    .eq("id", order.id)
    .eq("order_status", "shipped")
    .or(`shipped_email_sending_at.is.null,shipped_email_sending_at.lt."${staleBefore}"`)
  if (mode === "first") claim = claim.is("shipped_email_sent_at", null)
  const { data: claimed, error: claimError } = await claim.select("id")
  if (claimError) return { sent: false, reason: "failed", error: claimError.message }

  if (!claimed || claimed.length === 0) {
    const { data: latest } = await supabase
      .from("pet_orders")
      .select("shipped_email_sent_at, shipped_email_sending_at")
      .eq("id", order.id)
      .maybeSingle()
    const sendingAt = latest?.shipped_email_sending_at ? new Date(latest.shipped_email_sending_at).getTime() : null
    const inFlight = sendingAt != null && sendingAt >= Date.parse(staleBefore)
    if (mode === "first" && latest?.shipped_email_sent_at && !inFlight) return { sent: false, reason: "already_sent" }
    if (inFlight) return { sent: false, reason: "in_flight" }
    return { sent: false, reason: "failed", error: "The order changed. Refresh and try again." }
  }

  const result = await sendOrderShippedEmail(order)
  const own = () => supabase.from("pet_orders")
  if (result.success) {
    const sentAt = new Date().toISOString()
    const { error: markError } = await own()
      .update({ shipped_email_sent_at: sentAt, shipped_email_sending_at: null })
      .eq("id", order.id)
      .eq("shipped_email_sending_at", claimedAt)
    if (markError) console.error(`Shipping email sent for ${order.order_number} but not recorded:`, markError)
    return { sent: true, sentAt }
  }

  console.error(`Shipping email failed for order ${order.order_number}:`, result.error)
  const { error: releaseError } = await own()
    .update({ shipped_email_sending_at: null })
    .eq("id", order.id)
    .eq("shipped_email_sending_at", claimedAt)
  if (releaseError) console.error(`Could not release the shipping-email claim for ${order.order_number}:`, releaseError)
  return { sent: false, reason: "failed", error: result.error }
}

/**
 * Mark a paid order shipped (keeping the first shipped_at; tracking can be
 * added or corrected later) and send the shipping email if it hasn't gone out.
 */
export async function shipPetOrder(
  supabase: any,
  orderId: string,
  input: { trackingNumber?: unknown; carrier?: unknown }
): Promise<ShipResult> {
  const tracking = normalizeTrackingNumber(input.trackingNumber)
  if (!tracking.ok) return { success: false, error: tracking.error }
  const carrier = normalizeCarrier(input.carrier)
  if (!carrier) return { success: false, error: "Unknown carrier" }

  const { data: current, error: readError } = await supabase
    .from("pet_orders")
    .select(SHIPPING_COLUMNS)
    .eq("id", orderId)
    .maybeSingle()
  if (readError) return { success: false, error: readError.message }
  if (!current) return { success: false, error: "Order not found" }
  if (current.payment_status !== "paid") {
    return { success: false, error: "This order is not paid. Only paid orders can be marked shipped." }
  }
  if (!SHIPPABLE_STATUSES.includes(current.order_status)) {
    return { success: false, error: `This order is ${current.order_status} and can't be marked shipped.` }
  }
  // A fully refunded card payment: don't ship (a full refund before shipping also cancels the order)
  if (isFullyRefunded(current)) {
    return { success: false, error: "This card payment was fully refunded. It can't be marked shipped." }
  }
  // A card payment under dispute (or lost): don't ship. Won, or an inquiry closed without a chargeback, can ship.
  if (!disputeAllowsShipping(current.dispute_status)) {
    return { success: false, error: `This card payment is disputed (${current.dispute_status}). Resolve it in Stripe before shipping.` }
  }

  const updates = {
    order_status: "shipped",
    shipped_at: current.shipped_at || new Date().toISOString(),
    tracking_number: tracking.value,
    tracking_carrier: tracking.value ? carrier : null,
  }
  // Same conditions in the UPDATE, so a concurrent cancel/refund/dispute isn't overwritten
  const { data: updated, error: updateError } = await supabase
    .from("pet_orders")
    .update(updates)
    .eq("id", orderId)
    .eq("payment_status", "paid")
    .in("order_status", SHIPPABLE_STATUSES)
    .or("dispute_status.is.null,dispute_status.eq.won,dispute_status.eq.warning_closed")
    .select(SHIPPING_COLUMNS)
  if (updateError) return { success: false, error: updateError.message }
  const order: PetOrderRow | undefined = updated?.[0]
  if (!order) return { success: false, error: "The order changed while saving. Refresh and try again." }

  // A card order's referral reward is decided when it ships (skipped if it was
  // refunded or disputed first). Idempotent in the database; never throws; the
  // sweep in the reconcile cron retries a failure.
  if (order.referrer_id && orderPaymentMethod(order) === "card") {
    await payReferralReward(supabase, order as PetOrderRow & { id: string })
  }

  const sent = await sendUnderClaim(supabase, order, "first")
  if (sent.sent) {
    return { success: true, emailSent: true, order: orderSummary({ ...order, shipped_email_sent_at: sent.sentAt }) }
  }
  if (sent.reason === "already_sent") {
    const { data: latest } = await supabase.from("pet_orders").select(SHIPPING_COLUMNS).eq("id", orderId).maybeSingle()
    return { success: true, emailSent: false, order: orderSummary(latest || order) }
  }
  if (sent.reason === "in_flight") {
    return { success: false, error: `Marked shipped. ${EMAIL_IN_FLIGHT_ERROR}`, order: orderSummary(order) }
  }
  return {
    success: false,
    error: `Marked shipped, but the shipping email failed (${sent.error}). Nothing was sent; try again.`,
    order: orderSummary(order),
  }
}

/** Send the shipping email again, on purpose. The order must already be shipped. */
export async function resendPetOrderShippedEmail(supabase: any, orderId: string): Promise<ShipResult> {
  const { data: order, error } = await supabase
    .from("pet_orders")
    .select(SHIPPING_COLUMNS)
    .eq("id", orderId)
    .maybeSingle()
  if (error) return { success: false, error: error.message }
  if (!order) return { success: false, error: "Order not found" }
  if (order.order_status !== "shipped") {
    return { success: false, error: "Only shipped orders get the shipping email." }
  }

  const sent = await sendUnderClaim(supabase, order, "resend")
  if (sent.sent) {
    return { success: true, emailSent: true, order: orderSummary({ ...order, shipped_email_sent_at: sent.sentAt }) }
  }
  if (sent.reason === "in_flight") return { success: false, error: EMAIL_IN_FLIGHT_ERROR }
  if (sent.reason === "already_sent") return { success: false, error: "The shipping email was already sent." }
  return { success: false, error: `The shipping email failed (${sent.error}). Try again.` }
}
