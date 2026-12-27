/**
 * Satoshi Pet order pricing: dollars in, sats out.
 *
 * Prices are set in US cents (lib/pet-order-constants.ts) and charged in
 * bitcoin at the live BTC/USD rate: the cached price in bitcoin_prices, which
 * the update-bitcoin-price cron refreshes every 30 minutes (the same source
 * the order action has always recorded). The server prices every order;
 * nothing here takes an amount from the browser.
 *
 * The bitcoin price is charged in round sats: the device and the shipping
 * are each rounded to the nearest 1,000 sats (half up; shipping at least
 * 1,000), so the number on the page is the number on the invoice. The
 * referrer's reward is not rounded: it is exactly $3 at the rate.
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
 * rate sets what a buyer pays. Every reward priced in this range fits the
 * SQL payout's range (MIN/MAX_REFERRAL_REWARD_SATS): the $3 reward is 30,000
 * sats at $10,000 and 600 sats at $500,000.
 */
export const MIN_ORDER_BTC_USD_RATE = 10_000
export const MAX_ORDER_BTC_USD_RATE = 500_000
/** The cron refreshes every 30 minutes; a rate older than this refuses the order */
export const MAX_ORDER_RATE_AGE_MS = 2 * 60 * 60 * 1000

/**
 * Same range the SQL payout accepts for a stored referral reward
 * (20261227020000_referral_reward_min.sql). The max stays at 50,000 so
 * orders that were promised the old $5 reward still pay.
 */
export const MIN_REFERRAL_REWARD_SATS = 500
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

/** Bitcoin prices are charged in steps of this many sats */
export const SATS_PRICE_STEP = 1_000

/** The rate an order is priced at: the BTC/USD rate rounded to cents */
export function orderRate(btcUsdRate: number): number {
  return Math.round(btcUsdRate * 100) / 100
}

/**
 * US cents to sats at a BTC/USD rate, rounded to the nearest 1,000 sats
 * (exactly x,500 rounds up), and never less than 1,000. Rounded once, from
 * the exact amount, not from an already rounded sat count. What an order in
 * bitcoin is charged; the store shows the same numbers.
 */
export function usdCentsToRoundSats(cents: number, btcUsdRate: number): number {
  if (!Number.isInteger(cents) || cents < 0) throw new Error("usdCentsToRoundSats: cents must be a non-negative integer")
  if (!(btcUsdRate > 0) || !Number.isFinite(btcUsdRate)) throw new Error("usdCentsToRoundSats: bad rate")
  // sats / 1,000 = cents * 1e6 / rate / 1e3 = cents * 1e3 / rate
  const steps = Math.floor((cents * (SATS_PER_BTC / 100 / SATS_PRICE_STEP)) / btcUsdRate + 0.5)
  return Math.max(SATS_PRICE_STEP, steps * SATS_PRICE_STEP)
}

/**
 * The bitcoin device price in round sats at a (raw) BTC/USD rate, as the
 * order will be charged; null when the rate isn't usable. For display: the
 * order itself is priced by pricePetOrder on the server.
 */
export function petBitcoinPriceSats(referred: boolean, btcUsdRate: number | null | undefined): number | null {
  if (btcUsdRate == null || !isSaneBtcUsdRate(btcUsdRate)) return null
  return usdCentsToRoundSats(petDevicePriceUsdCents(referred), orderRate(btcUsdRate))
}

/** Shipping in round sats at a (raw) BTC/USD rate; null when the rate isn't usable. For display. */
export function shippingRoundSats(shippingUsdCents: number, btcUsdRate: number | null | undefined): number | null {
  if (btcUsdRate == null || !isSaneBtcUsdRate(btcUsdRate)) return null
  return usdCentsToRoundSats(shippingUsdCents, orderRate(btcUsdRate))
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
  /** The device price in round sats (nearest 1,000): what is charged */
  devicePriceSats: number
  /** Shipping in round sats (nearest 1,000, at least 1,000) */
  shippingSats: number
  /** device + shipping, so the line items add up to the invoice */
  totalSats: number
  /** The friend discount in sats: the regular round sats price less the friend one (0 when not referred) */
  referralDiscountSats: number
  /** The referrer's reward in sats ($3 at this rate); null when not referred */
  referralRewardSats: number | null
}

/**
 * Price an order. Returns null when the rate isn't usable (the caller refuses
 * the order) or the state isn't one we ship to.
 */
export function pricePetOrder(opts: { referred: boolean; state: string; btcUsdRate: number | null | undefined }): PetOrderPrice | null {
  if (opts.btcUsdRate == null || !isSaneBtcUsdRate(opts.btcUsdRate)) return null
  const rate = orderRate(opts.btcUsdRate)
  const shippingUsdCents = shippingUsdCentsFor(opts.state)
  if (shippingUsdCents === null) return null

  const devicePriceUsdCents = petDevicePriceUsdCents(opts.referred)
  const devicePriceSats = usdCentsToRoundSats(devicePriceUsdCents, rate)
  const shippingSats = usdCentsToRoundSats(shippingUsdCents, rate)
  return {
    btcUsdRate: rate,
    listPriceUsdCents: PET_LIST_PRICE_USD_CENTS,
    devicePriceUsdCents,
    shippingUsdCents,
    totalUsdCents: devicePriceUsdCents + shippingUsdCents,
    devicePriceSats,
    shippingSats,
    totalSats: devicePriceSats + shippingSats,
    // What the strike-through shows: the regular round price less the friend one
    referralDiscountSats: opts.referred ? usdCentsToRoundSats(petDevicePriceUsdCents(false), rate) - devicePriceSats : 0,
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
   * The referrer's reward in sats ($3 at this rate); null when not referred,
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
  const rate = opts.btcUsdRate != null && isSaneBtcUsdRate(opts.btcUsdRate) ? orderRate(opts.btcUsdRate) : null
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
 * Price feed sanity checks (the feed is one source, so one bad reading must
 * not set a price). At pricing time the newest reading must also agree with
 * the readings before it:
 *   - it must be within ORDER_RATE_MAX_JUMP (10%) of the median of the
 *     readings from the ORDER_RATE_JUMP_WINDOW_MS (6 hours) before it;
 *   - with fewer than 2 readings in that window, it must be within 10% of the
 *     one reading before it (and with no reading before it, it is refused).
 * A refusal refuses the order with PRICE_UNAVAILABLE_ERROR, as a missing rate
 * does. A genuine move of 10% or more is refused too, but only for a while:
 * as new readings arrive the median catches up, so within about 6 hours (the
 * window) orders are priced again without anyone stepping in.
 * The update-bitcoin-price cron also refuses to store a reading outside the
 * sane range or more than INGEST_MAX_JUMP (25%) from the median of the
 * readings stored in the last 6 hours (checkIncomingBtcUsdPrice).
 */
export const ORDER_RATE_JUMP_WINDOW_MS = 6 * 60 * 60 * 1000
export const ORDER_RATE_MAX_JUMP = 0.1
export const ORDER_RATE_MIN_EARLIER_READINGS = 2
/** Readings read at pricing time: 6 hours at one per 30 minutes is 12, plus room for extra runs */
const ORDER_RATE_READINGS_LIMIT = 48

export const INGEST_MAX_JUMP = 0.25
/**
 * The cron compares a new price with the median of the readings stored in
 * this window (with fewer than INGEST_MIN_MEDIAN_READINGS of them, with the
 * newest one). A median, so one accepted outlier can't become the baseline
 * and block the correct price after it. With no reading in the window the
 * price is stored: otherwise a genuine move of 25% or more while the feed
 * was down (or held back by this check) would block the feed for good.
 * Orders are protected anyway: the pricing-time check wants readings that
 * agree.
 */
export const INGEST_COMPARE_WINDOW_MS = 6 * 60 * 60 * 1000
export const INGEST_MIN_MEDIAN_READINGS = 3

/** |a - b| / b */
export function relativeDifference(a: number, b: number): number {
  return Math.abs(a - b) / b
}

export function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b)
  const mid = Math.floor(v.length / 2)
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2
}

function toPrice(p: unknown): number {
  return typeof p === "number" ? p : parseFloat(String(p))
}

export type OrderRateCheck =
  | { ok: true; rate: number }
  | {
      ok: false
      /**
       * unavailable: no reading or a query error; implausible: outside the
       * sane range; stale: too old (or in the future); unconfirmed: the only
       * reading there is; jump: too far from the readings before it
       */
      reason: "unavailable" | "implausible" | "stale" | "unconfirmed" | "jump"
      newest?: number
      /** For a jump: the median (or the one reading) it was compared with */
      reference?: number
      /** For a jump: how many earlier readings were in the window */
      earlierCount?: number
    }

/**
 * The latest cached BTC/USD rate with the reason when there is no usable one:
 * missing, older than MAX_ORDER_RATE_AGE_MS, outside the sane range, or
 * failing the jump check above.
 */
export async function checkOrderBtcUsdRate(db: any, now: number = Date.now()): Promise<OrderRateCheck> {
  try {
    const { data, error } = await db
      .from("bitcoin_prices")
      .select("price, created_at")
      .eq("currency", "USD")
      .order("created_at", { ascending: false })
      .limit(ORDER_RATE_READINGS_LIMIT)
    if (error || !Array.isArray(data) || !data.length) return { ok: false, reason: "unavailable" }
    const rows = data as Array<{ price: string | number; created_at: string }>
    const price = toPrice(rows[0].price)
    if (!isSaneBtcUsdRate(price)) return { ok: false, reason: "implausible" }
    const at = new Date(rows[0].created_at).getTime()
    if (!Number.isFinite(at) || now - at > MAX_ORDER_RATE_AGE_MS || at - now > 5 * 60 * 1000) return { ok: false, reason: "stale", newest: price }

    // The readings from the 6 hours before the newest one (not the newest)
    const earlier = rows
      .slice(1)
      .filter((r) => {
        const t = new Date(r.created_at).getTime()
        return Number.isFinite(t) && t <= at && at - t <= ORDER_RATE_JUMP_WINDOW_MS
      })
      .map((r) => toPrice(r.price))
      .filter(isSaneBtcUsdRate)

    if (earlier.length >= ORDER_RATE_MIN_EARLIER_READINGS) {
      const reference = median(earlier)
      if (relativeDifference(price, reference) > ORDER_RATE_MAX_JUMP) {
        return { ok: false, reason: "jump", newest: price, reference, earlierCount: earlier.length }
      }
      return { ok: true, rate: price }
    }

    // Too few readings in the window: the last two readings must agree
    if (rows.length < 2) return { ok: false, reason: "unconfirmed", newest: price, earlierCount: 0 }
    const previous = toPrice(rows[1].price)
    if (!isSaneBtcUsdRate(previous) || relativeDifference(price, previous) > ORDER_RATE_MAX_JUMP) {
      return { ok: false, reason: "jump", newest: price, reference: Number.isFinite(previous) ? previous : undefined, earlierCount: earlier.length }
    }
    return { ok: true, rate: price }
  } catch {
    return { ok: false, reason: "unavailable" }
  }
}

/**
 * The latest cached BTC/USD rate, or null when there is none, it is older
 * than MAX_ORDER_RATE_AGE_MS, it is outside the sane range, or it fails the
 * jump check (checkOrderBtcUsdRate). Server code pricing an order uses
 * orderBtcUsdRate (lib/pet-order-rate.ts), which also emails the admin when a
 * jump refuses it.
 */
export async function latestOrderBtcUsdRate(db: any, now: number = Date.now()): Promise<number | null> {
  const check = await checkOrderBtcUsdRate(db, now)
  return check.ok ? check.rate : null
}

export type IncomingPriceCheck =
  | { ok: true }
  | { ok: false; reason: "non_finite" | "out_of_range" | "jump"; reference?: number; referenceCount?: number; change?: number }

/**
 * Whether the update-bitcoin-price cron may store a fetched price: finite,
 * within the sane range, and within INGEST_MAX_JUMP (25%) of the median of
 * the stored readings from the last INGEST_COMPARE_WINDOW_MS (sane ones
 * only). With fewer than INGEST_MIN_MEDIAN_READINGS such readings it is
 * compared with the newest of them; with none, it is stored.
 */
export function checkIncomingBtcUsdPrice(
  price: unknown,
  recent: Array<{ price: string | number; created_at: string }> | null | undefined,
  now: number = Date.now()
): IncomingPriceCheck {
  if (typeof price !== "number" || !Number.isFinite(price)) return { ok: false, reason: "non_finite" }
  if (!isSaneBtcUsdRate(price)) return { ok: false, reason: "out_of_range" }
  const inWindow = (recent ?? [])
    .map((r) => ({ price: toPrice(r.price), at: new Date(r.created_at).getTime() }))
    .filter((r) => isSaneBtcUsdRate(r.price) && Number.isFinite(r.at) && now - r.at <= INGEST_COMPARE_WINDOW_MS)
    .sort((x, y) => y.at - x.at)
  if (!inWindow.length) return { ok: true }
  const reference = inWindow.length >= INGEST_MIN_MEDIAN_READINGS ? median(inWindow.map((r) => r.price)) : inWindow[0].price
  const change = relativeDifference(price, reference)
  if (change > INGEST_MAX_JUMP) return { ok: false, reason: "jump", reference, referenceCount: inWindow.length, change }
  return { ok: true }
}
