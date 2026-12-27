import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * Admin "Refund" for Satoshi Pet card orders, against the in-memory Supabase
 * fake with Stripe mocked. The server checks the admin, loads the order
 * itself and works out the amount; the order's refund fields are left to the
 * charge.refunded webhook.
 */

const h = vi.hoisted(() => {
  process.env.ADMIN_EMAIL = 'admin@example.com'
  return {
    create: null as any,
    list: null as any,
    stripeOn: true,
    rateAllowed: true,
  }
})

vi.mock('next/headers', () => ({
  cookies: vi.fn(() => ({ get: vi.fn(), getAll: vi.fn(() => []), set: vi.fn() })),
  headers: vi.fn(() => new Map()),
}))

vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation(() => ({ emails: { send: vi.fn(async () => ({ data: { id: 'email-1' }, error: null })) } })),
}))

vi.mock('@/lib/stripe', () => {
  h.create = vi.fn()
  h.list = vi.fn()
  return {
    getStripe: vi.fn(() => (h.stripeOn ? { refunds: { create: h.create }, charges: { list: h.list } } : null)),
    stripePaymentDashboardUrl: vi.fn(() => null),
    stripeConfigured: vi.fn(() => true),
  }
})

vi.mock('@/lib/rate-limiter', () => ({
  checkRateLimit: vi.fn(() => ({ allowed: h.rateAllowed, remaining: 0, resetTime: 0, totalRequests: 0 })),
}))

import { markOrderShipped, refundCardOrder, updateOrderStatus } from '@/app/actions/admin-actions'
import {
  refundIdempotencyKey,
  stripeErrorMeansNoRefund,
  stripeRefundErrorMessage,
  STRIPE_REFUND_PERMISSION_MESSAGE,
} from '@/lib/pet-card-refund'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const ID = {
  paid: '11111111-1111-4111-8111-111111111111',
  partial: '22222222-2222-4222-8222-222222222222',
  refunded: '33333333-3333-4333-8333-333333333333',
  lightning: '44444444-4444-4444-8444-444444444444',
  unpaid: '55555555-5555-4555-8555-555555555555',
  noPi: '66666666-6666-4666-8666-666666666666',
  disputed: '77777777-7777-4777-8777-777777777777',
  shipped: '88888888-8888-4888-8888-888888888888',
  cancelledLn: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  missing: '99999999-9999-4999-8999-999999999999',
}

const order = (id: string, extra: Record<string, any> = {}) => ({
  id,
  order_number: `SP-${id.slice(0, 6).toUpperCase()}`,
  email: 'buyer@example.com',
  full_name: 'Sam Buyer',
  payment_method: 'card',
  payment_status: 'paid',
  order_status: 'confirmed',
  amount_paid_usd_cents: 5600,
  tax_usd_cents: 0,
  refunded_usd_cents: null,
  refunded_at: null,
  stripe_payment_intent_id: `pi_${id.slice(0, 8)}`,
  dispute_status: null,
  ...extra,
})

let fake: FakeSupabase

beforeEach(() => {
  h.stripeOn = true
  h.rateAllowed = true
  h.create.mockReset()
  h.create.mockImplementation(async () => ({ id: 're_1', status: 'succeeded' }))
  h.list.mockReset()
  h.list.mockImplementation(async () => ({ data: [{ id: 'ch_1', refunded: false, amount_refunded: 0 }] }))
  fake = createFakeSupabase({
    pet_orders: [
      order(ID.paid),
      order(ID.partial, { tax_usd_cents: 400, refunded_usd_cents: 1000, refunded_at: '2026-12-20T00:00:00Z' }),
      order(ID.refunded, { refunded_usd_cents: 5600, order_status: 'cancelled' }),
      order(ID.lightning, { payment_method: 'lightning', stripe_payment_intent_id: null, amount_paid_usd_cents: null }),
      order(ID.unpaid, { payment_status: 'pending', amount_paid_usd_cents: null, stripe_payment_intent_id: null }),
      order(ID.noPi, { stripe_payment_intent_id: null }),
      order(ID.disputed, { dispute_status: 'needs_response' }),
      order(ID.shipped, { order_status: 'shipped', shipped_at: '2026-12-20T00:00:00Z', shipped_email_sent_at: '2026-12-20T00:00:01Z' }),
      order(ID.cancelledLn, { payment_method: 'lightning', order_status: 'cancelled', stripe_payment_intent_id: null, amount_paid_usd_cents: null }),
    ],
  }).install()
  fake.user = { id: 'admin-user', email: 'admin@example.com' }
})

describe('refundCardOrder: admin check', () => {
  it('rejects a signed-in non-admin without calling Stripe', async () => {
    fake.user = { id: 'someone', email: 'someone@example.com' }
    expect(await refundCardOrder(ID.paid)).toEqual({ success: false, error: 'Unauthorized' })
    expect(h.create).not.toHaveBeenCalled()
  })

  it('rejects a signed-out caller', async () => {
    fake.user = null
    expect(await refundCardOrder(ID.paid)).toEqual({ success: false, error: 'Unauthorized' })
    expect(h.create).not.toHaveBeenCalled()
  })

  it('rejects a user with no email (ADMIN_EMAIL never matches a missing email)', async () => {
    fake.user = { id: 'no-email' }
    expect(await refundCardOrder(ID.paid)).toEqual({ success: false, error: 'Unauthorized' })
    expect(h.create).not.toHaveBeenCalled()
  })
})

describe('refundCardOrder: the refund', () => {
  it('refunds the whole charge of a paid card order, with the server-computed amount and metadata', async () => {
    const r = await refundCardOrder(ID.paid)
    expect(r).toEqual({ success: true, refundId: 're_1', amountCents: 5600, status: 'succeeded', orderNumber: 'SP-111111' })
    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.create).toHaveBeenCalledWith(
      {
        payment_intent: 'pi_11111111',
        amount: 5600,
        reason: 'requested_by_customer',
        metadata: { order_id: ID.paid, order_number: 'SP-111111', initiated_by: 'admin' },
      },
      { idempotencyKey: `pet-order-refund:${ID.paid}:0` }
    )
  })

  it('refunds only the remainder of a partly refunded order (tax included)', async () => {
    await refundCardOrder(ID.partial)
    const [params, opts] = h.create.mock.calls[0]
    expect(params.amount).toBe(5000)
    expect(opts.idempotencyKey).toBe(`pet-order-refund:${ID.partial}:1000`)
  })

  it('takes nothing but the order id from the caller (extra arguments are ignored)', async () => {
    await (refundCardOrder as any)(ID.paid, 1, { amount: 1, payment_intent: 'pi_attacker' })
    const [params] = h.create.mock.calls[0]
    expect(params.amount).toBe(5600)
    expect(params.payment_intent).toBe('pi_11111111')
  })

  it('cancels an unshipped order before calling Stripe, and leaves the refund fields to the webhook', async () => {
    let statusAtStripeCall: string | undefined
    h.create.mockImplementation(async () => {
      statusAtStripeCall = fake.row('pet_orders', ID.paid)!.order_status
      return { id: 're_1', status: 'succeeded' }
    })
    expect(await refundCardOrder(ID.paid)).toMatchObject({ success: true })
    expect(statusAtStripeCall).toBe('cancelled')
    const row = fake.row('pet_orders', ID.paid)!
    expect(row).toMatchObject({ order_status: 'cancelled', refunded_usd_cents: null, refunded_at: null, payment_status: 'paid' })
    const writes = fake.log.filter(op => op.op !== 'select')
    expect(writes).toHaveLength(1)
    expect(writes[0].payload).toEqual({ order_status: 'cancelled' })
  })

  it('refunds a shipped order without changing it', async () => {
    expect(await refundCardOrder(ID.shipped)).toMatchObject({ success: true, amountCents: 5600 })
    expect(fake.row('pet_orders', ID.shipped)!.order_status).toBe('shipped')
    expect(fake.log.filter(op => op.op !== 'select')).toEqual([])
  })

  it('after a refund, before its webhook: Mark shipped is refused (no shipping email, no reward)', async () => {
    await refundCardOrder(ID.paid)
    const r = await markOrderShipped(ID.paid, '9400 1000', 'USPS')
    expect(r).toMatchObject({ success: false })
    expect((r as any).error).toContain('cancelled')
    expect(fake.row('pet_orders', ID.paid)!.order_status).toBe('cancelled')
    expect(fake.row('pet_orders', ID.paid)!.shipped_at).toBeFalsy()
  })

  it('after a refund, before its webhook: reopening the order is refused (Stripe shows the refund)', async () => {
    await refundCardOrder(ID.paid)
    h.list.mockImplementation(async () => ({ data: [{ id: 'ch_1', refunded: true, amount_refunded: 5600 }] }))
    const r = await updateOrderStatus(ID.paid, 'confirmed')
    expect(r).toEqual({ success: false, error: 'This card payment has a refund in Stripe, so the order can\'t be reopened.' })
    expect(h.list).toHaveBeenCalledWith({ payment_intent: 'pi_11111111', limit: 10 })
    expect(fake.row('pet_orders', ID.paid)!.order_status).toBe('cancelled')
  })

  it('if shipping wins the race, the claim fails and Stripe is never called', async () => {
    let first = true
    fake.beforeOp = (op) => {
      if (first && op.op === 'update' && op.table === 'pet_orders') {
        first = false
        fake.row('pet_orders', ID.paid)!.order_status = 'shipped'
      }
    }
    const r = await refundCardOrder(ID.paid)
    expect(r).toMatchObject({ success: false })
    expect((r as any).error).toContain('order changed')
    expect(h.create).not.toHaveBeenCalled()
    expect(fake.row('pet_orders', ID.paid)!.order_status).toBe('shipped')
  })

  it('a concurrent second request for the same order is refused by the claim', async () => {
    const [a, b] = await Promise.all([refundCardOrder(ID.paid), refundCardOrder(ID.paid)])
    expect([a.success, b.success].sort()).toEqual([false, true])
    expect(h.create).toHaveBeenCalledTimes(1)
  })

  it('puts the order back when Stripe definitely made no refund (permission error)', async () => {
    h.create.mockImplementation(async () => {
      throw Object.assign(new Error('no permission'), { type: 'StripePermissionError', statusCode: 403 })
    })
    expect(await refundCardOrder(ID.paid)).toEqual({ success: false, error: STRIPE_REFUND_PERMISSION_MESSAGE })
    expect(fake.row('pet_orders', ID.paid)!.order_status).toBe('confirmed')
  })

  it('puts the order back when the refund comes back failed', async () => {
    h.create.mockImplementation(async () => ({ id: 're_2', status: 'failed' }))
    await refundCardOrder(ID.paid)
    expect(fake.row('pet_orders', ID.paid)!.order_status).toBe('confirmed')
  })

  it('keeps the order cancelled when the outcome is unknown (network error)', async () => {
    h.create.mockImplementation(async () => {
      throw Object.assign(new Error('socket hang up'), { type: 'StripeConnectionError' })
    })
    const r = await refundCardOrder(ID.paid)
    expect((r as any).error).toContain('left cancelled')
    expect(fake.row('pet_orders', ID.paid)!.order_status).toBe('cancelled')
  })

  it('a double click sends the same idempotency key, so Stripe returns the same refund', async () => {
    await refundCardOrder(ID.paid)
    await refundCardOrder(ID.paid)
    expect(h.create).toHaveBeenCalledTimes(2)
    expect(h.create.mock.calls[0][1]).toEqual(h.create.mock.calls[1][1])
    expect(h.create.mock.calls[0][0]).toEqual(h.create.mock.calls[1][0])
  })

  it.each([
    [ID.refunded, 'already fully refunded'],
    [ID.lightning, 'Only card orders'],
    [ID.unpaid, "isn't paid"],
    [ID.noPi, 'no Stripe payment'],
    [ID.disputed, 'disputed'],
    [ID.missing, 'Order not found'],
    ['not-a-uuid', 'Order not found'],
    ["' or 1=1 --", 'Order not found'],
  ])('refuses %s without calling Stripe', async (id, msg) => {
    const r = await refundCardOrder(id)
    expect(r.success).toBe(false)
    expect((r as any).error).toContain(msg)
    expect(h.create).not.toHaveBeenCalled()
  })

  it('refuses a non-string order id', async () => {
    expect(await (refundCardOrder as any)({ id: ID.paid })).toEqual({ success: false, error: 'Order not found' })
    expect(h.create).not.toHaveBeenCalled()
  })

  it('refuses when Stripe is not configured', async () => {
    h.stripeOn = false
    const r = await refundCardOrder(ID.paid)
    expect(r).toMatchObject({ success: false })
    expect((r as any).error).toContain('STRIPE_SECRET_KEY')
  })

  it('refuses when the per-order attempt limit is hit', async () => {
    h.rateAllowed = false
    const r = await refundCardOrder(ID.paid)
    expect((r as any).error).toContain('Too many refund attempts')
    expect(h.create).not.toHaveBeenCalled()
  })

  it('reports a failed or canceled refund', async () => {
    h.create.mockImplementation(async () => ({ id: 're_2', status: 'failed' }))
    expect(await refundCardOrder(ID.paid)).toEqual({ success: false, error: 'Stripe marked the refund failed. Check it in Stripe.' })
  })

  it('accepts a pending refund (the webhook records it later)', async () => {
    h.create.mockImplementation(async () => ({ id: 're_3', status: 'pending' }))
    expect(await refundCardOrder(ID.paid)).toMatchObject({ success: true, status: 'pending' })
  })

  it('maps a permission error to the key-permission message, without leaking Stripe text', async () => {
    h.create.mockImplementation(async () => {
      throw Object.assign(new Error("The provided key 'rk_live_abc***xyz' does not have the required permissions"), {
        type: 'StripePermissionError', statusCode: 403,
      })
    })
    const r = await refundCardOrder(ID.paid)
    expect(r).toEqual({ success: false, error: STRIPE_REFUND_PERMISSION_MESSAGE })
    expect(JSON.stringify(r)).not.toContain('rk_live')
  })
})

describe('updateOrderStatus: reopening a cancelled card order', () => {
  beforeEach(() => {
    fake.row('pet_orders', ID.paid)!.order_status = 'cancelled'
  })

  it('is allowed when Stripe shows no refund', async () => {
    expect(await updateOrderStatus(ID.paid, 'confirmed')).toEqual({ success: true })
    expect(fake.row('pet_orders', ID.paid)!.order_status).toBe('confirmed')
  })

  it('is refused when the webhook already recorded a refund (no Stripe call)', async () => {
    const r = await updateOrderStatus(ID.refunded, 'processing')
    expect((r as any).error).toContain('was refunded')
    expect(h.list).not.toHaveBeenCalled()
    expect(fake.row('pet_orders', ID.refunded)!.order_status).toBe('cancelled')
  })

  it('is refused (fails closed) when Stripe can\'t be checked', async () => {
    h.list.mockImplementation(async () => { throw Object.assign(new Error('down'), { type: 'StripeConnectionError' }) })
    const r = await updateOrderStatus(ID.paid, 'confirmed')
    expect((r as any).error).toContain("Couldn't check")
    expect(fake.row('pet_orders', ID.paid)!.order_status).toBe('cancelled')
  })

  it('is refused when Stripe is not configured', async () => {
    h.stripeOn = false
    expect((await updateOrderStatus(ID.paid, 'confirmed') as any).error).toContain("Stripe isn't configured")
  })

  it('does not touch Lightning orders or other status changes', async () => {
    expect(await updateOrderStatus(ID.cancelledLn, 'confirmed')).toEqual({ success: true })
    expect(await updateOrderStatus(ID.partial, 'processing')).toEqual({ success: true })
    expect(h.list).not.toHaveBeenCalled()
  })

  it('still requires the admin', async () => {
    fake.user = { id: 'someone', email: 'someone@example.com' }
    expect(await updateOrderStatus(ID.paid, 'confirmed')).toEqual({ success: false, error: 'Unauthorized' })
  })
})

describe('stripeErrorMeansNoRefund', () => {
  it.each([
    [{ type: 'StripePermissionError', statusCode: 403 }, true],
    [{ type: 'StripeAuthenticationError', statusCode: 401 }, true],
    [{ type: 'StripeInvalidRequestError', code: 'charge_disputed' }, true],
    [{ type: 'StripeInvalidRequestError', code: 'charge_already_refunded' }, false],
    [{ type: 'StripeIdempotencyError' }, false],
    [{ type: 'StripeConnectionError' }, false],
    [{ type: 'StripeAPIError', statusCode: 500 }, false],
    [{ type: 'StripeRateLimitError', statusCode: 429 }, false],
    [null, false],
  ])('%o -> %s', (err, expected) => {
    expect(stripeErrorMeansNoRefund(err)).toBe(expected)
  })
})

describe('refundIdempotencyKey', () => {
  it('is the order id plus the amount refunded so far', () => {
    expect(refundIdempotencyKey(ID.paid, 0)).toBe(`pet-order-refund:${ID.paid}:0`)
    expect(refundIdempotencyKey(ID.paid, 1000)).not.toBe(refundIdempotencyKey(ID.paid, 0))
    expect(refundIdempotencyKey(ID.paid, 0)).not.toBe(refundIdempotencyKey(ID.partial, 0))
  })
})

describe('stripeRefundErrorMessage', () => {
  it.each([
    [{ type: 'StripePermissionError', statusCode: 403 }, 'Stripe key needs Charges and Refunds: Write'],
    [{ type: 'StripeInvalidRequestError', message: 'The provided key does not have the required permissions for this endpoint' }, 'Stripe key needs Charges and Refunds: Write'],
    [{ type: 'StripeAuthenticationError', statusCode: 401 }, 'Stripe rejected the API key'],
    [{ type: 'StripeInvalidRequestError', code: 'charge_already_refunded' }, 'already fully refunded'],
    [{ type: 'StripeInvalidRequestError', code: 'charge_disputed' }, 'disputed'],
    [{ type: 'StripeIdempotencyError' }, 'already in progress'],
    [{ type: 'StripeConnectionError' }, "Couldn't reach Stripe"],
    [{ type: 'StripeRateLimitError' }, "Couldn't reach Stripe"],
    [{ type: 'StripeInvalidRequestError', message: 'secret details' }, "Stripe couldn't refund this payment"],
    [null, "Stripe couldn't refund this payment"],
  ])('%o', (err, msg) => {
    const out = stripeRefundErrorMessage(err)
    expect(out).toContain(msg)
    expect(out).not.toContain('secret details')
  })
})
