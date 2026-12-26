import { describe, it, expect } from 'vitest'
import {
  cardRefundEligibility,
  countsAsPaidOrder,
  isCardFullyRefunded,
  summarizePetOrderRevenue,
} from '@/lib/pet-order-money'

const card = (extra: Record<string, any> = {}) => ({
  payment_method: 'card',
  payment_status: 'paid',
  order_status: 'confirmed',
  amount_paid_usd_cents: 5600,
  tax_usd_cents: 0,
  refunded_usd_cents: null,
  stripe_payment_intent_id: 'pi_123abc',
  dispute_status: null,
  ...extra,
})
const ln = (extra: Record<string, any> = {}) => ({
  payment_method: 'lightning',
  payment_status: 'paid',
  order_status: 'confirmed',
  total_price_sats: 50_000,
  ...extra,
})

describe('summarizePetOrderRevenue', () => {
  it('leaves out a refunded and cancelled card order (the admin page bug: 2 orders / $112 -> 1 / $56)', () => {
    const r = summarizePetOrderRevenue([
      card(),
      card({ refunded_usd_cents: 5600, order_status: 'cancelled' }),
    ])
    expect(r).toEqual({ paidOrders: 1, sats: 0, cardUsdCents: 5600 })
  })

  it('leaves out a fully refunded card order that was not cancelled (e.g. shipped)', () => {
    const r = summarizePetOrderRevenue([card({ order_status: 'shipped', refunded_usd_cents: 5600 }), card()])
    expect(r).toEqual({ paidOrders: 1, sats: 0, cardUsdCents: 5600 })
  })

  it('leaves out a cancelled card order even without a refund', () => {
    expect(summarizePetOrderRevenue([card({ order_status: 'cancelled' })])).toEqual({ paidOrders: 0, sats: 0, cardUsdCents: 0 })
  })

  it('subtracts partial refunds from card revenue and counts tax in the charge', () => {
    const r = summarizePetOrderRevenue([card({ tax_usd_cents: 400, refunded_usd_cents: 1000 })])
    expect(r).toEqual({ paidOrders: 1, sats: 0, cardUsdCents: 5000 })
  })

  it('treats a refund of the price but not the tax as partial', () => {
    const o = card({ tax_usd_cents: 400, refunded_usd_cents: 5600 })
    expect(isCardFullyRefunded(o)).toBe(false)
    expect(summarizePetOrderRevenue([o])).toEqual({ paidOrders: 1, sats: 0, cardUsdCents: 400 })
  })

  it('counts Lightning sats and leaves out cancelled Lightning orders', () => {
    const r = summarizePetOrderRevenue([ln(), ln({ order_status: 'cancelled', total_price_sats: 70_000 }), ln({ total_price_sats: 30_000, order_status: 'shipped' })])
    expect(r).toEqual({ paidOrders: 2, sats: 80_000, cardUsdCents: 0 })
  })

  it('ignores unpaid orders', () => {
    const r = summarizePetOrderRevenue([card({ payment_status: 'pending', amount_paid_usd_cents: null }), ln({ payment_status: 'expired' })])
    expect(r).toEqual({ paidOrders: 0, sats: 0, cardUsdCents: 0 })
  })

  it('treats Lightning orders (and orders with no payment_method) as never refunded', () => {
    expect(countsAsPaidOrder({ payment_status: 'paid', order_status: 'confirmed', refunded_usd_cents: 9999 } as any)).toBe(true)
  })
})

describe('cardRefundEligibility', () => {
  it('a paid card order: the whole charge, incl. tax', () => {
    expect(cardRefundEligibility(card({ tax_usd_cents: 400 }))).toEqual({ eligible: true, amountCents: 6000, refundedSoFarCents: 0 })
  })

  it('a partly refunded order: only the remainder', () => {
    expect(cardRefundEligibility(card({ refunded_usd_cents: 1000 }))).toEqual({ eligible: true, amountCents: 4600, refundedSoFarCents: 1000 })
  })

  it('a cancelled but unrefunded paid order can be refunded', () => {
    expect(cardRefundEligibility(card({ order_status: 'cancelled' }))).toMatchObject({ eligible: true, amountCents: 5600 })
  })

  it.each([
    ['not_card', { payment_method: 'lightning' }],
    ['not_card', { payment_method: null }],
    ['not_paid', { payment_status: 'pending' }],
    ['not_paid', { payment_status: 'expired' }],
    ['no_payment_intent', { stripe_payment_intent_id: null }],
    ['no_payment_intent', { stripe_payment_intent_id: 'ch_123' }],
    ['no_payment_intent', { stripe_payment_intent_id: 'pi_123&amount=1' }],
    ['no_amount', { amount_paid_usd_cents: null }],
    ['no_amount', { amount_paid_usd_cents: 0, tax_usd_cents: 0 }],
    ['fully_refunded', { refunded_usd_cents: 5600 }],
    ['fully_refunded', { refunded_usd_cents: 9000 }],
    ['disputed', { dispute_status: 'needs_response' }],
  ])('refuses: %s %o', (reason, extra) => {
    expect(cardRefundEligibility(card(extra))).toEqual({ eligible: false, reason })
  })
})
