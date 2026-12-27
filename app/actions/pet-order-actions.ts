"use server"

import { cookies, headers } from "next/headers"
import { createServerSupabaseClient } from "@/lib/supabase"
import { createInvoice, checkInvoice } from "@/lib/lightning"
import { checkRateLimit } from "@/lib/rate-limiter"
import { PET_INVOICE_EXPIRY_SECONDS } from "@/lib/pet-order-constants"
import { randomUUID } from "crypto"
import { PRICE_UNAVAILABLE_ERROR, pricePetCardOrder, pricePetOrder, shippingUsdCentsFor } from "@/lib/pet-pricing"
import { orderBtcUsdRate } from "@/lib/pet-order-rate"
import { buildCheckoutSessionParams, syncCardOrderFromStripe } from "@/lib/pet-card-checkout"
import { cardCheckoutEnabled, getStripe, stripeTaxEnabled } from "@/lib/stripe"
import { validatePetOrderShipping, type NormalizedShipping, type PetOrderShippingInput } from "@/lib/pet-order-validation"
import { trackingUrl } from "@/lib/pet-order-shipping-shared"
import {
  PET_ORDER_COLUMNS,
  ORDER_NUMBER_REGEX,
  accessTokenMatches,
  amountPaidSats,
  generateAccessToken,
  generateOrderNumber,
  hashClientIp,
  invoiceExpiresAt,
  isInvoiceDead,
  maskEmail,
  markPetOrderPaid,
  orderPaymentMethod,
  orderTotalUsdCents,
  syncPetOrderPayment,
} from "@/lib/pet-orders"
import { REFERRAL_COOKIE, findReferrer, normalizeReferralUsername } from "@/lib/referrals"

// Durable (DB-backed) limits on order creation: they hold across Vercel instances.
const MAX_ORDERS_PER_EMAIL_PER_HOUR = 5
const MAX_ORDERS_PER_IP_PER_HOUR = 10

export type CreateOrderParams = PetOrderShippingInput & {
  /** The referrer's username from a satoshipet.com/<username> link (checked here; the referral cookie is the fallback) */
  referral?: string | null
}

interface CreateOrderResult {
  success: boolean
  orderNumber?: string
  accessToken?: string
  totalSats?: number
  /** The order total in US cents (device + shipping) */
  totalUsdCents?: number
  /** Sats taken off for a valid referral (0 when none) */
  discountSats?: number
  error?: string
  fieldErrors?: Record<string, string>
}

// Untyped: the generated DB types don't include pet_orders' newer columns, and
// select(PET_ORDER_COLUMNS) is a runtime string.
function adminClient(): any {
  return createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY })
}

function clientIp(): string {
  try {
    const h = headers()
    const forwarded = h.get("x-forwarded-for")
    return (forwarded && forwarded.split(",")[0].trim()) || h.get("x-real-ip") || "unknown"
  } catch {
    return "unknown"
  }
}

/** Per-instance limiter for cheap first-line throttling (the DB checks are the durable ones). */
function allowRequest(kind: string, maxRequests: number, windowMs: number): boolean {
  return checkRateLimit(`pet-order:${kind}:${hashClientIp(clientIp())}`, { maxRequests, windowMs }).allowed
}

/**
 * Flat US shipping for a destination, in US cents (converted to sats with the
 * device price when the order is created). Alaska and Hawaii cost more. No
 * delivery-day estimate: shipping timing stays non-committal.
 */
export async function calculateShippingCost(state: string, postalCode: string): Promise<{
  success: boolean
  shippingUsdCents?: number
  error?: string
}> {
  const shippingUsdCents = shippingUsdCentsFor(state)
  if (shippingUsdCents === null) {
    return { success: false, error: "Invalid US state. We currently only ship within the United States." }
  }
  return { success: true, shippingUsdCents }
}

/** The referral username for this order: the one sent with it, else the referral cookie */
function referralUsernameFor(params: CreateOrderParams): string | null {
  const sent = normalizeReferralUsername(params?.referral)
  if (sent) return sent
  try {
    return normalizeReferralUsername(cookies().get(REFERRAL_COOKIE)?.value)
  } catch {
    return null
  }
}

type PreparedOrder = {
  ship: NormalizedShipping
  referrer: Awaited<ReturnType<typeof findReferrer>>
  adminSupabase: any
  ipHash: string
  now: number
}

/**
 * The checks every new order goes through, whatever the payment method:
 * the shipping details, both rate limits (per instance, then durable by
 * email and by hashed IP), a state we ship to, and the referrer, looked up
 * in the database (a forged or unknown name gets no discount).
 */
async function prepareOrder(params: CreateOrderParams): Promise<{ ok: true; value: PreparedOrder } | { ok: false; result: CreateOrderResult }> {
  const validation = validatePetOrderShipping(params || ({} as CreateOrderParams))
  if (!validation.ok) {
    const first = Object.values(validation.errors)[0]
    return { ok: false, result: { success: false, error: first || "Please check your shipping details", fieldErrors: validation.errors as Record<string, string> } }
  }
  const ship = validation.value

  if (!allowRequest("create", 20, 3600_000)) {
    return { ok: false, result: { success: false, error: "Too many orders from this network. Please try again later." } }
  }

  if (shippingUsdCentsFor(ship.state) === null) {
    return { ok: false, result: { success: false, error: "Invalid US state. We currently only ship within the United States." } }
  }

  const adminSupabase = adminClient()

  // The referrer, checked against the database (a forged or unknown name gets no discount)
  const referralUsername = referralUsernameFor(params)
  const referrer = referralUsername ? await findReferrer(adminSupabase, referralUsername) : null

  const now = Date.now()
  const ipHash = hashClientIp(clientIp())

  // Durable rate limits: recent orders by email and by (hashed) IP, card and bitcoin alike.
  const hourAgo = new Date(now - 3600_000).toISOString()
  const [byEmail, byIp] = await Promise.all([
    adminSupabase.from("pet_orders").select("id").eq("email", ship.email).gte("created_at", hourAgo).limit(MAX_ORDERS_PER_EMAIL_PER_HOUR),
    adminSupabase.from("pet_orders").select("id").eq("client_ip_hash", ipHash).gte("created_at", hourAgo).limit(MAX_ORDERS_PER_IP_PER_HOUR),
  ])
  if (byEmail.error || byIp.error) {
    console.error("Failed to check order rate limits:", byEmail.error || byIp.error)
    return { ok: false, result: { success: false, error: "Failed to create order. Please try again." } }
  }
  if ((byEmail.data?.length ?? 0) >= MAX_ORDERS_PER_EMAIL_PER_HOUR || (byIp.data?.length ?? 0) >= MAX_ORDERS_PER_IP_PER_HOUR) {
    return { ok: false, result: { success: false, error: "Too many orders in the last hour. Please try again later or email support@ganamos.earth." } }
  }

  return { ok: true, value: { ship, referrer, adminSupabase, ipHash, now } }
}

/**
 * Create a new pet device order with Lightning invoice.
 * The price is decided here, never by the client: the bitcoin price in US
 * dollars, less the referral discount when the order names a valid referrer
 * (checked here), plus shipping, converted to sats at the live BTC/USD rate
 * (lib/pet-pricing.ts). No usable rate, no order.
 */
export async function createPetOrder(params: CreateOrderParams): Promise<CreateOrderResult> {
  try {
    const prepared = await prepareOrder(params)
    if (!prepared.ok) return prepared.result
    const { ship, referrer, adminSupabase, ipHash, now } = prepared.value

    // Dollars to sats at the live rate. A missing, stale or implausible rate
    // refuses the order: never a guessed price.
    const price = pricePetOrder({
      referred: !!referrer,
      state: ship.state,
      btcUsdRate: await orderBtcUsdRate(adminSupabase, now),
    })
    if (!price) {
      console.error("[pet-orders] No usable BTC/USD rate: order refused")
      return { success: false, error: PRICE_UNAVAILABLE_ERROR }
    }
    const dollars = (cents: number) => Number((cents / 100).toFixed(2))

    const orderNumber = generateOrderNumber()
    const accessToken = generateAccessToken()

    // Memo carries the order number only (no buyer details). Expiry is measured from
    // before the invoice is created, so ours is never later than the node's.
    const expiresAt = new Date(Date.now() + PET_INVOICE_EXPIRY_SECONDS * 1000)
    const invoiceResult: any = await createInvoice(price.totalSats, `SATOSHI-PET-ORDER: ${orderNumber}`)

    if (!invoiceResult.success) {
      console.error("Failed to create Lightning invoice:", invoiceResult.error)
      return { success: false, error: "Failed to create payment invoice. Please try again." }
    }

    const { data: order, error: orderError } = await adminSupabase
      .from("pet_orders")
      .insert({
        order_number: orderNumber,
        access_token: accessToken,
        client_ip_hash: ipHash,
        email: ship.email,
        full_name: ship.fullName,
        address_line1: ship.addressLine1,
        address_line2: ship.addressLine2,
        city: ship.city,
        state: ship.state,
        postal_code: ship.postalCode,
        country: 'US',
        device_price_sats: price.devicePriceSats,
        shipping_price_sats: price.shippingSats,
        total_price_sats: price.totalSats,
        price_usd_cents: price.devicePriceUsdCents,
        shipping_usd_cents: price.shippingUsdCents,
        device_price_usd: dollars(price.devicePriceUsdCents),
        shipping_price_usd: dollars(price.shippingUsdCents),
        total_price_usd: dollars(price.totalUsdCents),
        bitcoin_price_usd: price.btcUsdRate,
        payment_request: invoiceResult.paymentRequest,
        payment_hash: invoiceResult.rHash,
        invoice_expires_at: expiresAt.toISOString(),
        payment_status: 'pending',
        order_status: 'pending',
        is_preorder: false,
        referrer_id: referrer?.id ?? null,
        referral_discount_sats: price.referralDiscountSats,
        referral_reward_sats: price.referralRewardSats,
      })
      .select("order_number, access_token, total_price_sats")
      .single()

    if (orderError || !order) {
      console.error("Failed to store order:", orderError)
      return { success: false, error: "Failed to create order. Please try again." }
    }

    return {
      success: true,
      orderNumber: order.order_number,
      accessToken: order.access_token,
      totalSats: order.total_price_sats,
      totalUsdCents: price.totalUsdCents,
      discountSats: price.referralDiscountSats,
    }
  } catch (error) {
    console.error("Unexpected error creating pet order:", error)
    return { success: false, error: "An unexpected error occurred. Please try again." }
  }
}

const CARD_UNAVAILABLE_ERROR = "Card payment isn't available right now. Please pay with bitcoin."
const CARD_CHECKOUT_FAILED_ERROR = "We couldn't start card checkout. Please try again, or pay with bitcoin."

interface CreateCardCheckoutResult {
  success: boolean
  orderNumber?: string
  /** Stripe's hosted checkout page: the store sends the buyer there */
  checkoutUrl?: string
  totalUsdCents?: number
  error?: string
  fieldErrors?: Record<string, string>
}

/**
 * Create a card order and its Stripe Checkout Session; returns the session's
 * URL. Same checks as createPetOrder (prepareOrder). The price is decided
 * here, never by the client: the list price in US cents, less the friend
 * discount for a valid referrer, plus shipping (pricePetCardOrder). Refused
 * unless card checkout is enabled (lib/stripe.ts).
 *
 * The session is created first (idempotency key: the new order's id) and the
 * order is stored with it; the buyer only gets the URL once the order is
 * stored. If storing fails the session is expired, so nothing can be paid
 * without an order. Nothing is marked paid here: only the verified webhook
 * or a server-side lookup of the session does that.
 */
export async function createPetCardCheckout(params: CreateOrderParams): Promise<CreateCardCheckoutResult> {
  try {
    const stripe = getStripe()
    if (!cardCheckoutEnabled() || !stripe) return { success: false, error: CARD_UNAVAILABLE_ERROR }

    const prepared = await prepareOrder(params)
    if (!prepared.ok) return prepared.result
    const { ship, referrer, adminSupabase, ipHash, now } = prepared.value

    // The rate only sets the referrer's reward in sats; without one the card
    // order still goes ahead and the reward amount is set when it ships
    const price = pricePetCardOrder({
      referred: !!referrer,
      state: ship.state,
      btcUsdRate: await orderBtcUsdRate(adminSupabase, now),
    })
    if (!price) return { success: false, error: "Invalid US state. We currently only ship within the United States." }

    const orderId = randomUUID()
    const orderNumber = generateOrderNumber()
    const accessToken = generateAccessToken()
    const taxEnabled = stripeTaxEnabled()
    const address = {
      line1: ship.addressLine1,
      line2: ship.addressLine2,
      city: ship.city,
      state: ship.state,
      postalCode: ship.postalCode,
    }

    let session: { id: string; url: string | null; expires_at: number }
    try {
      // Stripe Tax needs the address up front: a customer with our checked address
      let customerId: string | null = null
      if (taxEnabled) {
        const customer = await stripe.customers.create(
          {
            email: ship.email,
            name: ship.fullName,
            address: { line1: address.line1, line2: address.line2 ?? undefined, city: address.city, state: address.state, postal_code: address.postalCode, country: "US" },
            shipping: {
              name: ship.fullName,
              address: { line1: address.line1, line2: address.line2 ?? undefined, city: address.city, state: address.state, postal_code: address.postalCode, country: "US" },
            },
            metadata: { order_id: orderId, order_number: orderNumber },
          },
          { idempotencyKey: `pet-order-customer-${orderId}` }
        )
        customerId = customer.id
      }
      session = await stripe.checkout.sessions.create(
        buildCheckoutSessionParams({
          orderId,
          orderNumber,
          accessToken,
          email: ship.email,
          fullName: ship.fullName,
          address,
          devicePriceUsdCents: price.devicePriceUsdCents,
          shippingUsdCents: price.shippingUsdCents,
          referred: !!referrer,
          taxEnabled,
          customerId,
          now: new Date(now),
        }),
        { idempotencyKey: `pet-order-${orderId}` }
      )
    } catch (e) {
      console.error("[pet-orders] Stripe Checkout Session failed:", e instanceof Error ? e.message : e)
      return { success: false, error: CARD_CHECKOUT_FAILED_ERROR }
    }
    if (!session?.id || typeof session.url !== "string" || !session.url.startsWith("https://")) {
      console.error("[pet-orders] Stripe returned a session without a usable URL")
      return { success: false, error: CARD_CHECKOUT_FAILED_ERROR }
    }

    const dollars = (cents: number) => Number((cents / 100).toFixed(2))
    const { error: orderError } = await adminSupabase
      .from("pet_orders")
      .insert({
        id: orderId,
        order_number: orderNumber,
        access_token: accessToken,
        client_ip_hash: ipHash,
        email: ship.email,
        full_name: ship.fullName,
        address_line1: ship.addressLine1,
        address_line2: ship.addressLine2,
        city: ship.city,
        state: ship.state,
        postal_code: ship.postalCode,
        country: "US",
        payment_method: "card",
        // Not priced in sats (the database requires 0 for card orders)
        device_price_sats: 0,
        shipping_price_sats: 0,
        total_price_sats: 0,
        referral_discount_sats: 0,
        price_usd_cents: price.devicePriceUsdCents,
        shipping_usd_cents: price.shippingUsdCents,
        referral_discount_usd_cents: price.referralDiscountUsdCents,
        device_price_usd: dollars(price.devicePriceUsdCents),
        shipping_price_usd: dollars(price.shippingUsdCents),
        total_price_usd: dollars(price.totalUsdCents),
        bitcoin_price_usd: price.btcUsdRate,
        stripe_checkout_session_id: session.id,
        invoice_expires_at: new Date(session.expires_at * 1000).toISOString(),
        payment_status: "pending",
        order_status: "pending",
        is_preorder: false,
        referrer_id: referrer?.id ?? null,
        referral_reward_sats: price.referralRewardSats,
      })
    if (orderError) {
      console.error("Failed to store card order:", orderError)
      // Nothing may be paid without an order: close the session (best effort)
      await stripe.checkout.sessions.expire(session.id).catch((e: unknown) =>
        console.error(`[pet-orders] ALERT: could not expire session ${session.id} for an unstored order:`, e instanceof Error ? e.message : e)
      )
      return { success: false, error: "Failed to create order. Please try again." }
    }

    return { success: true, orderNumber, checkoutUrl: session.url, totalUsdCents: price.totalUsdCents }
  } catch (error) {
    console.error("Unexpected error creating card checkout:", error)
    return { success: false, error: "An unexpected error occurred. Please try again." }
  }
}

/**
 * The order page while a card payment is being confirmed: requires the
 * order's access token. Looks the session up in Stripe (server-side) and
 * records it with the same checks as the webhook. Returns no buyer details.
 * `processing`: a bank payment is clearing (days, not seconds), so the page
 * stops checking and shows that state; `expired` covers every other final
 * unpaid state (expired, failed).
 */
export async function checkPetCardPayment(orderNumber: string, accessToken: string): Promise<{
  success: boolean
  paid?: boolean
  processing?: boolean
  expired?: boolean
  error?: string
}> {
  try {
    if (!allowRequest("card-poll", 30, 60_000)) return { success: false, error: "Too many requests" }
    const normalized = String(orderNumber || "").trim().toUpperCase()
    if (!ORDER_NUMBER_REGEX.test(normalized)) return { success: false, error: "Order not found" }
    const adminSupabase = adminClient()
    const { data: order, error } = await adminSupabase.from("pet_orders").select(PET_ORDER_COLUMNS).eq("order_number", normalized).single()
    if (error || !order || !accessTokenMatches(accessToken, order.access_token) || orderPaymentMethod(order) !== "card") {
      return { success: false, error: "Order not found" }
    }
    if (order.payment_status === "paid") return { success: true, paid: true }
    if (order.payment_status === "processing") return { success: true, paid: false, processing: true }
    if (order.payment_status !== "pending") return { success: true, paid: false, expired: true }
    const stripe = getStripe()
    if (!stripe) return { success: true, paid: false }
    const result = await syncCardOrderFromStripe(adminSupabase, stripe, order)
    if (result.status === "paid") return { success: true, paid: true }
    if (result.status === "processing") return { success: true, paid: false, processing: true }
    if (result.status === "expired" || result.status === "failed") return { success: true, paid: false, expired: true }
    return { success: true, paid: false }
  } catch (error) {
    console.error("Error checking card payment:", error instanceof Error ? error.message : error)
    return { success: false, error: "Failed to check payment status" }
  }
}

/**
 * Check payment status for an order (browser poll). Same code path as the
 * reconcile cron (syncPetOrderPayment). Returns no buyer details.
 */
export async function checkOrderPaymentStatus(paymentHash: string): Promise<{
  success: boolean
  paid?: boolean
  expired?: boolean
  orderNumber?: string
  error?: string
}> {
  try {
    if (typeof paymentHash !== "string" || !/^[0-9a-f]{64}$/i.test(paymentHash)) {
      return { success: false, error: "Order not found" }
    }
    if (!allowRequest("poll", 60, 60_000)) {
      return { success: false, error: "Too many requests" }
    }

    const adminSupabase = adminClient()
    const { data: order, error: orderError } = await adminSupabase
      .from("pet_orders")
      .select(PET_ORDER_COLUMNS)
      .eq("payment_hash", paymentHash)
      .single()

    if (orderError || !order) {
      return { success: false, error: "Order not found" }
    }

    const result = await syncPetOrderPayment(adminSupabase, order)
    if (result.status === "error") {
      return { success: false, error: result.error }
    }
    return {
      success: true,
      paid: result.status === "paid",
      expired: result.status === "expired",
      orderNumber: order.order_number,
    }
  } catch (error) {
    console.error("Error checking order payment status:", error)
    return { success: false, error: "An unexpected error occurred" }
  }
}

export interface PublicOrderView {
  orderNumber: string
  /** "lightning" or "card" */
  paymentMethod: "lightning" | "card"
  paymentStatus: string
  orderStatus: string
  totalPriceSats: number
  /** Device + shipping in US cents; null for orders priced in sats (before USD pricing) */
  totalUsdCents: number | null
  createdAt: string
  city: string
  state: string
  maskedEmail: string
}

export interface FullOrderView extends PublicOrderView {
  email: string
  fullName: string
  devicePriceSats: number
  shippingPriceSats: number
  /** Friend discount from a referral link (0 when none) */
  referralDiscountSats: number
  /** US cents (null for orders priced in sats) */
  devicePriceUsdCents: number | null
  shippingUsdCents: number | null
  /** Card orders: the friend discount and sales tax in US cents */
  referralDiscountUsdCents: number
  taxUsdCents: number | null
  /** Card orders: refunded in US cents (null when none) */
  refundedUsdCents: number | null
  shippingAddress: {
    line1: string
    line2?: string
    city: string
    state: string
    postalCode: string
  }
  trackingNumber: string | null
  /** e.g. "USPS" (null when no tracking number) */
  trackingCarrier: string | null
  /** The carrier's tracking page, when there's a number and a known carrier */
  trackingUrl: string | null
  shippedAt: string | null
  /** Only while the order is unpaid */
  paymentRequest: string | null
  paymentHash: string | null
  invoiceExpiresAt: string | null
}

/**
 * Get order details by order number. Without the order's access token this
 * returns only non-identifying fields; with it (`?t=` from the checkout
 * redirect or the confirmation email), the full order.
 */
export async function getOrderByNumber(orderNumber: string, accessToken?: string | null): Promise<{
  success: boolean
  hasAccess?: boolean
  order?: PublicOrderView | FullOrderView
  error?: string
}> {
  try {
    if (!allowRequest("lookup", 30, 60_000)) {
      return { success: false, error: "Too many requests. Please wait a minute and try again." }
    }
    const normalized = String(orderNumber || "").trim().toUpperCase()
    if (!ORDER_NUMBER_REGEX.test(normalized)) {
      return { success: false, error: "Order not found" }
    }

    const { data: order, error } = await adminClient()
      .from("pet_orders")
      .select(PET_ORDER_COLUMNS)
      .eq("order_number", normalized)
      .single()

    if (error || !order) {
      return { success: false, error: "Order not found" }
    }

    const publicView: PublicOrderView = {
      orderNumber: order.order_number,
      paymentMethod: orderPaymentMethod(order),
      paymentStatus: order.payment_status,
      orderStatus: order.order_status,
      totalPriceSats: order.total_price_sats,
      totalUsdCents: orderTotalUsdCents(order),
      createdAt: order.created_at,
      city: order.city,
      state: order.state,
      maskedEmail: maskEmail(order.email || ""),
    }

    if (!accessTokenMatches(accessToken, order.access_token)) {
      return { success: true, hasAccess: false, order: publicView }
    }

    const unpaid = order.payment_status === "pending" || order.payment_status === "expired"
    const full: FullOrderView = {
      ...publicView,
      email: order.email,
      fullName: order.full_name,
      devicePriceSats: order.device_price_sats,
      shippingPriceSats: order.shipping_price_sats,
      referralDiscountSats: Number(order.referral_discount_sats) || 0,
      devicePriceUsdCents: order.price_usd_cents ?? null,
      shippingUsdCents: order.shipping_usd_cents ?? null,
      referralDiscountUsdCents: Number(order.referral_discount_usd_cents) || 0,
      taxUsdCents: order.tax_usd_cents ?? null,
      refundedUsdCents: order.refunded_usd_cents ?? null,
      shippingAddress: {
        line1: order.address_line1,
        line2: order.address_line2 || undefined,
        city: order.city,
        state: order.state,
        postalCode: order.postal_code,
      },
      trackingNumber: order.tracking_number ?? null,
      trackingCarrier: order.tracking_number ? order.tracking_carrier ?? null : null,
      trackingUrl: trackingUrl(order.tracking_carrier, order.tracking_number),
      shippedAt: order.shipped_at ?? null,
      paymentRequest: unpaid ? order.payment_request : null,
      paymentHash: unpaid ? order.payment_hash : null,
      invoiceExpiresAt: unpaid ? invoiceExpiresAt(order).toISOString() : null,
    }
    return { success: true, hasAccess: true, order: full }
  } catch (error) {
    console.error("Error fetching order:", error)
    return { success: false, error: "An unexpected error occurred" }
  }
}

/**
 * Replace the expired invoice of an unpaid order with a new one for the same
 * amount. Requires the order's access token. Checks the old invoice with the
 * node first: if it was paid after all, records the payment instead.
 */
export async function renewPetOrderInvoice(orderNumber: string, accessToken: string): Promise<{
  success: boolean
  paid?: boolean
  paymentRequest?: string
  paymentHash?: string
  invoiceExpiresAt?: string
  error?: string
}> {
  try {
    if (!allowRequest("renew", 10, 3600_000)) {
      return { success: false, error: "Too many requests. Please try again later." }
    }
    const normalized = String(orderNumber || "").trim().toUpperCase()
    if (!ORDER_NUMBER_REGEX.test(normalized)) return { success: false, error: "Order not found" }

    const adminSupabase = adminClient()
    const { data: order, error } = await adminSupabase
      .from("pet_orders")
      .select(PET_ORDER_COLUMNS)
      .eq("order_number", normalized)
      .single()

    if (error || !order || !accessTokenMatches(accessToken, order.access_token)) {
      return { success: false, error: "Order not found" }
    }
    if (order.payment_status === "paid") return { success: true, paid: true }
    if (orderPaymentMethod(order) !== "lightning") return { success: false, error: "This order is paid by card." }
    if (order.order_status === "cancelled") {
      return { success: false, error: "This order was cancelled. Please contact support@ganamos.earth." }
    }
    if (order.payment_status !== "pending" && order.payment_status !== "expired") {
      return { success: false, error: "This order can't be paid. Please contact support@ganamos.earth." }
    }
    if (!order.payment_hash) return { success: false, error: "Order has no invoice" }

    const inv: any = await checkInvoice(order.payment_hash)
    if (!inv.success) return { success: false, error: "Failed to check payment status. Please try again." }
    if (inv.settled === true || inv.state === "SETTLED") {
      // Same underpayment rule as syncPetOrderPayment
      const paid = amountPaidSats(inv)
      if (paid !== null && paid < Number(order.total_price_sats)) {
        console.error(`[pet-orders] Invoice for ${order.order_number} settled for ${paid} sats, expected ${order.total_price_sats}`)
        return { success: false, error: "Payment amount mismatch" }
      }
      const result = await markPetOrderPaid(adminSupabase, order, { method: "lightning", sats: paid })
      return result.status === "paid" ? { success: true, paid: true } : { success: false, error: "Failed to record payment" }
    }
    if (!isInvoiceDead(inv, invoiceExpiresAt(order), new Date())) {
      return { success: false, error: "The current invoice hasn't expired yet. Please wait a moment and try again." }
    }

    const expiresAt = new Date(Date.now() + PET_INVOICE_EXPIRY_SECONDS * 1000)
    const invoiceResult: any = await createInvoice(order.total_price_sats, `SATOSHI-PET-ORDER: ${order.order_number}`)
    if (!invoiceResult.success) {
      console.error("Failed to create renewal invoice:", invoiceResult.error)
      return { success: false, error: "Failed to create payment invoice. Please try again." }
    }

    const { data: updated, error: updateError } = await adminSupabase
      .from("pet_orders")
      .update({
        payment_request: invoiceResult.paymentRequest,
        payment_hash: invoiceResult.rHash,
        invoice_expires_at: expiresAt.toISOString(),
        payment_status: "pending",
      })
      .eq("id", order.id)
      .eq("payment_hash", order.payment_hash)
      .in("payment_status", ["pending", "expired"])
      .select("payment_request, payment_hash, invoice_expires_at")

    if (updateError || !updated || updated.length === 0) {
      // Changed concurrently (paid, or renewed in another tab): the caller reloads the order.
      return { success: false, error: "This order was updated. Please reload the page." }
    }

    return {
      success: true,
      paid: false,
      paymentRequest: updated[0].payment_request,
      paymentHash: updated[0].payment_hash,
      invoiceExpiresAt: updated[0].invoice_expires_at,
    }
  } catch (error) {
    console.error("Error renewing pet order invoice:", error)
    return { success: false, error: "An unexpected error occurred" }
  }
}
