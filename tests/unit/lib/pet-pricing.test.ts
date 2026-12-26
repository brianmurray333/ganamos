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
  MAX_ORDER_RATE_AGE_MS,
  MIN_REFERRAL_REWARD_SATS,
  MAX_REFERRAL_REWARD_SATS,
  MIN_ORDER_BTC_USD_RATE,
  MAX_ORDER_BTC_USD_RATE,
} from '@/lib/pet-pricing'
import {
  PET_LIST_PRICE_USD_CENTS,
  BITCOIN_PRICE_USD_CENTS,
  petDevicePriceUsdCents,
  formatUsdCents,
} from '@/lib/pet-order-constants'
import { createFakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

describe('the owner prices (US cents)', () => {
  it('$50 list, $45 in bitcoin, $40 in bitcoin through a friend', () => {
    expect(PET_LIST_PRICE_USD_CENTS).toBe(5000)
    expect(BITCOIN_PRICE_USD_CENTS).toBe(4500)
    expect(petDevicePriceUsdCents(false)).toBe(4500)
    expect(petDevicePriceUsdCents(true)).toBe(4000)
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
    [100_000, false, 'TX', 45_000, 6_000, null, 0],
    [100_000, true, 'TX', 40_000, 6_000, 5_000, 5_000],
    [97_250, false, 'TX', 46_000, 6_000, null, 0],
    [97_250, true, 'TX', 41_000, 6_000, 5_141, 5_000], // reward exact ($5), not rounded
    [50_000, true, 'AK', 80_000, 22_000, 10_000, 10_000],
    [250_000, false, 'HI', 18_000, 4_000, null, 0],
    [97_123.456, true, 'CA', 41_000, 6_000, 5_148, 5_000], // rate rounded to $97,123.46
  ])('at $%d (referred: %s, %s)', (rate, referred, state, deviceSats, shipSats, reward, discountSats) => {
    const p = pricePetOrder({ referred, state, btcUsdRate: rate })!
    expect(p).not.toBeNull()
    expect(p.devicePriceUsdCents).toBe(referred ? 4000 : 4500)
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

  it('the $5 reward is inside the payout\'s sane range across the whole rate range', () => {
    for (const rate of [MIN_ORDER_BTC_USD_RATE, 60_000, 150_000, MAX_ORDER_BTC_USD_RATE]) {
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
    expect(await rate([{ id: 'a', currency: 'USD', price: '90000', created_at: at(MAX_ORDER_RATE_AGE_MS + 1000) }])).toBeNull()
    expect(await rate([{ id: 'a', currency: 'USD', price: '90000', created_at: at(MAX_ORDER_RATE_AGE_MS - 1000) }])).toBe(90000)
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
