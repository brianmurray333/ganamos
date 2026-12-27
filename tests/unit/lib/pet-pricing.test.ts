import { describe, it, expect } from 'vitest'
import {
  usdCentsToSats,
  usdCentsToRoundSats,
  petBitcoinPriceSats,
  shippingRoundSats,
  pricePetOrder,
  shippingUsdCentsFor,
  isSaneBtcUsdRate,
  latestOrderBtcUsdRate,
  checkOrderBtcUsdRate,
  checkIncomingBtcUsdPrice,
  median,
  ORDER_RATE_JUMP_WINDOW_MS,
  INGEST_COMPARE_WINDOW_MS,
  MAX_ORDER_RATE_AGE_MS,
  MIN_REFERRAL_REWARD_SATS,
  MAX_REFERRAL_REWARD_SATS,
  MIN_ORDER_BTC_USD_RATE,
  MAX_ORDER_BTC_USD_RATE,
} from '@/lib/pet-pricing'
import {
  PET_LIST_PRICE_USD_CENTS,
  BITCOIN_PRICE_USD_CENTS,
  BITCOIN_DISCOUNT_USD_CENTS,
  REFERRAL_DISCOUNT_USD_CENTS,
  REFERRAL_REWARD_USD_CENTS,
  petDevicePriceUsdCents,
  petCardDevicePriceUsdCents,
  formatUsdCents,
} from '@/lib/pet-order-constants'
import { createFakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

describe('the owner prices (US cents)', () => {
  it('$33 list, $30 in bitcoin, $27 in bitcoin through a friend', () => {
    expect(PET_LIST_PRICE_USD_CENTS).toBe(3300)
    expect(BITCOIN_DISCOUNT_USD_CENTS).toBe(300)
    expect(BITCOIN_PRICE_USD_CENTS).toBe(3000)
    expect(petDevicePriceUsdCents(false)).toBe(3000)
    expect(petDevicePriceUsdCents(true)).toBe(2700)
  })

  it('by card: $33, or $30 through a friend', () => {
    expect(petCardDevicePriceUsdCents(false)).toBe(3300)
    expect(petCardDevicePriceUsdCents(true)).toBe(3000)
  })

  it("a friend's link: $3 off for the buyer, $3 in sats for the referrer", () => {
    expect(REFERRAL_DISCOUNT_USD_CENTS).toBe(300)
    expect(REFERRAL_REWARD_USD_CENTS).toBe(300)
    expect(formatUsdCents(REFERRAL_DISCOUNT_USD_CENTS)).toBe('$3')
    expect(formatUsdCents(REFERRAL_REWARD_USD_CENTS)).toBe('$3')
  })

  it('shipping: $6 in the US, $11 to Alaska and Hawaii, none abroad', () => {
    expect(shippingUsdCentsFor('TX')).toBe(600)
    expect(shippingUsdCentsFor('ny')).toBe(600)
    expect(shippingUsdCentsFor('AK')).toBe(1100)
    expect(shippingUsdCentsFor('hi')).toBe(1100)
    expect(shippingUsdCentsFor('ON')).toBeNull()
    expect(shippingUsdCentsFor('')).toBeNull()
  })

  it('formats round dollars without cents', () => {
    expect(formatUsdCents(4500)).toBe('$45')
    expect(formatUsdCents(500)).toBe('$5')
    expect(formatUsdCents(4550)).toBe('$45.50')
    expect(formatUsdCents(123456)).toBe('$1,234.56')
  })
})

describe('usdCentsToSats', () => {
  it.each([
    // [cents, rate, sats]
    [4500, 100_000, 45_000],
    [4500, 50_000, 90_000],
    [4500, 200_000, 22_500],
    [4500, 97_123.45, 46_333], // 45 / 97123.45 BTC = 46333.3... sats
    [600, 80_000, 7_500],
    [500, 66_666.67, 7_500],
    [0, 100_000, 0],
  ])('%i cents at $%d is %i sats', (cents, rate, sats) => {
    expect(usdCentsToSats(cents, rate)).toBe(sats)
  })

  it('refuses nonsense input', () => {
    expect(() => usdCentsToSats(44.5, 100_000)).toThrow()
    expect(() => usdCentsToSats(-1, 100_000)).toThrow()
    expect(() => usdCentsToSats(4500, 0)).toThrow()
    expect(() => usdCentsToSats(4500, NaN)).toThrow()
  })
})

describe('usdCentsToRoundSats (what a bitcoin order is charged)', () => {
  it.each([
    // [cents, rate, round sats]
    [4500, 97_250, 46_000], // 46,272 sats
    [4000, 97_250, 41_000], // 41,131
    [4500, 60_000, 75_000],
    [4500, 150_000, 30_000],
    [4500, 120_000, 38_000], // 37,500 exactly: half rounds up
    [4500, 72_000, 63_000], // 62,500 exactly: half rounds up
    [4500, 71_999.99, 63_000], // 62,500.009
    [4500, 72_000.01, 62_000], // 62,499.991
    [4500, 96_775, 46_000], // 46,499.6: rounded once, not via 46,500 sats
    [4500, MIN_ORDER_BTC_USD_RATE, 450_000],
    [4500, MAX_ORDER_BTC_USD_RATE, 9_000],
  ])('%i cents at $%d is %i sats', (cents, rate, sats) => {
    expect(usdCentsToRoundSats(cents, rate)).toBe(sats)
  })

  it('rounds once from the exact amount (rounding the nearest-sat figure again would say 47,000)', () => {
    expect(usdCentsToSats(4500, 96_775)).toBe(46_500)
    expect(usdCentsToRoundSats(4500, 96_775)).toBe(46_000)
  })

  it.each([
    // [shipping cents, rate, round sats]
    [600, 97_250, 6_000], // 6,170
    [1100, 97_250, 11_000], // 11,311
    [600, 80_000, 8_000], // 7,500: half rounds up
    [1100, 250_000, 4_000], // 4,400
    [600, 400_000, 2_000], // 1,500: half rounds up
    [600, MAX_ORDER_BTC_USD_RATE, 1_000], // 1,200
    [100, MAX_ORDER_BTC_USD_RATE, 1_000], // 200: never less than 1,000
    [0, 100_000, 1_000],
  ])('shipping: %i cents at $%d is %i sats (at least 1,000)', (cents, rate, sats) => {
    expect(usdCentsToRoundSats(cents, rate)).toBe(sats)
  })

  it('refuses nonsense input', () => {
    expect(() => usdCentsToRoundSats(44.5, 100_000)).toThrow()
    expect(() => usdCentsToRoundSats(-1, 100_000)).toThrow()
    expect(() => usdCentsToRoundSats(4500, 0)).toThrow()
    expect(() => usdCentsToRoundSats(4500, NaN)).toThrow()
  })
})

describe('pricePetOrder', () => {
  it.each([
    // [rate, referred, state, device sats, shipping sats, reward, friend discount sats]
    [100_000, false, 'TX', 30_000, 6_000, null, 0],
    [100_000, true, 'TX', 27_000, 6_000, 3_000, 3_000],
    [97_250, false, 'TX', 31_000, 6_000, null, 0], // 30,848
    [97_250, true, 'TX', 28_000, 6_000, 3_085, 3_000], // 27,763; reward exact ($3), not rounded
    [50_000, true, 'AK', 54_000, 22_000, 6_000, 6_000],
    [250_000, false, 'HI', 12_000, 4_000, null, 0],
    [97_123.456, true, 'CA', 28_000, 6_000, 3_089, 3_000], // rate rounded to $97,123.46
    [490_000, true, 'TX', 6_000, 1_000, 612, 0], // 5,510 and 6,122 both round to 6,000
  ])('at $%d (referred: %s, %s)', (rate, referred, state, deviceSats, shipSats, reward, discountSats) => {
    const p = pricePetOrder({ referred, state, btcUsdRate: rate })!
    expect(p).not.toBeNull()
    expect(p.devicePriceUsdCents).toBe(referred ? 2700 : 3000)
    expect(p.shippingUsdCents).toBe(state === 'AK' || state === 'HI' ? 1100 : 600)
    expect(p.totalUsdCents).toBe(p.devicePriceUsdCents + p.shippingUsdCents)
    expect(p.devicePriceSats).toBe(deviceSats)
    expect(p.shippingSats).toBe(shipSats)
    // The line items add up to the invoice
    expect(p.totalSats).toBe(deviceSats + shipSats)
    expect(p.totalSats % 1000).toBe(0)
    expect(p.referralRewardSats).toBe(reward)
    // The friend discount is what the strike-through shows: regular round price less the friend one
    expect(p.referralDiscountSats).toBe(discountSats)
    expect(p.btcUsdRate).toBe(Math.round(rate * 100) / 100)
  })

  it('charges exactly what the store displays at the same rate (device, shipping, total)', () => {
    for (const rate of [MIN_ORDER_BTC_USD_RATE, 60_000, 72_000, 96_775, 97_123.456, 97_250, 120_000, 333_333.333, MAX_ORDER_BTC_USD_RATE]) {
      for (const referred of [false, true]) {
        for (const state of ['TX', 'AK']) {
          const p = pricePetOrder({ referred, state, btcUsdRate: rate })!
          const shown = petBitcoinPriceSats(referred, rate)! + shippingRoundSats(shippingUsdCentsFor(state)!, rate)!
          expect(p.devicePriceSats).toBe(petBitcoinPriceSats(referred, rate))
          expect(p.totalSats).toBe(shown)
          expect(p.referralDiscountSats).toBe(referred ? petBitcoinPriceSats(false, rate)! - p.devicePriceSats : 0)
        }
      }
    }
  })

  it('the display helpers show nothing without a usable rate', () => {
    expect(petBitcoinPriceSats(false, null)).toBeNull()
    expect(petBitcoinPriceSats(false, 100)).toBeNull()
    expect(shippingRoundSats(600, undefined)).toBeNull()
  })

  it('the $3 reward is inside the payout\'s sane range across the whole rate range', () => {
    expect(MIN_REFERRAL_REWARD_SATS).toBe(500)
    expect(MAX_REFERRAL_REWARD_SATS).toBe(50_000)
    for (const rate of [MIN_ORDER_BTC_USD_RATE, 60_000, 150_000, 300_000, 490_000, MAX_ORDER_BTC_USD_RATE]) {
      const r = pricePetOrder({ referred: true, state: 'TX', btcUsdRate: rate })!.referralRewardSats!
      expect(r).toBeGreaterThanOrEqual(MIN_REFERRAL_REWARD_SATS)
      expect(r).toBeLessThanOrEqual(MAX_REFERRAL_REWARD_SATS)
    }
  })

  it.each([null, undefined, 0, -5, NaN, Infinity, 9_999, 500_001, 100])('refuses to price at rate %s', (rate) => {
    expect(pricePetOrder({ referred: false, state: 'TX', btcUsdRate: rate as any })).toBeNull()
    expect(isSaneBtcUsdRate(rate)).toBe(false)
  })

  it('refuses a state we do not ship to', () => {
    expect(pricePetOrder({ referred: false, state: 'XX', btcUsdRate: 100_000 })).toBeNull()
  })
})

describe('latestOrderBtcUsdRate (bitcoin_prices, the cron-refreshed cache)', () => {
  const NOW = Date.parse('2026-12-25T12:00:00Z')
  const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()
  const rate = (rows: any[]) => latestOrderBtcUsdRate(createFakeSupabase({ bitcoin_prices: rows }).adminClient, NOW)

  it('uses the latest USD price (the query orders newest first; the fake keeps row order)', async () => {
    expect(await rate([
      { id: 'c', currency: 'EUR', price: '88000.00', created_at: at(60_000) },
      { id: 'b', currency: 'USD', price: '95000.50', created_at: at(10 * 60_000) },
      { id: 'a', currency: 'USD', price: '90000.00', created_at: at(60 * 60_000) },
    ])).toBe(95000.5)
  })

  it('no price: null', async () => {
    expect(await rate([])).toBeNull()
    expect(await rate([{ id: 'c', currency: 'EUR', price: '88000.00', created_at: at(60_000) }])).toBeNull()
  })

  it('a stale price: null', async () => {
    const earlier = [
      { id: 'y', currency: 'USD', price: '90100', created_at: at(MAX_ORDER_RATE_AGE_MS + 31 * 60_000) },
      { id: 'z', currency: 'USD', price: '89900', created_at: at(MAX_ORDER_RATE_AGE_MS + 61 * 60_000) },
    ]
    expect(await rate([{ id: 'a', currency: 'USD', price: '90000', created_at: at(MAX_ORDER_RATE_AGE_MS + 1000) }, ...earlier])).toBeNull()
    expect(await rate([{ id: 'a', currency: 'USD', price: '90000', created_at: at(MAX_ORDER_RATE_AGE_MS - 1000) }, ...earlier])).toBe(90000)
  })

  it('an implausible price: null (never a fallback)', async () => {
    for (const price of ['100', '0', 'abc', '5000000', null]) {
      expect(await rate([{ id: 'a', currency: 'USD', price, created_at: at(60_000) }])).toBeNull()
    }
  })

  it('a query error: null', async () => {
    const db = { from: () => ({ select: () => ({ eq: () => ({ order: () => ({ limit: async () => ({ data: null, error: { message: 'down' } }) }) }) }) }) }
    expect(await latestOrderBtcUsdRate(db, NOW)).toBeNull()
  })
})

describe('price feed sanity: the jump check at pricing time', () => {
  const NOW = Date.parse('2026-12-25T12:00:00Z')
  const MIN = 60_000
  const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()
  // Newest first, every 30 minutes, the newest 5 minutes ago
  const series = (newest: number, earlier: number[]) => [
    { id: 'n', currency: 'USD', price: String(newest), created_at: at(5 * MIN) },
    ...earlier.map((p, i) => ({ id: `e${i}`, currency: 'USD', price: String(p), created_at: at(5 * MIN + (i + 1) * 30 * MIN) })),
  ]
  const check = (rows: any[]) => checkOrderBtcUsdRate(createFakeSupabase({ bitcoin_prices: rows }).adminClient, NOW)
  const rate = (rows: any[]) => latestOrderBtcUsdRate(createFakeSupabase({ bitcoin_prices: rows }).adminClient, NOW)
  // Median 50,000
  const EARLIER = [49_800, 50_000, 50_200, 49_900, 50_100, 50_000]

  it('median', () => {
    expect(median([3, 1, 2])).toBe(2)
    expect(median([4, 1, 2, 3])).toBe(2.5)
  })

  it('a normal reading passes', async () => {
    expect(await rate(series(49_971, EARLIER))).toBe(49_971)
  })

  it('+9% from the median passes', async () => {
    expect(await rate(series(54_500, EARLIER))).toBe(54_500)
  })

  it('+11% and -11% from the median are refused (a jump)', async () => {
    for (const p of [55_500, 44_500]) {
      expect(await rate(series(p, EARLIER))).toBeNull()
      const c = await check(series(p, EARLIER))
      expect(c).toMatchObject({ ok: false, reason: 'jump', newest: p, reference: 50_000, earlierCount: EARLIER.length })
    }
  })

  it('uses the median, so one bad earlier reading does not refuse a good one', async () => {
    expect(await rate(series(50_000, [50_000, 49_900, 90_000, 50_100]))).toBe(50_000)
  })

  it('only readings from the 6 hours before the newest count', async () => {
    const rows = [
      { id: 'n', currency: 'USD', price: '60000', created_at: at(5 * MIN) },
      // Inside the window: they agree with the newest
      { id: 'a', currency: 'USD', price: '59800', created_at: at(35 * MIN) },
      { id: 'b', currency: 'USD', price: '60200', created_at: at(65 * MIN) },
      // Outside the window: far off, but ignored
      ...[1, 2, 3, 4, 5].map((i) => ({ id: `o${i}`, currency: 'USD', price: '40000', created_at: at(5 * MIN + ORDER_RATE_JUMP_WINDOW_MS + i * MIN) })),
    ]
    expect(await rate(rows)).toBe(60_000)
  })

  it('too few readings: the last two must agree within 10%', async () => {
    // One earlier reading in the window
    expect(await rate(series(50_000, [47_000]))).toBe(50_000)
    expect(await rate(series(56_000, [50_000]))).toBeNull()
    expect(await check(series(56_000, [50_000]))).toMatchObject({ ok: false, reason: 'jump', reference: 50_000, earlierCount: 1 })
    // None in the window: the one before it, however old
    const old = [{ id: 'n', currency: 'USD', price: '50000', created_at: at(5 * MIN) }, { id: 'o', currency: 'USD', price: '49000', created_at: at(ORDER_RATE_JUMP_WINDOW_MS + 60 * MIN) }]
    expect(await rate(old)).toBe(50_000)
    old[1].price = '40000'
    expect(await rate(old)).toBeNull()
  })

  it('only one reading in all: refused', async () => {
    expect(await check(series(50_000, []))).toMatchObject({ ok: false, reason: 'unconfirmed' })
    expect(await rate(series(50_000, []))).toBeNull()
  })

  it('a stale newest reading is refused, even when it agrees', async () => {
    const rows = series(50_000, EARLIER)
    rows[0].created_at = at(MAX_ORDER_RATE_AGE_MS + 1000)
    expect(await check(rows)).toMatchObject({ ok: false, reason: 'stale' })
  })

  it('a newest reading out of range is refused before the jump check', async () => {
    expect(await check(series(5_000, EARLIER))).toMatchObject({ ok: false, reason: 'implausible' })
  })

  it('a genuine move self-heals as the median catches up', async () => {
    // The price moved 20% and stayed: refused while most of the window is at the old price
    expect(await rate(series(60_000, [60_000, 60_000, 50_000, 50_000, 50_000, 50_000]))).toBeNull()
    // Once most of the window is at the new price, the median is the new price
    expect(await rate(series(60_000, [60_000, 60_000, 60_000, 60_000, 50_000, 50_000]))).toBe(60_000)
  })
})

describe('price feed sanity: the cron ingestion check', () => {
  const NOW = Date.parse('2026-12-25T12:00:00Z')
  const MIN = 60_000
  const prev = (price: number | string, msAgo = 30 * MIN) => [{ price, created_at: new Date(NOW - msAgo).toISOString() }]
  // Stored readings, newest first, every 30 minutes before `at`
  const readings = (prices: number[], at = NOW) => prices.map((p, i) => ({ price: String(p), created_at: new Date(at - (i + 1) * 30 * MIN).toISOString() }))

  it('a normal price passes; the first price passes', () => {
    expect(checkIncomingBtcUsdPrice(50_500, prev('50000.00'), NOW)).toEqual({ ok: true })
    expect(checkIncomingBtcUsdPrice(50_500, readings([50_000, 50_000, 50_000, 50_000]), NOW)).toEqual({ ok: true })
    expect(checkIncomingBtcUsdPrice(50_500, null, NOW)).toEqual({ ok: true })
    expect(checkIncomingBtcUsdPrice(50_500, [], NOW)).toEqual({ ok: true })
  })

  it('a 30% jump either way from the median is rejected; 20% passes', () => {
    const r = readings([50_000, 49_900, 50_100, 50_000])
    expect(checkIncomingBtcUsdPrice(65_000, r, NOW)).toMatchObject({ ok: false, reason: 'jump', reference: 50_000, referenceCount: 4 })
    expect(checkIncomingBtcUsdPrice(35_000, r, NOW)).toMatchObject({ ok: false, reason: 'jump' })
    expect(checkIncomingBtcUsdPrice(60_000, r, NOW)).toEqual({ ok: true })
  })

  it('one accepted outlier cannot become the baseline', () => {
    // A simulated feed: each accepted price is stored, newest first
    let stored = readings([50_000, 50_000, 50_000, 50_000, 50_000, 50_000])
    let t = NOW
    const feed = (price: number) => {
      const c = checkIncomingBtcUsdPrice(price, stored, t)
      if (c.ok) stored = [{ price: String(price), created_at: new Date(t).toISOString() }, ...stored]
      t += 30 * MIN
      return c.ok
    }
    expect(feed(38_000)).toBe(true) // 24% below: accepted
    expect(feed(50_000)).toBe(true) // the correct price is not blocked (31.6% above the outlier)
    expect(feed(38_000)).toBe(true) // still 24% from the median of 50k
    expect(feed(50_000)).toBe(true)
    expect(feed(36_000)).toBe(false) // 28% below the median: the outliers did not drag it down
    expect(feed(50_500)).toBe(true)
  })

  it('a sustained genuine move of more than 25% is accepted once the window has no readings', () => {
    let stored = readings([50_000, 50_000, 50_000, 50_000, 50_000, 50_000])
    let t = NOW
    let accepted = false
    let tries = 0
    while (!accepted && tries < 20) {
      const c = checkIncomingBtcUsdPrice(70_000, stored, t)
      if (c.ok) { accepted = true; stored = [{ price: '70000', created_at: new Date(t).toISOString() }, ...stored] }
      t += 30 * MIN
      tries++
    }
    expect(accepted).toBe(true)
    // About 6 hours after the last stored reading
    expect(tries).toBeGreaterThan(10)
    expect(tries).toBeLessThanOrEqual(13)
    // And the next one compares with the new price
    expect(checkIncomingBtcUsdPrice(70_500, stored, t)).toEqual({ ok: true })
  })

  it('a move of up to 25% is accepted at once, and the median follows it', () => {
    let stored = readings([50_000, 50_000, 50_000])
    let t = NOW
    for (let i = 0; i < 8; i++) {
      expect(checkIncomingBtcUsdPrice(60_000, stored, t)).toEqual({ ok: true })
      stored = [{ price: '60000', created_at: new Date(t).toISOString() }, ...stored]
      t += 30 * MIN
    }
    // The median is now 60k: 72k (+20%) passes, though it is 44% above the old price
    expect(checkIncomingBtcUsdPrice(72_000, stored, t)).toEqual({ ok: true })
  })

  it('fewer than 3 readings in the window: compared with the newest of them', () => {
    const two = [{ price: '40000', created_at: new Date(NOW - 30 * MIN).toISOString() }, { price: '50000', created_at: new Date(NOW - 60 * MIN).toISOString() }]
    expect(checkIncomingBtcUsdPrice(52_000, two, NOW)).toMatchObject({ ok: false, reason: 'jump', reference: 40_000, referenceCount: 2 })
    expect(checkIncomingBtcUsdPrice(45_000, two, NOW)).toEqual({ ok: true })
    // Readings outside the window or out of range don't count towards the median
    const mixed = [...two, { price: '5', created_at: new Date(NOW - 90 * MIN).toISOString() }, { price: '50000', created_at: new Date(NOW - INGEST_COMPARE_WINDOW_MS - MIN).toISOString() }]
    expect(checkIncomingBtcUsdPrice(52_000, mixed, NOW)).toMatchObject({ ok: false, reference: 40_000, referenceCount: 2 })
  })

  it('non-finite values are rejected', () => {
    for (const p of [NaN, Infinity, -Infinity, '50000', null, undefined]) {
      expect(checkIncomingBtcUsdPrice(p, prev(50_000), NOW)).toMatchObject({ ok: false, reason: 'non_finite' })
    }
  })

  it('out-of-range values are rejected', () => {
    for (const p of [0, -1000, 9_999, 500_001, 5_000_000]) {
      expect(checkIncomingBtcUsdPrice(p, null, NOW)).toMatchObject({ ok: false, reason: 'out_of_range' })
    }
  })

  it('no reading in the compare window: stored (the feed can recover)', () => {
    expect(checkIncomingBtcUsdPrice(65_000, prev(50_000, INGEST_COMPARE_WINDOW_MS + 60_000), NOW)).toEqual({ ok: true })
  })
})
