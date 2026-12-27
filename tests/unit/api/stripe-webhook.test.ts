import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import Stripe from 'stripe'

/**
 * POST /api/stripe/webhook: signatures built offline with
 * Stripe.webhooks.generateTestHeaderString (stripe.com is never called).
 * The event handling itself is lib/pet-card-checkout.ts (its own tests);
 * here: refuse anything unsigned, apply a verified event once, retry on
 * failure.
 */

const h = vi.hoisted(() => ({ send: null as any }))
vi.mock('resend', () => {
  h.send = vi.fn(async () => ({ data: { id: 'email-1' }, error: null }))
  return { Resend: vi.fn().mockImplementation(() => ({ emails: { send: h.send } })) }
})
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn(async () => ({ success: true })) }))

import { POST } from '@/app/api/stripe/webhook/route'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const SECRET = 'whsec_test_secret'
const ORDER_ID = '11111111-2222-4333-8444-555555555555'

function completedEvent(id = 'evt_test_1', overrides: Record<string, any> = {}) {
  return {
    id,
    object: 'event',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_abc', object: 'checkout.session', client_reference_id: ORDER_ID,
        metadata: { order_id: ORDER_ID, order_number: 'SP-CARD22' }, mode: 'payment', status: 'complete',
        payment_status: 'paid', currency: 'usd', amount_total: 5600, total_details: { amount_tax: 0 },
        payment_intent: 'pi_test_abc', ...overrides,
      },
    },
  }
}

function signedRequest(payload: string, opts: { secret?: string; signature?: string | null } = {}) {
  const signature = opts.signature !== undefined
    ? opts.signature
    : Stripe.webhooks.generateTestHeaderString({ payload, secret: opts.secret ?? SECRET })
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (signature !== null) headers['stripe-signature'] = signature
  return new NextRequest('http://localhost/api/stripe/webhook', { method: 'POST', body: payload, headers })
}

let fake: FakeSupabase

beforeEach(() => {
  process.env.STRIPE_WEBHOOK_SECRET = SECRET
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost:54321'
  process.env.SUPABASE_SECRET_API_KEY = 'service-key'
  process.env.RESEND_API_KEY = 'test-resend'
  process.env.ADMIN_EMAIL = 'admin@example.com'
  h.send.mockClear()
  fake = createFakeSupabase({
    stripe_events: [],
    pet_orders: [{
      id: ORDER_ID, order_number: 'SP-CARD22', access_token: 'f'.repeat(64), email: 'buyer@example.com', full_name: 'Alice',
      address_line1: '1 Main St', city: 'Austin', state: 'TX', postal_code: '78701',
      payment_method: 'card', stripe_checkout_session_id: 'cs_test_abc', price_usd_cents: 5000, shipping_usd_cents: 600,
      device_price_sats: 0, shipping_price_sats: 0, total_price_sats: 0, payment_status: 'pending', order_status: 'pending',
      created_at: new Date().toISOString(),
    }],
  }).install()
})

describe('POST /api/stripe/webhook', () => {
  it('refuses everything when STRIPE_WEBHOOK_SECRET is not set', async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET
    const res = await POST(signedRequest(JSON.stringify(completedEvent())))
    expect(res.status).toBe(503)
    expect(fake.row('pet_orders', ORDER_ID)!.payment_status).toBe('pending')
  })

  it('rejects a missing, malformed, wrong-secret or tampered signature with 400', async () => {
    const payload = JSON.stringify(completedEvent())
    for (const req of [
      signedRequest(payload, { signature: null }),
      signedRequest(payload, { signature: 'garbage' }),
      signedRequest(payload, { secret: 'whsec_other' }),
      // Signed for one body, sent with another (a raised amount)
      new NextRequest('http://localhost/api/stripe/webhook', {
        method: 'POST',
        body: payload.replace('"amount_total":5600', '"amount_total":999999'),
        headers: { 'stripe-signature': Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET }) },
      }),
    ]) {
      expect((await POST(req)).status).toBe(400)
    }
    // An old timestamp (replay) is refused too
    const old = Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET, timestamp: Math.floor(Date.now() / 1000) - 3600 })
    expect((await POST(signedRequest(payload, { signature: old }))).status).toBe(400)
    expect(fake.row('pet_orders', ORDER_ID)!.payment_status).toBe('pending')
    expect(fake.rows('stripe_events')).toHaveLength(0)
  })

  it('applies a verified event once; the same event again is acknowledged and changes nothing', async () => {
    const payload = JSON.stringify(completedEvent())
    const r1 = await POST(signedRequest(payload))
    expect(r1.status).toBe(200)
    expect(fake.row('pet_orders', ORDER_ID)).toMatchObject({ payment_status: 'paid', amount_paid_usd_cents: 5600 })
    expect(h.send).toHaveBeenCalledTimes(2)
    const r2 = await POST(signedRequest(payload))
    expect(r2.status).toBe(200)
    expect(h.send).toHaveBeenCalledTimes(2)
  })

  it('a verified event that fails its checks is acknowledged and pays nothing', async () => {
    const res = await POST(signedRequest(JSON.stringify(completedEvent('evt_bad', { currency: 'eur' }))))
    expect(res.status).toBe(200)
    expect(fake.row('pet_orders', ORDER_ID)!.payment_status).toBe('pending')
  })

  it('answers 500 when processing fails, so Stripe retries', async () => {
    fake.failOp = op => (op.table === 'pet_orders' ? { message: 'db down' } : null)
    const res = await POST(signedRequest(JSON.stringify(completedEvent('evt_retry'))))
    expect(res.status).toBe(500)
    fake.failOp = () => null
    expect((await POST(signedRequest(JSON.stringify(completedEvent('evt_retry'))))).status).toBe(200)
    expect(fake.row('pet_orders', ORDER_ID)!.payment_status).toBe('paid')
  })

  it('a bank payment: completed unpaid is recorded as processing, then the verified succeeded event marks it paid', async () => {
    expect((await POST(signedRequest(JSON.stringify(completedEvent('evt_bank_c', { payment_status: 'unpaid' }))))).status).toBe(200)
    expect(fake.row('pet_orders', ORDER_ID)).toMatchObject({ payment_status: 'processing', stripe_payment_intent_id: 'pi_test_abc' })
    expect(h.send).toHaveBeenCalledTimes(1)
    const succeeded = { ...completedEvent('evt_bank_s'), type: 'checkout.session.async_payment_succeeded' }
    expect((await POST(signedRequest(JSON.stringify(succeeded)))).status).toBe(200)
    expect(fake.row('pet_orders', ORDER_ID)).toMatchObject({ payment_status: 'paid', order_status: 'confirmed' })
    expect(h.send).toHaveBeenCalledTimes(3)
    // An unsigned succeeded event is refused
    const forged = { ...completedEvent('evt_forged'), type: 'checkout.session.async_payment_succeeded' }
    expect((await POST(signedRequest(JSON.stringify(forged), { signature: 'garbage' }))).status).toBe(400)
  })

  it('a verified failed event cancels the clearing order', async () => {
    await POST(signedRequest(JSON.stringify(completedEvent('evt_bank_c2', { payment_status: 'unpaid' }))))
    const failed = { ...completedEvent('evt_bank_f', { payment_status: 'unpaid' }), type: 'checkout.session.async_payment_failed' }
    expect((await POST(signedRequest(JSON.stringify(failed)))).status).toBe(200)
    expect(fake.row('pet_orders', ORDER_ID)).toMatchObject({ payment_status: 'failed', order_status: 'cancelled' })
  })

  it('acknowledges event types it does not handle', async () => {
    const res = await POST(signedRequest(JSON.stringify({ id: 'evt_x', object: 'event', type: 'customer.created', data: { object: {} } })))
    expect(res.status).toBe(200)
  })
})
