import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * Card payments (lib/pet-card-checkout.ts) against the stateful in-memory
 * Supabase fake: the session checks, paid once, expiry, refunds, disputes,
 * the event log and the reconcile fallback. Stripe objects are plain test
 * data (stripe.com is never called); Resend and the admin email are mocked.
 */

const h = vi.hoisted(() => ({ send: null as any }))

vi.mock('resend', () => {
  h.send = vi.fn(async () => ({ data: { id: 'email-1' }, error: null }))
  return { Resend: vi.fn().mockImplementation(() => ({ emails: { send: h.send } })) }
})
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn(async () => ({ success: true, messageId: 'm-1' })) }))

import {
  applyCheckoutSession,
  applyChargeRefunded,
  applyDispute,
  buildCheckoutSessionParams,
  disputeAllowsShipping,
  processStripeEvent,
  reconcilePendingCardOrders,
  syncCardOrderFromStripe,
  CHECKOUT_SESSION_LIFETIME_SECONDS,
} from '@/lib/pet-card-checkout'
import { sendEmail } from '@/lib/email'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const ORDER_ID = '11111111-2222-4333-8444-555555555555'
const SESSION = 'cs_test_abc'
const PI = 'pi_test_abc'

function cardOrder(overrides: Record<string, any> = {}) {
  return {
    id: ORDER_ID,
    order_number: 'SP-CARD22',
    access_token: 'f'.repeat(64),
    email: 'buyer@example.com',
    full_name: 'Alice Buyer',
    address_line1: '1 Main St',
    address_line2: null,
    city: 'Austin',
    state: 'TX',
    postal_code: '78701',
    payment_method: 'card',
    device_price_sats: 0,
    shipping_price_sats: 0,
    total_price_sats: 0,
    price_usd_cents: 5000,
    shipping_usd_cents: 600,
    referral_discount_usd_cents: 0,
    referral_discount_sats: 0,
    stripe_checkout_session_id: SESSION,
    stripe_payment_intent_id: null,
    payment_hash: null,
    payment_request: null,
    payment_status: 'pending',
    order_status: 'pending',
    amount_paid_usd_cents: null,
    tax_usd_cents: null,
    refunded_usd_cents: null,
    refunded_at: null,
    dispute_status: null,
    disputed_at: null,
    referrer_id: null,
    created_at: new Date(Date.now() - 20 * 60_000).toISOString(),
    ...overrides,
  }
}

function session(overrides: Record<string, any> = {}): any {
  return {
    id: SESSION,
    object: 'checkout.session',
    client_reference_id: ORDER_ID,
    metadata: { order_id: ORDER_ID, order_number: 'SP-CARD22' },
    mode: 'payment',
    status: 'complete',
    payment_status: 'paid',
    currency: 'usd',
    amount_subtotal: 5000,
    amount_total: 5600,
    total_details: { amount_tax: 0, amount_shipping: 600, amount_discount: 0 },
    payment_intent: PI,
    ...overrides,
  }
}

const event = (type: string, object: any, id = `evt_${Math.random().toString(36).slice(2)}`): any => ({ id, type, data: { object } })

let fake: FakeSupabase
const db = () => fake.adminClient
const order = () => fake.row('pet_orders', ORDER_ID)!

beforeEach(() => {
  process.env.RESEND_API_KEY = 'test-resend'
  process.env.ADMIN_EMAIL = 'admin@example.com'
  h.send.mockClear()
  vi.mocked(sendEmail).mockClear()
  fake = createFakeSupabase({ pet_orders: [cardOrder()], stripe_events: [], referral_rewards: [] }).install()
})

describe('buildCheckoutSessionParams', () => {
  const input = {
    orderId: ORDER_ID, orderNumber: 'SP-CARD22', accessToken: 'tok', email: 'buyer@example.com', fullName: 'Alice Buyer',
    address: { line1: '1 Main St', line2: null, city: 'Austin', state: 'TX', postalCode: '78701' },
    devicePriceUsdCents: 5000, shippingUsdCents: 600, referred: false, taxEnabled: false, now: new Date('2026-12-26T00:00:00Z'),
  }

  it('prices from the server amounts, card only, order id and number as the only metadata, no tax when off', () => {
    const p: any = buildCheckoutSessionParams(input)
    expect(p.mode).toBe('payment')
    expect(p.allowed_payment_method_types).toEqual(['card'])
    expect(p.wallet_options).toEqual({ link: { display: 'never' } })
    expect(p.branding_settings).toEqual({
      display_name: 'Satoshi Pet',
      icon: { type: 'url', url: 'https://www.ganamos.earth/satoshi-pet/icon-512.png' },
      background_color: '#FFF7E8',
      button_color: '#F7931A',
      border_style: 'pill',
      font_family: 'nunito',
    })
    expect(p.custom_text?.submit?.message).toBe('We\u2019ll email you when your Satoshi Pet ships.')
    expect(p.line_items).toHaveLength(1)
    expect(p.line_items[0].price_data).toMatchObject({ currency: 'usd', unit_amount: 5000 })
    expect(p.shipping_options[0].shipping_rate_data.fixed_amount).toEqual({ amount: 600, currency: 'usd' })
    expect(p.client_reference_id).toBe(ORDER_ID)
    expect(p.metadata).toEqual({ order_id: ORDER_ID, order_number: 'SP-CARD22' })
    expect(p.payment_intent_data.metadata).toEqual({ order_id: ORDER_ID, order_number: 'SP-CARD22' })
    expect(p.automatic_tax).toBeUndefined()
    expect(p.customer_email).toBe('buyer@example.com')
    expect(p.shipping_address_collection).toBeUndefined()
    expect(p.allow_promotion_codes).toBeUndefined()
    expect(p.expires_at).toBe(Date.parse('2026-12-26T00:00:00Z') / 1000 + CHECKOUT_SESSION_LIFETIME_SECONDS)
    expect(p.success_url).toBe('https://satoshipet.com/order/SP-CARD22?t=tok')
    expect(p.cancel_url).toBe('https://satoshipet.com/?checkout=cancelled')
    expect(JSON.stringify(p.metadata)).not.toContain('buyer@example.com')
  })

  it('with Stripe Tax on: automatic tax, tax codes, exclusive pricing and the customer', () => {
    const p: any = buildCheckoutSessionParams({ ...input, taxEnabled: true, customerId: 'cus_1' })
    expect(p.automatic_tax).toEqual({ enabled: true })
    expect(p.customer).toBe('cus_1')
    expect(p.customer_email).toBeUndefined()
    expect(p.line_items[0].price_data.product_data.tax_code).toBe('txcd_99999999')
    expect(p.line_items[0].price_data.tax_behavior).toBe('exclusive')
    expect(p.shipping_options[0].shipping_rate_data.tax_code).toBe('txcd_92010001')
  })
})

describe('applyCheckoutSession', () => {
  it('records a complete, paid session once: amounts, payment intent, emails', async () => {
    const r1 = await applyCheckoutSession(db(), session())
    const r2 = await applyCheckoutSession(db(), session())
    expect(r1).toMatchObject({ status: 'paid', newlyPaid: true })
    expect(r2).toMatchObject({ status: 'paid', newlyPaid: false })
    expect(order()).toMatchObject({
      payment_status: 'paid', order_status: 'confirmed', amount_paid_usd_cents: 5600, tax_usd_cents: 0, stripe_payment_intent_id: PI,
    })
    // Buyer confirmation + admin notification, once
    expect(h.send).toHaveBeenCalledTimes(2)
    const subjects = h.send.mock.calls.map((c: any) => c[0].subject)
    expect(subjects).toContain('New Order: SP-CARD22 - $56 by card')
    const buyer = h.send.mock.calls.find((c: any) => c[0].to === 'buyer@example.com')[0]
    expect(buyer.html).toContain('paid by card')
    expect(buyer.html).toContain('$56')
  })

  it('concurrent completed events (webhook retries, cron, the order page) record and email once', async () => {
    fake.latency = fake.barrier(op => op.table === 'pet_orders' && op.op === 'update', 3)
    const results = await Promise.all([1, 2, 3].map(() => applyCheckoutSession(db(), session())))
    expect(results.filter(r => r.status === 'paid' && (r as any).newlyPaid)).toHaveLength(1)
    expect(h.send).toHaveBeenCalledTimes(2)
  })

  it('keeps tax apart from the price: tax recorded, the price must still be covered', async () => {
    await applyCheckoutSession(db(), session({ amount_total: 6062, total_details: { amount_tax: 462 } }))
    expect(order()).toMatchObject({ payment_status: 'paid', amount_paid_usd_cents: 5600, tax_usd_cents: 462 })
  })

  it.each([
    ['underpaid', { amount_total: 5599 }],
    ['tax counted as price', { amount_total: 5600, total_details: { amount_tax: 1 } }],
    ['another currency', { currency: 'eur' }],
    ['not paid', { payment_status: 'unpaid' }],
    ['not a payment', { mode: 'setup' }],
    ['no amount', { amount_total: null }],
  ])('pays nothing when the session is %s', async (_label, overrides) => {
    const r = await applyCheckoutSession(db(), session(overrides))
    expect(r).toMatchObject({ status: 'ignored', reason: 'checks_failed' })
    expect(order().payment_status).toBe('pending')
    expect(h.send).not.toHaveBeenCalled()
  })

  it("pays nothing for a session that isn't the order's own", async () => {
    expect(await applyCheckoutSession(db(), session({ id: 'cs_test_other' }))).toMatchObject({ status: 'ignored', reason: 'session_mismatch' })
    expect(await applyCheckoutSession(db(), session({ metadata: { order_id: '99999999-2222-4333-8444-555555555555' } })))
      .toMatchObject({ status: 'ignored', reason: 'session_mismatch' })
    expect(await applyCheckoutSession(db(), session({ client_reference_id: '99999999-2222-4333-8444-555555555555' })))
      .toMatchObject({ status: 'ignored', reason: 'no_order' })
    expect(await applyCheckoutSession(db(), session({ client_reference_id: 'not-a-uuid' }))).toMatchObject({ status: 'ignored' })
    expect(order().payment_status).toBe('pending')
  })

  it('never marks a Lightning order paid from a card session', async () => {
    fake.tables.pet_orders[0] = { ...cardOrder(), payment_method: 'lightning', payment_hash: 'a'.repeat(64) }
    expect(await applyCheckoutSession(db(), session())).toMatchObject({ status: 'ignored', reason: 'session_mismatch' })
    expect(order().payment_status).toBe('pending')
  })

  it('an expired session expires a pending order (no email); an open one stays pending', async () => {
    expect(await applyCheckoutSession(db(), session({ status: 'open', payment_status: 'unpaid' }))).toMatchObject({ status: 'pending' })
    expect(await applyCheckoutSession(db(), session({ status: 'expired', payment_status: 'unpaid' }))).toMatchObject({ status: 'expired' })
    expect(order().payment_status).toBe('expired')
    expect(h.send).not.toHaveBeenCalled()
  })

  it('paid after the admin cancelled it: recorded, still cancelled, REFUND DUE to the admin only', async () => {
    fake.tables.pet_orders[0].order_status = 'cancelled'
    const r = await applyCheckoutSession(db(), session())
    expect(r).toMatchObject({ status: 'paid', newlyPaid: true })
    expect(order()).toMatchObject({ payment_status: 'paid', order_status: 'cancelled', amount_paid_usd_cents: 5600 })
    expect(h.send).toHaveBeenCalledTimes(1)
    const mail = h.send.mock.calls[0][0]
    expect(mail.to).toBe('admin@example.com')
    expect(mail.subject).toBe('REFUND DUE - paid after cancellation: SP-CARD22 - $56 by card')
    expect(mail.html).toContain('dashboard.stripe.com')
  })

  it('a referred card order asks for the reward at payment (the database answers not_shipped)', async () => {
    fake.tables.pet_orders[0].referrer_id = 'kid-1'
    fake.tables.pet_orders[0].referral_reward_sats = 5000
    const calls: string[] = []
    fake.rpcHandlers.pet_order_referral_reward = (args: any) => {
      calls.push(args.p_order_id)
      return { data: { ok: false, reason: 'not_shipped' }, error: null }
    }
    await applyCheckoutSession(db(), session())
    expect(calls).toEqual([ORDER_ID])
    expect(fake.rows('referral_rewards')).toEqual([])
  })
})

describe('refunds', () => {
  const charge = (overrides: Record<string, any> = {}): any => ({ id: 'ch_1', payment_intent: PI, amount: 5600, amount_refunded: 5600, refunded: true, ...overrides })

  beforeEach(async () => {
    await applyCheckoutSession(db(), session())
    h.send.mockClear()
  })

  it('a full refund of an unshipped order cancels it and sends the refund email once', async () => {
    expect(await applyChargeRefunded(db(), charge())).toMatchObject({ status: 'recorded', detail: 'full_refund_cancelled' })
    expect(order()).toMatchObject({ order_status: 'cancelled', refunded_usd_cents: 5600 })
    expect(order().refunded_at).toBeTruthy()
    expect(order().refund_alerted_at).toBeTruthy()
    expect(sendEmail).toHaveBeenCalledTimes(1)
    const [to, subject, html] = vi.mocked(sendEmail).mock.calls[0]
    expect(to).toBe('admin@example.com')
    expect(subject).toBe('Refund: SP-CARD22 - $56 by card')
    expect(html).toContain('refunded in Stripe')
    // The same event again: nothing new
    expect(await applyChargeRefunded(db(), charge())).toMatchObject({ status: 'unchanged' })
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })

  it('a partial refund is recorded, keeps the order, and tells the admin', async () => {
    expect(await applyChargeRefunded(db(), charge({ amount_refunded: 1000, refunded: false }))).toMatchObject({ detail: 'partial_refund' })
    expect(order()).toMatchObject({ order_status: 'confirmed', refunded_usd_cents: 1000 })
    expect(vi.mocked(sendEmail).mock.calls[0][1]).toBe('Card refund recorded (partial): SP-CARD22')
    // A smaller (older) total never lowers it
    expect(await applyChargeRefunded(db(), charge({ amount_refunded: 500, refunded: false }))).toMatchObject({ status: 'unchanged' })
    expect(order().refunded_usd_cents).toBe(1000)
  })

  it('a full refund after shipping keeps the order shipped and tells the admin', async () => {
    fake.tables.pet_orders[0].order_status = 'shipped'
    await applyChargeRefunded(db(), charge())
    expect(order()).toMatchObject({ order_status: 'shipped', refunded_usd_cents: 5600 })
    expect(vi.mocked(sendEmail).mock.calls[0][1]).toBe('Card refund recorded (order already shipped): SP-CARD22')
  })

  it("a refund for a payment that isn't from one of our sessions is ignored; without a Stripe key it is retried", async () => {
    const stripe = { checkout: { sessions: { list: vi.fn(async () => ({ data: [] })) } } } as any
    expect(await applyChargeRefunded(db(), charge({ payment_intent: 'pi_other' }), stripe)).toMatchObject({ status: 'ignored' })
    expect(stripe.checkout.sessions.list).toHaveBeenCalledWith({ payment_intent: 'pi_other', limit: 1 })
    expect(await applyChargeRefunded(db(), charge({ payment_intent: 'pi_other' }))).toMatchObject({ status: 'error' })
    expect(order().refunded_usd_cents).toBeNull()
  })

  it('a full refund whose cancellation failed is finished on the retry (the amount is already recorded)', async () => {
    let failed = false
    fake.failOp = op => {
      if (!failed && op.table === 'pet_orders' && op.op === 'update' && op.payload?.order_status === 'cancelled') {
        failed = true
        return { message: 'db blip' }
      }
      return null
    }
    expect(await applyChargeRefunded(db(), charge())).toMatchObject({ status: 'error' })
    expect(order()).toMatchObject({ refunded_usd_cents: 5600, order_status: 'confirmed' })
    // Stripe retries the same event: the amount matches, the cancellation still happens
    expect(await applyChargeRefunded(db(), charge())).toMatchObject({ detail: 'full_refund_cancelled' })
    expect(order().order_status).toBe('cancelled')
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(vi.mocked(sendEmail).mock.calls[0][1]).toBe('Refund: SP-CARD22 - $56 by card')
  })

  it('a failed refund email is sent on the retry, and only once', async () => {
    vi.mocked(sendEmail).mockResolvedValueOnce({ success: false } as any)
    await applyChargeRefunded(db(), charge())
    expect(order().order_status).toBe('cancelled')
    expect(order().refund_alerted_at ?? null).toBeNull()
    await applyChargeRefunded(db(), charge())
    await applyChargeRefunded(db(), charge())
    expect(sendEmail).toHaveBeenCalledTimes(2)
    expect(order().refund_alerted_at).toBeTruthy()
  })
})

describe('refund or dispute before the payment is recorded', () => {
  const stripeFor = (sessionOverrides: Record<string, any> = {}) =>
    ({ checkout: { sessions: { list: vi.fn(async () => ({ data: [session(sessionOverrides)] })) } } }) as any
  const charge = (overrides: Record<string, any> = {}): any => ({ id: 'ch_1', payment_intent: PI, amount: 5600, amount_refunded: 5600, refunded: true, ...overrides })

  it('finds the order through its Checkout Session, records the refund, and the late payment never confirms it', async () => {
    const stripe = stripeFor()
    expect(await applyChargeRefunded(db(), charge(), stripe)).toMatchObject({ detail: 'full_refund_cancelled' })
    expect(order()).toMatchObject({ payment_status: 'pending', order_status: 'cancelled', refunded_usd_cents: 5600, stripe_payment_intent_id: PI })

    const r = await applyCheckoutSession(db(), session())
    expect(r).toMatchObject({ status: 'paid', newlyPaid: true })
    expect(order()).toMatchObject({ payment_status: 'paid', order_status: 'cancelled', amount_paid_usd_cents: 5600 })
    // No buyer confirmation; the admin is told it was already refunded
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(h.send.mock.calls[0][0].to).toBe('admin@example.com')
    expect(h.send.mock.calls[0][0].subject).toBe('Paid after cancellation, already refunded: SP-CARD22 - $56 by card')
  })

  it("a session that isn't the order's own is not trusted", async () => {
    expect(await applyChargeRefunded(db(), charge(), stripeFor({ id: 'cs_test_other' }))).toMatchObject({ status: 'ignored', detail: 'session_mismatch' })
    expect(await applyChargeRefunded(db(), charge(), stripeFor({ metadata: { order_id: '99999999-2222-4333-8444-555555555555' } })))
      .toMatchObject({ status: 'ignored', detail: 'session_mismatch' })
    expect(order()).toMatchObject({ refunded_usd_cents: null, stripe_payment_intent_id: null, order_status: 'pending' })
  })

  it('Stripe unreachable: an error, so the event stays unprocessed and is retried', async () => {
    const stripe = { checkout: { sessions: { list: vi.fn(async () => { throw new Error('network') }) } } } as any
    const e = event('charge.refunded', charge(), 'evt_early_refund')
    await expect(processStripeEvent(db(), e, stripe)).rejects.toThrow()
    expect(fake.rows('stripe_events')[0].processed_at ?? null).toBeNull()
    expect(await processStripeEvent(db(), e, stripeFor())).toMatchObject({ duplicate: false, outcome: 'recorded' })
    expect(order().order_status).toBe('cancelled')
  })

  it('a dispute is recorded the same way; the late payment is recorded with the dispute kept', async () => {
    const d: any = { id: 'dp_1', payment_intent: PI, status: 'needs_response' }
    expect(await applyDispute(db(), d, 'created', stripeFor())).toMatchObject({ status: 'recorded' })
    await applyCheckoutSession(db(), session())
    expect(order()).toMatchObject({ payment_status: 'paid', dispute_status: 'needs_response' })
    expect(disputeAllowsShipping(order().dispute_status)).toBe(false)
  })
})

describe('disputes', () => {
  const dispute = (status: string): any => ({ id: 'dp_1', payment_intent: PI, status, charge: 'ch_1' })

  beforeEach(async () => {
    await applyCheckoutSession(db(), session())
    h.send.mockClear()
  })

  it('records the dispute, emails "do not ship" for an unshipped order, and records the close', async () => {
    expect(await applyDispute(db(), dispute('needs_response'), 'created')).toMatchObject({ status: 'recorded' })
    expect(order()).toMatchObject({ dispute_status: 'needs_response' })
    expect(order().disputed_at).toBeTruthy()
    expect(vi.mocked(sendEmail).mock.calls[0][1]).toBe('Card dispute opened: do not ship: SP-CARD22')
    expect(disputeAllowsShipping(order().dispute_status)).toBe(false)

    const firstAt = order().disputed_at
    expect(await applyDispute(db(), dispute('lost'), 'closed')).toMatchObject({ status: 'recorded' })
    expect(order()).toMatchObject({ dispute_status: 'lost', disputed_at: firstAt })
    expect(disputeAllowsShipping('lost')).toBe(false)
    expect(disputeAllowsShipping('won')).toBe(true)
    expect(disputeAllowsShipping(null)).toBe(true)
  })

  it('a late or retried "created" event never reopens a closed dispute', async () => {
    await applyDispute(db(), dispute('needs_response'), 'created')
    await applyDispute(db(), dispute('won'), 'closed')
    vi.mocked(sendEmail).mockClear()
    expect(await applyDispute(db(), dispute('needs_response'), 'created')).toMatchObject({ status: 'unchanged', detail: 'terminal' })
    expect(await applyDispute(db(), dispute('warning_needs_response'), 'created')).toMatchObject({ status: 'unchanged' })
    expect(order().dispute_status).toBe('won')
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('a dispute closed concurrently with a stale update keeps the final status (compare and swap)', async () => {
    await applyDispute(db(), dispute('needs_response'), 'created')
    let raced = false
    fake.beforeOp = op => {
      if (!raced && op.table === 'pet_orders' && op.op === 'update' && op.payload?.dispute_status === 'under_review') {
        raced = true
        fake.tables.pet_orders[0].dispute_status = 'lost'
      }
    }
    expect(await applyDispute(db(), dispute('under_review'), 'created')).toMatchObject({ status: 'unchanged', detail: 'terminal' })
    expect(order().dispute_status).toBe('lost')
  })

  it('the same dispute status again changes nothing and sends nothing', async () => {
    await applyDispute(db(), dispute('needs_response'), 'created')
    vi.mocked(sendEmail).mockClear()
    expect(await applyDispute(db(), dispute('needs_response'), 'created')).toMatchObject({ status: 'unchanged' })
    expect(sendEmail).not.toHaveBeenCalled()
  })
})

describe('processStripeEvent (the event log)', () => {
  it('applies an event once; a repeat delivery is a duplicate', async () => {
    const e = event('checkout.session.completed', session(), 'evt_1')
    expect(await processStripeEvent(db(), e)).toEqual({ duplicate: false, outcome: 'paid' })
    expect(await processStripeEvent(db(), e)).toEqual({ duplicate: true, outcome: 'duplicate' })
    expect(fake.rows('stripe_events')).toHaveLength(1)
    expect(fake.rows('stripe_events')[0]).toMatchObject({ id: 'evt_1', type: 'checkout.session.completed' })
    expect(fake.rows('stripe_events')[0].processed_at).toBeTruthy()
    expect(h.send).toHaveBeenCalledTimes(2)
  })

  it('a failure leaves the event unprocessed and throws, so Stripe retries', async () => {
    fake.failOp = op => (op.table === 'pet_orders' && op.op === 'select' ? { message: 'db down' } : null)
    await expect(processStripeEvent(db(), event('checkout.session.completed', session(), 'evt_2'))).rejects.toThrow()
    expect(fake.rows('stripe_events')[0].processed_at ?? null).toBeNull()
    fake.failOp = () => null
    expect(await processStripeEvent(db(), event('checkout.session.completed', session(), 'evt_2'))).toEqual({ duplicate: false, outcome: 'paid' })
  })

  it('a failed check is logged and processed (no retry), with nothing paid', async () => {
    expect(await processStripeEvent(db(), event('checkout.session.completed', session({ amount_total: 1 }), 'evt_3')))
      .toEqual({ duplicate: false, outcome: 'ignored:checks_failed' })
    expect(order().payment_status).toBe('pending')
  })

  it('other event types are not logged or applied', async () => {
    expect(await processStripeEvent(db(), event('customer.created', {}, 'evt_4'))).toEqual({ duplicate: false, outcome: 'unhandled' })
    expect(fake.rows('stripe_events')).toHaveLength(0)
  })

  it('expired, refunded and dispute events go to their handlers', async () => {
    expect((await processStripeEvent(db(), event('checkout.session.expired', session({ status: 'expired', payment_status: 'unpaid' })))).outcome).toBe('expired')
    expect(order().payment_status).toBe('expired')
  })
})

describe('reconcile fallback and the order page check', () => {
  const stripeWith = (s: any) => ({ checkout: { sessions: { retrieve: vi.fn(async () => s) } } }) as any

  it('looks up pending card orders older than 10 minutes and records them with the same checks', async () => {
    fake.tables.pet_orders.push(cardOrder({ id: 'aaaaaaaa-2222-4333-8444-555555555555', stripe_checkout_session_id: 'cs_new', created_at: new Date().toISOString() }))
    const stripe = stripeWith(session())
    const summary = await reconcilePendingCardOrders(db(), stripe)
    expect(summary).toMatchObject({ checked: 1, paid: 1 })
    expect(stripe.checkout.sessions.retrieve).toHaveBeenCalledWith(SESSION)
    expect(order().payment_status).toBe('paid')
  })

  it('counts a Stripe error without changing the order', async () => {
    const stripe = { checkout: { sessions: { retrieve: vi.fn(async () => { throw new Error('network') }) } } } as any
    expect(await reconcilePendingCardOrders(db(), stripe)).toMatchObject({ checked: 1, errors: 1 })
    expect(order().payment_status).toBe('pending')
  })

  it('the order page check records a paid session, and does nothing for a paid order', async () => {
    const stripe = stripeWith(session())
    expect(await syncCardOrderFromStripe(db(), stripe, order())).toMatchObject({ status: 'paid', newlyPaid: true })
    expect(await syncCardOrderFromStripe(db(), stripe, order())).toMatchObject({ status: 'paid', newlyPaid: false })
    expect(stripe.checkout.sessions.retrieve).toHaveBeenCalledTimes(1)
  })
})
