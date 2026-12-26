/**
 * Satoshi Pet order pricing: dollars in, sats out.
 *
 * Prices are set in US cents (lib/pet-order-constants.ts) and charged in
 * bitcoin at the live BTC/USD rate: the cached price in bitcoin_prices, which
 * the update-bitcoin-price cron refreshes every 30 minutes (the same source
 * the order action has always recorded). The server prices every order;
 * nothing here takes an amount from the browser.
 *
 * No rate, no order: a missing, stale or implausible rate refuses the order.
 * There is no fallback price.
 */
import {
  PET_LIST_PRICE_USD_CENTS,
  REFERRAL_DISCOUNT_USD_CENTS,
  REFERRAL_REWARD_USD_CENTS,
  SHIPPING_US_USD_CENTS,
  SHIPPING_AK_HI_USD_CENTS,
  VALID_US_STATES,
  petCardDevicePriceUsdCents,
  petDevicePriceUsdCents,
} from "@/lib/pet-order-constants"

const SATS_PER_BTC = 100_000_000

/**
 * A rate outside this range is treated as bad data and no order is priced.
 * Tighter than the chores fallback range (lib/inbound/chores.ts): here a bad
 * rate sets what a buyer pays. The bounds match the SQL payout's sane range
 * for the $5 referral reward (1,000 to 50,000 sats, 20261225040000_usd_pricing.sql):
 * $5 is 50,000 sats at $10,000 and 1,000 sats at $500,000.
 */
export const MIN_ORDER_BTC_USD_RATE = 10_000
export const MAX_ORDER_BTC_USD_RATE = 500_000
/** The cron refreshes every 30 minutes; a rate older than this refuses the order */
export const MAX_ORDER_RATE_AGE_MS = 2 * 60 * 60 * 1000

/** Same range the SQL payout accepts for a stored referral reward */
export const MIN_REFERRAL_REWARD_SATS = 1_000
export const MAX_REFERRAL_REWARD_SATS = 50_000

export const PRICE_UNAVAILABLE_ERROR =
  "We can't get a current bitcoin price right now, so we can't price your order. Please try again in a few minutes."

export function isSaneBtcUsdRate(rate: unknown): rate is number {
  return typeof rate === "number" && Number.isFinite(rate) && rate >= MIN_ORDER_BTC_USD_RATE && rate <= MAX_ORDER_BTC_USD_RATE
}

/** US cents to sats at a BTC/USD rate, rounded to the nearest sat */
export function usdCentsToSats(cents: number, btcUsdRate: number): number {
  if (!Number.isInteger(cents) || cents < 0) throw new Error("usdCentsToSats: cents must be a non-negative integer")
  if (!(btcUsdRate > 0) || !Number.isFinite(btcUsdRate)) throw new Error("usdCentsToSats: bad rate")
  // cents / 100 dollars / rate BTC * 1e8 sats = cents * 1e6 / rate
  return Math.round((cents * (SATS_PER_BTC / 100)) / btcUsdRate)
}

/** Flat shipping in US cents for a US state, or null when we don't ship there */
export function shippingUsdCentsFor(state: string): number | null {
  const s = String(state || "").toUpperCase()
  if (!VALID_US_STATES.includes(s)) return null
  return s === "AK" || s === "HI" ? SHIPPING_AK_HI_USD_CENTS : SHIPPING_US_USD_CENTS
}

export interface PetOrderPrice {
  /** The rate used, rounded to cents (as stored in pet_orders.bitcoin_price_usd) */
  btcUsdRate: number
  listPriceUsdCents: number
  devicePriceUsdCents: number
  shippingUsdCents: number
  totalUsdCents: number
  devicePriceSats: number
  shippingSats: number
  /** device + shipping, so the line items add up to the invoice */
  totalSats: number
  /** The friend discount in sats (0 when not referred) */
  referralDiscountSats: number
  /** The referrer's reward in sats ($5 at this rate); null when not referred */
  referralRewardSats: number | null
}

/**
 * Price an order. Returns null when the rate isn't usable (the caller refuses
 * the order) or the state isn't one we ship to.
 */
export function pricePetOrder(opts: { referred: boolean; state: string; btcUsdRate: number | null | undefined }): PetOrderPrice | null {
  if (opts.btcUsdRate == null || !isSaneBtcUsdRate(opts.btcUsdRate)) return null
  const rate = Math.round(opts.btcUsdRate * 100) / 100
  const shippingUsdCents = shippingUsdCentsFor(opts.state)
  if (shippingUsdCents === null) return null

  const devicePriceUsdCents = petDevicePriceUsdCents(opts.referred)
  const devicePriceSats = usdCentsToSats(devicePriceUsdCents, rate)
  const shippingSats = usdCentsToSats(shippingUsdCents, rate)
  return {
    btcUsdRate: rate,
    listPriceUsdCents: PET_LIST_PRICE_USD_CENTS,
    devicePriceUsdCents,
    shippingUsdCents,
    totalUsdCents: devicePriceUsdCents + shippingUsdCents,
    devicePriceSats,
    shippingSats,
    totalSats: devicePriceSats + shippingSats,
    referralDiscountSats: opts.referred ? usdCentsToSats(REFERRAL_DISCOUNT_USD_CENTS, rate) : 0,
    referralRewardSats: opts.referred ? usdCentsToSats(REFERRAL_REWARD_USD_CENTS, rate) : null,
  }
}

export interface PetCardOrderPrice {
  devicePriceUsdCents: number
  shippingUsdCents: number
  totalUsdCents: number
  /** The friend discount in US cents (0 when not referred) */
  referralDiscountUsdCents: number
  /** The rate used for the reward, rounded to cents; null when no usable rate */
  btcUsdRate: number | null
  /**
   * The referrer's reward in sats ($5 at this rate); null when not referred,
   * or when there is no usable rate (it is then set at the rate when the
   * order ships: lib/referrals.ts)
   */
  referralRewardSats: number | null
}

/**
 * Price a card order: the list price in US cents, less the friend discount
 * for a referred order, plus shipping. The rate only sets the referrer's
 * reward in sats; a card order is priced without it. Null when we don't ship
 * to the state.
 */
export function pricePetCardOrder(opts: { referred: boolean; state: string; btcUsdRate: number | null | undefined }): PetCardOrderPrice | null {
  const shippingUsdCents = shippingUsdCentsFor(opts.state)
  if (shippingUsdCents === null) return null
  const devicePriceUsdCents = petCardDevicePriceUsdCents(opts.referred)
  const rate = opts.btcUsdRate != null && isSaneBtcUsdRate(opts.btcUsdRate) ? Math.round(opts.btcUsdRate * 100) / 100 : null
  return {
    devicePriceUsdCents,
    shippingUsdCents,
    totalUsdCents: devicePriceUsdCents + shippingUsdCents,
    referralDiscountUsdCents: opts.referred ? REFERRAL_DISCOUNT_USD_CENTS : 0,
    btcUsdRate: rate,
    referralRewardSats: opts.referred && rate !== null ? usdCentsToSats(REFERRAL_REWARD_USD_CENTS, rate) : null,
  }
}

/**
 * The latest cached BTC/USD rate, or null when there is none, it is older
 * than MAX_ORDER_RATE_AGE_MS, or it is outside the sane range.
 */
export async function latestOrderBtcUsdRate(db: any, now: number = Date.now()): Promise<number | null> {
  try {
    const { data, error } = await db
      .from("bitcoin_prices")
      .select("price, created_at")
      .eq("currency", "USD")
      .order("created_at", { ascending: false })
      .limit(1)
    if (error || !Array.isArray(data) || !data.length) return null
    const row = data[0] as { price: string | number; created_at: string }
    const price = typeof row.price === "number" ? row.price : parseFloat(String(row.price))
    if (!isSaneBtcUsdRate(price)) return null
    const at = new Date(row.created_at).getTime()
    if (!Number.isFinite(at) || now - at > MAX_ORDER_RATE_AGE_MS || at - now > 5 * 60 * 1000) return null
    return price
  } catch {
    return null
  }
}
