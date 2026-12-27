import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * createPetCardCheckout and checkPetCardPayment: the server-side USD price,
 * the friend discount from a validated referrer, AK/HI shipping, the rate
 * limits, the kill switch, Stripe Tax, and failures that leave nothing to
 * pay. The Stripe SDK is a recording stand-in (stripe.com is never called).
 */

const h = vi.hoisted(() => ({
  ip: '203.0.113.1',
  cookie: null as string | null,
  stripe: null as any,
}))

vi.mock('next/headers', () => ({
  headers: vi.fn(() => new Map([['x-forwarded-for', h.ip]])),
  cookies: vi.fn(() => ({ get: (name: string) => (name === 'sp_ref' && h.cookie !== null ? { name, value: h.cookie } : undefined) })),
}))
vi.mock('@/lib/lightning', () => ({ checkInvoice: vi.fn(), createInvoice: vi.fn() }))
vi.mock('resend', () => ({ Resend: vi.fn().mockImplementation(() => ({ emails: { send: vi.fn(async () => ({ data: {}, error: null })) } })) }))
vi.mock('stripe', () => {
  // lib/stripe.ts keeps one client: delegate to this test's stand-in
  const Stripe = vi.fn().mockImplementation(() => new Proxy({}, { get: (_t, k) => h.stripe[k] }))
  return { default: Stripe }
})

import { createPetCardCheckout, checkPetCardPayment, createPetOrder } from '@/app/actions/pet-order-actions'
import { createInvoice } from '@/lib/lightning'
import { hashClientIp } from '@/lib/pet-orders'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'
import { PET_LIST_PRICE_USD_CENTS, REFERRAL_DISCOUNT_USD_CENTS, SHIPPING_AK_HI_USD_CENTS, SHIPPING_US_USD_CENTS } from '@/lib/pet-order-constants'

const KID = '11111111-1111-4111-8111-111111111111'
const shipping = { email: 'friend@example.com', fullName: 'Pat Friend', addressLine1: '1 Main St', city: 'Austin', state: 'TX', postalCode: '78701' }

let fake: FakeSupabase
let ipN = 0
let sessionN = 0

function makeStripe() {
  return {
    checkout: {
      sessions: {
        create: vi.fn(async (params: any, opts: any) => {
          sessionN++
          return { id: `cs_test_${sessionN}`, url: `https://checkout.stripe.com/c/pay/cs_test_${sessionN}`, expires_at: params.expires_at, _params: params, _opts: opts }
        }),
        expire: vi.fn(async () => ({})),
        retrieve: vi.fn(),
      },
    },
    customers: { create: vi.fn(async () => ({ id: 'cus_test_1' })) },
  }
}

function enableCards() {
  process.env.CARD_CHECKOUT_ENABLED = 'true'
  process.env.STRIPE_SECRET_KEY = 'rk_test_123'
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test'
}

beforeEach(() => {
  h.ip = `198.51.100.${++ipN % 250}`
  h.cookie = null
  h.stripe = makeStripe()
  enableCards()
  delete process.env.STRIPE_TAX_ENABLED
  fake = createFakeSupabase({
    pet_orders: [],
    // $100,000: $3 = 3,000 sats
    // Newest first; the earlier reading passes the price feed jump check
    bitcoin_prices: [{ id: 'p1', currency: 'USD', price: '100000.00', created_at: new Date().toISOString() }, { id: 'p0', currency: 'USD', price: '100000.00', created_at: new Date(Date.now() - 30 * 60_000).toISOString() }],
    profiles: [{ id: KID, username: 'kiddo', name: 'Robin Smith', email: 'child-1@ganamos.app', status: 'active' }],
    devices: [{ id: 'dev-1', user_id: KID, pet_name: 'Chewy', pet_type: 'dog', status: 'paired', created_at: '2026-12-01T00:00:00Z' }],
    pet_outfits: [],
  }).install()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

const created = () => h.stripe.checkout.sessions.create.mock.calls.map((c: any) => c[0])

describe('createPetCardCheckout: price', () => {
  it('the list price plus $6 shipping, priced by the server; the order is stored with its session and no sats', async () => {
    const r = await createPetCardCheckout(shipping)
    expect(r).toMatchObject({ success: true, checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_1', totalUsdCents: PET_LIST_PRICE_USD_CENTS + SHIPPING_US_USD_CENTS })
    expect(r).not.toHaveProperty('accessToken')
    const params = created()[0]
    expect(params.line_items[0].price_data.unit_amount).toBe(PET_LIST_PRICE_USD_CENTS)
    expect(params.line_items[0].price_data.unit_amount).toBe(3300) // $33
    expect(params.shipping_options[0].shipping_rate_data.fixed_amount.amount).toBe(SHIPPING_US_USD_CENTS)
    const row = fake.tables.pet_orders[0]
    expect(row).toMatchObject({
      payment_method: 'card', payment_status: 'pending', order_status: 'pending',
      price_usd_cents: PET_LIST_PRICE_USD_CENTS, shipping_usd_cents: SHIPPING_US_USD_CENTS, referral_discount_usd_cents: 0,
      device_price_sats: 0, shipping_price_sats: 0, total_price_sats: 0,
      stripe_checkout_session_id: 'cs_test_1', referrer_id: null, referral_reward_sats: null,
    })
    expect(row.payment_hash).toBeUndefined()
    expect(params.client_reference_id).toBe(row.id)
    expect(params.success_url).toBe(`https://satoshipet.com/order/${row.order_number}?t=${row.access_token}`)
    // Idempotency key: the new order's id
    expect(h.stripe.checkout.sessions.create.mock.calls[0][1]).toEqual({ idempotencyKey: `pet-order-${row.id}` })
    expect(params.automatic_tax).toBeUndefined()
    expect(h.stripe.customers.create).not.toHaveBeenCalled()
  })

  it('ignores any price sent by the browser', async () => {
    await createPetCardCheckout({ ...shipping, price: 1, total: 1, price_usd_cents: 1, devicePriceUsdCents: 1 } as any)
    expect(created()[0].line_items[0].price_data.unit_amount).toBe(PET_LIST_PRICE_USD_CENTS)
    expect(fake.tables.pet_orders[0].price_usd_cents).toBe(PET_LIST_PRICE_USD_CENTS)
  })

  it("a valid kid's link: $3 off, the referrer recorded, the $3 reward stored in sats at the rate", async () => {
    const r = await createPetCardCheckout({ ...shipping, referral: 'kiddo' })
    expect(r.success).toBe(true)
    expect(created()[0].line_items[0].price_data.unit_amount).toBe(PET_LIST_PRICE_USD_CENTS - REFERRAL_DISCOUNT_USD_CENTS)
    expect(created()[0].line_items[0].price_data.unit_amount).toBe(3000) // $33 less $3
    expect(fake.tables.pet_orders[0]).toMatchObject({
      price_usd_cents: PET_LIST_PRICE_USD_CENTS - REFERRAL_DISCOUNT_USD_CENTS,
      referral_discount_usd_cents: REFERRAL_DISCOUNT_USD_CENTS,
      referrer_id: KID,
      referral_reward_sats: 3000,
      bitcoin_price_usd: 100000,
    })
  })

  it('an unknown or forged referrer gets no discount', async () => {
    for (const referral of ['nobody', '../admin', 'KIDDO; drop']) {
      await createPetCardCheckout({ ...shipping, referral })
    }
    expect(fake.tables.pet_orders.every((o) => o.price_usd_cents === PET_LIST_PRICE_USD_CENTS && o.referrer_id === null)).toBe(true)
  })

  it('Alaska and Hawaii pay $11 shipping', async () => {
    await createPetCardCheckout({ ...shipping, state: 'AK', postalCode: '99501' })
    await createPetCardCheckout({ ...shipping, email: 'b@example.com', state: 'HI', postalCode: '96801' })
    expect(created().map((p: any) => p.shipping_options[0].shipping_rate_data.fixed_amount.amount)).toEqual([SHIPPING_AK_HI_USD_CENTS, SHIPPING_AK_HI_USD_CENTS])
    expect(fake.tables.pet_orders.map((o) => o.shipping_usd_cents)).toEqual([SHIPPING_AK_HI_USD_CENTS, SHIPPING_AK_HI_USD_CENTS])
  })

  it('no usable BTC/USD rate: the card order still goes ahead, the reward amount is left for shipping time', async () => {
    fake.tables.bitcoin_prices = []
    const r = await createPetCardCheckout({ ...shipping, referral: 'kiddo' })
    expect(r.success).toBe(true)
    expect(fake.tables.pet_orders[0]).toMatchObject({ referrer_id: KID, referral_reward_sats: null, bitcoin_price_usd: null })
  })

  it('a bitcoin price jump of more than 10%: no reward is stored at that rate (left for shipping time)', async () => {
    fake.tables.bitcoin_prices[0].price = '150000.00'
    const r = await createPetCardCheckout({ ...shipping, referral: 'kiddo' })
    expect(r.success).toBe(true)
    expect(fake.tables.pet_orders[0]).toMatchObject({ referrer_id: KID, referral_reward_sats: null, bitcoin_price_usd: null })
  })

  it('with Stripe Tax on: a customer with our address and automatic tax', async () => {
    process.env.STRIPE_TAX_ENABLED = 'true'
    await createPetCardCheckout(shipping)
    expect(h.stripe.customers.create).toHaveBeenCalledTimes(1)
    const [customer, opts] = h.stripe.customers.create.mock.calls[0]
    expect(customer.address).toMatchObject({ line1: '1 Main St', state: 'TX', postal_code: '78701', country: 'US' })
    expect(opts.idempotencyKey).toMatch(/^pet-order-customer-/)
    expect(created()[0]).toMatchObject({ customer: 'cus_test_1', automatic_tax: { enabled: true } })
  })

  it('invalid shipping details are refused before Stripe', async () => {
    const r = await createPetCardCheckout({ ...shipping, state: 'ZZ' })
    expect(r.success).toBe(false)
    expect(h.stripe.checkout.sessions.create).not.toHaveBeenCalled()
    expect(fake.tables.pet_orders).toHaveLength(0)
  })
})

describe('createPetCardCheckout: kill switch and failures', () => {
  it.each([
    ['the switch is off', () => { delete process.env.CARD_CHECKOUT_ENABLED }],
    ['the switch is not exactly "true"', () => { process.env.CARD_CHECKOUT_ENABLED = '1' }],
    ['no secret key', () => { delete process.env.STRIPE_SECRET_KEY }],
    ['no webhook secret', () => { delete process.env.STRIPE_WEBHOOK_SECRET }],
  ])('refused when %s: no Stripe call, no order', async (_label, setup) => {
    setup()
    const r = await createPetCardCheckout(shipping)
    expect(r).toMatchObject({ success: false })
    expect(r.error).toMatch(/Card payment isn't available/)
    expect(h.stripe.checkout.sessions.create).not.toHaveBeenCalled()
    expect(fake.tables.pet_orders).toHaveLength(0)
  })

  it('bitcoin orders work as before with none of the Stripe settings', async () => {
    delete process.env.CARD_CHECKOUT_ENABLED
    delete process.env.STRIPE_SECRET_KEY
    delete process.env.STRIPE_WEBHOOK_SECRET
    vi.mocked(createInvoice).mockResolvedValue({ success: true, paymentRequest: 'lnbcfake', rHash: 'a'.repeat(64) } as any)
    const r = await createPetOrder(shipping)
    expect(r.success).toBe(true)
    expect(fake.tables.pet_orders[0].payment_method).toBeUndefined() // the database default: lightning
  })

  it('a Stripe API failure leaves no order and nothing to pay', async () => {
    h.stripe.checkout.sessions.create.mockRejectedValueOnce(new Error('api down'))
    const r = await createPetCardCheckout(shipping)
    expect(r).toMatchObject({ success: false })
    expect(fake.tables.pet_orders).toHaveLength(0)
  })

  it('a session without a usable URL is refused', async () => {
    h.stripe.checkout.sessions.create.mockResolvedValueOnce({ id: 'cs_x', url: null, expires_at: 1 })
    expect(await createPetCardCheckout(shipping)).toMatchObject({ success: false })
    expect(fake.tables.pet_orders).toHaveLength(0)
  })

  it('if the order cannot be stored, the session is expired and no URL is returned', async () => {
    fake.failOp = (op) => (op.table === 'pet_orders' && op.op === 'insert' ? { message: 'insert failed' } : null)
    const r = await createPetCardCheckout(shipping)
    expect(r).toMatchObject({ success: false })
    expect(r.checkoutUrl).toBeUndefined()
    const sessionId = (await h.stripe.checkout.sessions.create.mock.results[0].value).id
    expect(h.stripe.checkout.sessions.expire).toHaveBeenCalledWith(sessionId)
  })
})

describe('createPetCardCheckout: rate limits (shared with bitcoin orders)', () => {
  it('five orders an hour per email, card and bitcoin together', async () => {
    for (let i = 0; i < 5; i++) {
      fake.tables.pet_orders.push({ id: `o${i}`, email: 'friend@example.com', created_at: new Date().toISOString(), client_ip_hash: `x${i}` })
    }
    const r = await createPetCardCheckout(shipping)
    expect(r.error).toMatch(/Too many orders/)
    expect(h.stripe.checkout.sessions.create).not.toHaveBeenCalled()
  })

  it('ten orders an hour per network (hashed IP)', async () => {
    h.ip = '192.0.2.250'
    for (let i = 0; i < 10; i++) {
      fake.tables.pet_orders.push({ id: `n${i}`, email: `p${i}@example.com`, created_at: new Date().toISOString(), client_ip_hash: hashClientIp(h.ip) })
    }
    const r = await createPetCardCheckout(shipping)
    expect(r.error).toMatch(/Too many orders/)
    expect(h.stripe.checkout.sessions.create).not.toHaveBeenCalled()
  })
})

describe('checkPetCardPayment', () => {
  async function placeOrder() {
    await createPetCardCheckout(shipping)
    return fake.tables.pet_orders[0]
  }

  it('needs the access token, and records a paid session found in Stripe', async () => {
    const row = await placeOrder()
    expect(await checkPetCardPayment(row.order_number, 'wrong')).toMatchObject({ success: false, error: 'Order not found' })
    h.stripe.checkout.sessions.retrieve.mockResolvedValue({
      id: row.stripe_checkout_session_id, client_reference_id: row.id, metadata: { order_id: row.id }, mode: 'payment', status: 'complete',
      payment_status: 'paid', currency: 'usd', amount_total: row.price_usd_cents + row.shipping_usd_cents, total_details: { amount_tax: 0 }, payment_intent: 'pi_1',
    })
    expect(await checkPetCardPayment(row.order_number, row.access_token)).toEqual({ success: true, paid: true })
    expect(fake.tables.pet_orders[0].payment_status).toBe('paid')
  })

  it('a complete but unpaid session (a bank payment clearing) is reported as processing, so the page stops checking', async () => {
    const row = await placeOrder()
    h.stripe.checkout.sessions.retrieve.mockResolvedValue({
      id: row.stripe_checkout_session_id, client_reference_id: row.id, metadata: { order_id: row.id }, mode: 'payment', status: 'complete',
      payment_status: 'unpaid', currency: 'usd', amount_total: row.price_usd_cents + row.shipping_usd_cents, total_details: { amount_tax: 0 }, payment_intent: 'pi_1',
    })
    expect(await checkPetCardPayment(row.order_number, row.access_token)).toEqual({ success: true, paid: false, processing: true })
    expect(fake.tables.pet_orders[0]).toMatchObject({ payment_status: 'processing', stripe_payment_intent_id: 'pi_1' })
    // Once recorded, answered from the database (no Stripe call)
    h.stripe.checkout.sessions.retrieve.mockClear()
    expect(await checkPetCardPayment(row.order_number, row.access_token)).toEqual({ success: true, paid: false, processing: true })
    expect(h.stripe.checkout.sessions.retrieve).not.toHaveBeenCalled()
    // Failed: a final unpaid state
    fake.tables.pet_orders[0].payment_status = 'failed'
    expect(await checkPetCardPayment(row.order_number, row.access_token)).toEqual({ success: true, paid: false, expired: true })
  })

  it('an open session stays pending; a Lightning order is not found here', async () => {
    const row = await placeOrder()
    h.stripe.checkout.sessions.retrieve.mockResolvedValue({ id: row.stripe_checkout_session_id, client_reference_id: row.id, status: 'open', payment_status: 'unpaid' })
    expect(await checkPetCardPayment(row.order_number, row.access_token)).toEqual({ success: true, paid: false })
    fake.tables.pet_orders[0].payment_method = 'lightning'
    expect(await checkPetCardPayment(row.order_number, row.access_token)).toMatchObject({ success: false })
  })
})
