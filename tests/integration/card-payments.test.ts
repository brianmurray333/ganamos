/**
 * Integration: card payments (20261226000000_card_payments.sql) against the
 * real database.
 *
 * A card order is priced in US cents (price_usd_cents + shipping_usd_cents)
 * with its sats columns at 0. markPetOrderPaid records a card payment by the
 * order's id and its Checkout Session, once. Its referral reward is decided
 * when it ships, not when it is paid ('not_shipped' writes no row), and is
 * skipped when the payment was refunded or disputed first. Lightning orders
 * keep their rules (tests/integration/referrals.test.ts).
 */
import { describe, it, expect, afterEach } from 'vitest'
import { getServiceClient, getAnonClient, getAuthenticatedClient, seedUser, queryDB, queryOne } from './helpers'
import { markPetOrderPaid, PET_ORDER_COLUMNS } from '@/lib/pet-orders'
import { shipPetOrder } from '@/lib/pet-order-shipping'
import { sweepReferralRewards } from '@/lib/referrals'

const createdOrders: string[] = []
const createdPrices: string[] = []

afterEach(async () => {
  if (createdOrders.length) {
    await queryDB('DELETE FROM referral_rewards WHERE order_id = ANY($1::uuid[])', [createdOrders])
    await queryDB('DELETE FROM pet_orders WHERE id = ANY($1::uuid[])', [createdOrders])
    createdOrders.length = 0
  }
  if (createdPrices.length) {
    await queryDB('DELETE FROM bitcoin_prices WHERE id = ANY($1::uuid[])', [createdPrices])
    createdPrices.length = 0
  }
})

const orderNumber = () => `SP-C${crypto.randomUUID().slice(0, 8).toUpperCase()}`
const sessionId = () => `cs_test_${crypto.randomUUID().replace(/-/g, '')}`

/** A card order: $45 device (friend price) + $6 shipping */
async function seedCardOrder(referrerId: string | null, o: {
  email?: string
  paymentStatus?: string
  orderStatus?: string
  amountPaidUsdCents?: number | null
  rewardSats?: number | null
  shipped?: boolean
  refunded?: boolean
  disputed?: boolean
} = {}) {
  const session = sessionId()
  const paid = (o.paymentStatus ?? 'paid') === 'paid'
  const row = await queryOne<{ id: string }>(
    `INSERT INTO pet_orders (order_number, email, full_name, address_line1, city, state, postal_code,
       device_price_sats, shipping_price_sats, total_price_sats, payment_status, order_status,
       paid_at, is_preorder, referrer_id, referral_discount_sats, referral_reward_sats,
       payment_method, price_usd_cents, shipping_usd_cents, referral_discount_usd_cents,
       stripe_checkout_session_id, amount_paid_usd_cents, tax_usd_cents,
       shipped_at, refunded_usd_cents, refunded_at, dispute_status, disputed_at)
     VALUES ($1, $2, 'Pat Friend', '1 Main St', 'Austin', 'TX', '78701', 0, 0, 0, $3, $4,
       $5, FALSE, $6, 0, $7, 'card', 4500, 600, $8, $9, $10, $11, $12, $13, $14, $15, $16)
     RETURNING id`,
    [
      orderNumber(), o.email ?? 'friend@example.com', o.paymentStatus ?? 'paid',
      o.orderStatus ?? (o.shipped ? 'shipped' : paid ? 'confirmed' : 'pending'),
      paid ? new Date().toISOString() : null,
      referrerId,
      o.rewardSats === undefined ? (referrerId ? 10000 : null) : o.rewardSats,
      referrerId ? 500 : 0,
      session,
      o.amountPaidUsdCents === undefined ? (paid ? 5100 : null) : o.amountPaidUsdCents,
      paid ? 0 : null,
      o.shipped ? new Date().toISOString() : null,
      o.refunded ? 5100 : null,
      o.refunded ? new Date().toISOString() : null,
      o.disputed ? 'needs_response' : null,
      o.disputed ? new Date().toISOString() : null,
    ]
  )
  createdOrders.push(row.id)
  return { id: row.id, session }
}

async function seedKid() {
  const id = crypto.randomUUID()
  return seedUser({ id, email: `kid-${id.slice(0, 8)}@ganamos.app`, balance: 0, petCoins: 0 })
}

const reward = (orderId: string) => getServiceClient().rpc('pet_order_referral_reward' as any, { p_order_id: orderId })

async function rewardRow(orderId: string) {
  return (await queryDB<{ status: string; reason: string | null; amount_sats: number }>(
    'SELECT status, reason, amount_sats FROM referral_rewards WHERE order_id = $1', [orderId]
  ))[0]
}

async function money(userId: string) {
  return queryOne<{ balance: number; pet_coins: number }>('SELECT balance, pet_coins FROM profiles WHERE id = $1', [userId])
}

async function loadOrder(id: string) {
  const { data } = await getServiceClient().from('pet_orders' as any).select(PET_ORDER_COLUMNS).eq('id', id).single()
  return data as any
}

/** Make `price` the latest cached BTC/USD rate (removed after the test) */
async function setRate(price: number) {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO bitcoin_prices (price, currency, source, created_at, updated_at) VALUES ($1, 'USD', 'test', NOW(), NOW()) RETURNING id`,
    [price]
  )
  createdPrices.push(row.id)
}

const cardPayment = (checkoutSessionId: string, usdCents = 5100) => ({
  method: 'card' as const,
  checkoutSessionId,
  usdCents,
  paymentIntentId: `pi_test_${crypto.randomUUID().replace(/-/g, '')}`,
  taxCents: 0,
})

describe('card orders: the reward rule', () => {
  it('a paid card order that has not shipped is undecided: no row, nothing paid', async () => {
    const kid = await seedKid()
    const order = await seedCardOrder(kid.id)
    expect((await reward(order.id)).data).toMatchObject({ ok: false, reason: 'not_shipped' })
    expect(await rewardRow(order.id)).toBeUndefined()
    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })
  })

  it('a shipped card order is rewarded once, with the stored amount', async () => {
    const kid = await seedKid()
    const order = await seedCardOrder(kid.id, { shipped: true, rewardSats: 11111 })
    expect((await reward(order.id)).data).toMatchObject({ ok: true, status: 'rewarded', amount: 11111 })
    expect((await reward(order.id)).data).toMatchObject({ ok: true, repeat: true, status: 'rewarded' })
    expect(await money(kid.id)).toEqual({ balance: 11111, pet_coins: 11111 })
  })

  it('no recorded card amount: skipped amount_unknown', async () => {
    const kid = await seedKid()
    const order = await seedCardOrder(kid.id, { amountPaidUsdCents: null, shipped: true })
    expect((await reward(order.id)).data).toMatchObject({ status: 'skipped', reason: 'amount_unknown' })
    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })
  })

  it('a card amount below the order total: skipped underpaid (even before shipping)', async () => {
    const kid = await seedKid()
    const order = await seedCardOrder(kid.id, { amountPaidUsdCents: 5099 })
    expect((await reward(order.id)).data).toMatchObject({ status: 'skipped', reason: 'underpaid' })
    expect(await rewardRow(order.id)).toMatchObject({ status: 'skipped', reason: 'underpaid', amount_sats: 0 })
  })

  it('refunded or disputed before it was decided: skipped', async () => {
    const kid = await seedKid()
    const refunded = await seedCardOrder(kid.id, { refunded: true, shipped: true })
    expect((await reward(refunded.id)).data).toMatchObject({ status: 'skipped', reason: 'refunded' })
    const disputed = await seedCardOrder(kid.id, { disputed: true, shipped: true, email: 'other@example.com' })
    expect((await reward(disputed.id)).data).toMatchObject({ status: 'skipped', reason: 'disputed' })
    // A dispute that was won still counts (the column keeps the status)
    const won = await seedCardOrder(kid.id, { shipped: true, email: 'third@example.com' })
    await queryDB(`UPDATE pet_orders SET dispute_status = 'won', disputed_at = NOW() WHERE id = $1`, [won.id])
    expect((await reward(won.id)).data).toMatchObject({ status: 'skipped', reason: 'disputed' })
    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })
  })

  it("the family rule and the stored amount's range still apply to card orders", async () => {
    const kid = await seedKid()
    const kidEmail = (await queryOne<{ email: string }>('SELECT email FROM profiles WHERE id = $1', [kid.id])).email
    const own = await seedCardOrder(kid.id, { shipped: true, email: kidEmail })
    expect((await reward(own.id)).data).toMatchObject({ status: 'skipped', reason: 'family' })
    const bad = await seedCardOrder(kid.id, { shipped: true, rewardSats: 999999, email: 'x@example.com' })
    expect((await reward(bad.id)).data).toMatchObject({ status: 'skipped', reason: 'reward_unknown' })
  })

  it('an unpaid or cancelled card order is not decided', async () => {
    const kid = await seedKid()
    const unpaid = await seedCardOrder(kid.id, { paymentStatus: 'pending' })
    expect((await reward(unpaid.id)).data).toMatchObject({ ok: false, reason: 'not_paid' })
    const cancelled = await seedCardOrder(kid.id, { orderStatus: 'cancelled' })
    expect((await reward(cancelled.id)).data).toMatchObject({ ok: false, reason: 'cancelled' })
    expect(await rewardRow(unpaid.id)).toBeUndefined()
    expect(await rewardRow(cancelled.id)).toBeUndefined()
  })

  it('a held reward on an unshipped card order stays held on release', async () => {
    const kid = await seedKid()
    const order = await seedCardOrder(kid.id)
    const held = await queryOne<{ id: string }>(
      `INSERT INTO referral_rewards (order_id, referrer_id, status, reason) VALUES ($1, $2, 'held', 'test') RETURNING id`,
      [order.id, kid.id]
    )
    const { data } = await getServiceClient().rpc('admin_resolve_referral_reward' as any, {
      p_reward_id: held.id, p_action: 'release', p_admin: 'admin@example.com',
    })
    expect(data).toMatchObject({ ok: false, reason: 'not_shipped' })
    expect(await rewardRow(order.id)).toMatchObject({ status: 'held' })
    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })
  })
})

describe('card orders: markPetOrderPaid', () => {
  it('records the payment by order id and session once, and decides no reward at payment', async () => {
    const kid = await seedKid()
    const order = await seedCardOrder(kid.id, { paymentStatus: 'pending' })
    const row = await loadOrder(order.id)
    const payment = cardPayment(order.session)
    const results = await Promise.all(Array.from({ length: 6 }, () => markPetOrderPaid(getServiceClient(), row, payment)))
    expect(results.filter((r) => r.status === 'paid' && r.newlyPaid)).toHaveLength(1)
    expect(results.every((r) => r.status === 'paid')).toBe(true)
    expect(await queryOne(
      `SELECT payment_status, order_status, amount_paid_usd_cents, tax_usd_cents, stripe_payment_intent_id, amount_paid_sats
       FROM pet_orders WHERE id = $1`,
      [order.id]
    )).toEqual({
      payment_status: 'paid', order_status: 'confirmed', amount_paid_usd_cents: 5100, tax_usd_cents: 0,
      stripe_payment_intent_id: payment.paymentIntentId, amount_paid_sats: null,
    })
    expect(await rewardRow(order.id)).toBeUndefined()
    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })
  })

  it("another order's session, or a Lightning payment, records nothing on a card order", async () => {
    const order = await seedCardOrder(null, { paymentStatus: 'pending' })
    const other = await seedCardOrder(null, { paymentStatus: 'pending' })
    const row = await loadOrder(order.id)
    expect((await markPetOrderPaid(getServiceClient(), row, cardPayment(other.session))).status).toBe('error')
    expect((await markPetOrderPaid(getServiceClient(), row, { method: 'lightning', sats: 100000 })).status).toBe('error')
    expect(await queryOne('SELECT payment_status FROM pet_orders WHERE id = $1', [order.id])).toEqual({ payment_status: 'pending' })
    expect(await queryOne('SELECT payment_status FROM pet_orders WHERE id = $1', [other.id])).toEqual({ payment_status: 'pending' })
  })

  it('paid after the admin cancelled it: recorded, still cancelled, no reward', async () => {
    const kid = await seedKid()
    const order = await seedCardOrder(kid.id, { paymentStatus: 'pending', orderStatus: 'cancelled' })
    const r = await markPetOrderPaid(getServiceClient(), await loadOrder(order.id), cardPayment(order.session))
    expect(r).toMatchObject({ status: 'paid', newlyPaid: true })
    expect(await queryOne('SELECT payment_status, order_status FROM pet_orders WHERE id = $1', [order.id]))
      .toEqual({ payment_status: 'paid', order_status: 'cancelled' })
    expect(await rewardRow(order.id)).toBeUndefined()
  })
})

describe('card orders: decided when shipped', () => {
  it('shipPetOrder decides the reward of a card order; the sweep leaves unshipped ones alone', async () => {
    const kid = await seedKid()
    const order = await seedCardOrder(kid.id)
    await sweepReferralRewards(getServiceClient())
    expect(await rewardRow(order.id)).toBeUndefined()

    // The shipping email can't be sent here (no Resend key); the order is shipped all the same
    await shipPetOrder(getServiceClient(), order.id, { trackingNumber: '', carrier: 'USPS' })
    expect(await queryOne('SELECT order_status FROM pet_orders WHERE id = $1', [order.id])).toEqual({ order_status: 'shipped' })
    expect(await rewardRow(order.id)).toMatchObject({ status: 'rewarded', amount_sats: 10000 })
    expect(await money(kid.id)).toEqual({ balance: 10000, pet_coins: 10000 })
  })

  it('a card order with an open or lost dispute cannot be marked shipped; a won one can', async () => {
    const order = await seedCardOrder(null)
    await queryDB(`UPDATE pet_orders SET dispute_status = 'needs_response', disputed_at = NOW() WHERE id = $1`, [order.id])
    const r = await shipPetOrder(getServiceClient(), order.id, { trackingNumber: '', carrier: 'USPS' })
    expect(r).toMatchObject({ success: false })
    expect(await queryOne('SELECT order_status FROM pet_orders WHERE id = $1', [order.id])).toEqual({ order_status: 'confirmed' })
    await queryDB(`UPDATE pet_orders SET dispute_status = 'lost' WHERE id = $1`, [order.id])
    expect(await shipPetOrder(getServiceClient(), order.id, { trackingNumber: '', carrier: 'USPS' })).toMatchObject({ success: false })
    await queryDB(`UPDATE pet_orders SET dispute_status = 'won' WHERE id = $1`, [order.id])
    await shipPetOrder(getServiceClient(), order.id, { trackingNumber: '', carrier: 'USPS' })
    expect(await queryOne('SELECT order_status FROM pet_orders WHERE id = $1', [order.id])).toEqual({ order_status: 'shipped' })
  })

  it('a card order partly refunded before shipping is skipped when it ships (a full refund cancels it)', async () => {
    const kid = await seedKid()
    const order = await seedCardOrder(kid.id)
    await queryDB(`UPDATE pet_orders SET refunded_usd_cents = 600, refunded_at = NOW() WHERE id = $1`, [order.id])
    await shipPetOrder(getServiceClient(), order.id, { trackingNumber: '', carrier: 'USPS' })
    expect(await rewardRow(order.id)).toMatchObject({ status: 'skipped', reason: 'refunded' })
    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })
  })

  it('the sweep decides a shipped card order whose decision failed', async () => {
    const kid = await seedKid()
    const order = await seedCardOrder(kid.id, { shipped: true })
    const r = await sweepReferralRewards(getServiceClient())
    expect(r.decided).toBeGreaterThanOrEqual(1)
    expect(await rewardRow(order.id)).toMatchObject({ status: 'rewarded' })
  })

  it('no stored amount (no rate at checkout): filled at the rate when it ships', async () => {
    const kid = await seedKid()
    await setRate(100000) // $5 = 5,000 sats
    const order = await seedCardOrder(kid.id, { rewardSats: null })
    await shipPetOrder(getServiceClient(), order.id, { trackingNumber: '', carrier: 'USPS' })
    expect(await queryOne('SELECT referral_reward_sats FROM pet_orders WHERE id = $1', [order.id])).toEqual({ referral_reward_sats: 5000 })
    expect(await rewardRow(order.id)).toMatchObject({ status: 'rewarded', amount_sats: 5000 })
  })

  it('no stored amount and no usable rate when it ships: undecided until the sweep has a rate', async () => {
    const kid = await seedKid()
    await setRate(1) // the newest rate is not sane: no usable rate
    const order = await seedCardOrder(kid.id, { rewardSats: null })
    await shipPetOrder(getServiceClient(), order.id, { trackingNumber: '', carrier: 'USPS' })
    expect(await rewardRow(order.id)).toBeUndefined()
    expect(await queryOne('SELECT referral_reward_sats, order_status FROM pet_orders WHERE id = $1', [order.id]))
      .toEqual({ referral_reward_sats: null, order_status: 'shipped' })
    await setRate(100000)
    await sweepReferralRewards(getServiceClient())
    expect(await rewardRow(order.id)).toMatchObject({ status: 'rewarded', amount_sats: 5000 })
  })

  it('a Lightning order is decided at payment, and shipping it changes nothing', async () => {
    const kid = await seedKid()
    const hash = (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, '').slice(0, 64)
    const ln = await queryOne<{ id: string }>(
      `INSERT INTO pet_orders (order_number, email, full_name, address_line1, city, state, postal_code,
         device_price_sats, shipping_price_sats, total_price_sats, payment_hash, payment_status, order_status,
         is_preorder, referrer_id, referral_reward_sats, price_usd_cents, shipping_usd_cents)
       VALUES ($1, 'f@example.com', 'Pat', '1 Main St', 'Austin', 'TX', '78701', 40000, 6000, 46000, $2,
         'pending', 'pending', FALSE, $3, 5000, 4000, 600) RETURNING id`,
      [orderNumber(), hash, kid.id]
    )
    createdOrders.push(ln.id)
    const r = await markPetOrderPaid(getServiceClient(), await loadOrder(ln.id), { method: 'lightning', sats: 46000 })
    expect(r).toMatchObject({ status: 'paid', newlyPaid: true })
    expect(await rewardRow(ln.id)).toMatchObject({ status: 'rewarded', amount_sats: 5000 })
    await shipPetOrder(getServiceClient(), ln.id, { trackingNumber: '', carrier: 'USPS' })
    expect(await money(kid.id)).toEqual({ balance: 5000, pet_coins: 5000 })
  })
})

describe('card orders: the schema', () => {
  it("a card order can't carry sats, an invoice, or miss its session; a Lightning order can't carry card fields", async () => {
    const order = await seedCardOrder(null)
    await expect(queryDB('UPDATE pet_orders SET total_price_sats = 1 WHERE id = $1', [order.id])).rejects.toThrow(/payment_method_fields/)
    await expect(queryDB(`UPDATE pet_orders SET payment_hash = 'x' WHERE id = $1`, [order.id])).rejects.toThrow(/payment_method_fields/)
    await expect(queryDB('UPDATE pet_orders SET stripe_checkout_session_id = NULL WHERE id = $1', [order.id])).rejects.toThrow(/payment_method_fields/)
    await expect(queryDB('UPDATE pet_orders SET amount_paid_sats = 5100 WHERE id = $1', [order.id])).rejects.toThrow(/payment_method_fields/)
    await expect(queryDB('UPDATE pet_orders SET price_usd_cents = NULL WHERE id = $1', [order.id])).rejects.toThrow(/payment_method_fields/)
    await expect(queryDB(`UPDATE pet_orders SET payment_method = 'cash' WHERE id = $1`, [order.id])).rejects.toThrow(/payment_method_check/)
    await expect(queryDB('UPDATE pet_orders SET refunded_usd_cents = -1 WHERE id = $1', [order.id])).rejects.toThrow(/card_amounts/)

    const ln = await queryOne<{ id: string; payment_method: string }>(
      `INSERT INTO pet_orders (order_number, email, full_name, address_line1, city, state, postal_code,
         device_price_sats, shipping_price_sats, total_price_sats, payment_hash, is_preorder)
       VALUES ($1, 'ln@example.com', 'Pat', '1 Main St', 'Austin', 'TX', '78701', 1, 1, 2, $2, FALSE) RETURNING id, payment_method`,
      [orderNumber(), crypto.randomUUID().replace(/-/g, '')]
    )
    createdOrders.push(ln.id)
    expect(ln.payment_method).toBe('lightning')
    await expect(queryDB(`UPDATE pet_orders SET stripe_checkout_session_id = 'cs_x' WHERE id = $1`, [ln.id])).rejects.toThrow(/payment_method_fields/)
    await expect(queryDB(`UPDATE pet_orders SET dispute_status = 'lost' WHERE id = $1`, [ln.id])).rejects.toThrow(/payment_method_fields/)
    await expect(queryDB('UPDATE pet_orders SET amount_paid_usd_cents = 1 WHERE id = $1', [ln.id])).rejects.toThrow(/payment_method_fields/)
    await expect(queryDB('UPDATE pet_orders SET payment_hash = NULL WHERE id = $1', [ln.id])).rejects.toThrow(/lightning_hash/)
  })

  it('one Checkout Session or PaymentIntent belongs to one order', async () => {
    const a = await seedCardOrder(null)
    const b = await seedCardOrder(null)
    await expect(queryDB('UPDATE pet_orders SET stripe_checkout_session_id = $2 WHERE id = $1', [b.id, a.session])).rejects.toThrow(/duplicate key/)
    await queryDB(`UPDATE pet_orders SET stripe_payment_intent_id = 'pi_same_test' WHERE id = $1`, [a.id])
    await expect(queryDB(`UPDATE pet_orders SET stripe_payment_intent_id = 'pi_same_test' WHERE id = $1`, [b.id])).rejects.toThrow(/duplicate key/)
  })

  it('stripe_events is service-role only', async () => {
    const id = `evt_test_${crypto.randomUUID().replace(/-/g, '')}`
    await queryDB(`INSERT INTO stripe_events (id, type) VALUES ($1, 'checkout.session.completed')`, [id])
    try {
      const kid = await seedKid()
      for (const client of [getAnonClient(), getAuthenticatedClient(kid.id)]) {
        const { data } = await client.from('stripe_events' as any).select('*')
        expect(data ?? []).toEqual([])
        const ins = await client.from('stripe_events' as any).insert({ id: `evt_x${Date.now()}`, type: 'x' })
        expect(ins.error).not.toBeNull()
      }
      const { data } = await getServiceClient().from('stripe_events' as any).select('id').eq('id', id)
      expect(data).toEqual([{ id }])
      for (const role of ['anon', 'authenticated']) {
        const r = await queryOne<{ ok: boolean }>(`SELECT has_table_privilege($1, 'public.stripe_events', 'SELECT') AS ok`, [role])
        expect(r.ok).toBe(false)
      }
      await expect(queryDB(`INSERT INTO stripe_events (id, type) VALUES ('not-an-event', 'x')`)).rejects.toThrow(/check/)
    } finally {
      await queryDB('DELETE FROM stripe_events WHERE id = $1', [id])
    }
  })
})

describe('card orders: Stripe events against the database', () => {
  const completed = (o: { id: string; session: string }, eventId: string): any => ({
    id: eventId,
    type: 'checkout.session.completed',
    data: {
      object: {
        id: o.session, client_reference_id: o.id, metadata: { order_id: o.id }, mode: 'payment', status: 'complete',
        payment_status: 'paid', currency: 'usd', amount_total: 5100, total_details: { amount_tax: 0 }, payment_intent: `pi_${eventId}`,
      },
    },
  })

  it('a completed event is applied once through the event log; refund and dispute are recorded', async () => {
    const { processStripeEvent } = await import('@/lib/pet-card-checkout')
    const kid = await seedKid()
    const order = await seedCardOrder(kid.id, { paymentStatus: 'pending' })
    const evtId = `evt_int_${crypto.randomUUID().replace(/-/g, '')}`
    try {
      const results = await Promise.all([1, 2, 3].map(() => processStripeEvent(getServiceClient(), completed(order, evtId))))
      expect(results.filter((r) => r.outcome === 'paid').length).toBeGreaterThanOrEqual(1)
      expect(await queryOne('SELECT payment_status, amount_paid_usd_cents, stripe_payment_intent_id FROM pet_orders WHERE id = $1', [order.id]))
        .toEqual({ payment_status: 'paid', amount_paid_usd_cents: 5100, stripe_payment_intent_id: `pi_${evtId}` })
      expect(await processStripeEvent(getServiceClient(), completed(order, evtId))).toEqual({ duplicate: true, outcome: 'duplicate' })
      expect((await queryOne<{ processed_at: string | null }>('SELECT processed_at FROM stripe_events WHERE id = $1', [evtId])).processed_at).toBeTruthy()
      // Paid, not shipped: undecided
      expect(await rewardRow(order.id)).toBeUndefined()

      const partial: any = { id: `${evtId}_r1`, type: 'charge.refunded', data: { object: { id: 'ch_1', payment_intent: `pi_${evtId}`, amount: 5100, amount_refunded: 1000, refunded: false } } }
      await processStripeEvent(getServiceClient(), partial)
      const older: any = { ...partial, id: `${evtId}_r0`, data: { object: { ...partial.data.object, amount_refunded: 500 } } }
      await processStripeEvent(getServiceClient(), older)
      expect(await queryOne('SELECT refunded_usd_cents, order_status FROM pet_orders WHERE id = $1', [order.id]))
        .toEqual({ refunded_usd_cents: 1000, order_status: 'confirmed' })

      const full: any = { id: `${evtId}_r2`, type: 'charge.refunded', data: { object: { id: 'ch_1', payment_intent: `pi_${evtId}`, amount: 5100, amount_refunded: 5100, refunded: true } } }
      await processStripeEvent(getServiceClient(), full)
      const after = await queryOne<any>('SELECT refunded_usd_cents, order_status, refund_alerted_at FROM pet_orders WHERE id = $1', [order.id])
      expect(after).toMatchObject({ refunded_usd_cents: 5100, order_status: 'cancelled' })

      const dispute: any = { id: `${evtId}_d1`, type: 'charge.dispute.created', data: { object: { id: 'dp_1', payment_intent: `pi_${evtId}`, status: 'needs_response' } } }
      await processStripeEvent(getServiceClient(), dispute)
      expect(await queryOne('SELECT dispute_status FROM pet_orders WHERE id = $1', [order.id])).toEqual({ dispute_status: 'needs_response' })
    } finally {
      await queryDB(`DELETE FROM stripe_events WHERE id LIKE $1`, [`${evtId}%`])
    }
  })
})

describe('card orders: refunds and disputes arriving out of order', () => {
  const sessionFor = (o: { id: string; session: string }) => ({
    id: o.session, client_reference_id: o.id, metadata: { order_id: o.id }, mode: 'payment', status: 'complete',
    payment_status: 'paid', currency: 'usd', amount_total: 5100, total_details: { amount_tax: 0 }, payment_intent: 'pi_early_test',
  })

  it('a fully refunded order cannot be marked shipped', async () => {
    const order = await seedCardOrder(null)
    await queryDB(`UPDATE pet_orders SET refunded_usd_cents = 5100, refunded_at = NOW() WHERE id = $1`, [order.id])
    expect(await shipPetOrder(getServiceClient(), order.id, { trackingNumber: '', carrier: 'USPS' })).toMatchObject({ success: false })
    expect(await queryOne('SELECT order_status FROM pet_orders WHERE id = $1', [order.id])).toEqual({ order_status: 'confirmed' })
    // A partial refund can still ship
    await queryDB(`UPDATE pet_orders SET refunded_usd_cents = 600 WHERE id = $1`, [order.id])
    await shipPetOrder(getServiceClient(), order.id, { trackingNumber: '', carrier: 'USPS' })
    expect(await queryOne('SELECT order_status FROM pet_orders WHERE id = $1', [order.id])).toEqual({ order_status: 'shipped' })
  })

  it('a refund before the payment is recorded is matched through the session; the late payment leaves the order cancelled', async () => {
    const { applyChargeRefunded, applyCheckoutSession } = await import('@/lib/pet-card-checkout')
    const order = await seedCardOrder(null, { paymentStatus: 'pending' })
    const stripe = { checkout: { sessions: { list: async () => ({ data: [sessionFor(order)] }) } } } as any
    const charge: any = { id: 'ch_early', payment_intent: 'pi_early_test', amount: 5100, amount_refunded: 5100, refunded: true }
    expect(await applyChargeRefunded(getServiceClient(), charge, stripe)).toMatchObject({ detail: 'full_refund_cancelled' })
    expect(await queryOne('SELECT order_status, payment_status, refunded_usd_cents, stripe_payment_intent_id FROM pet_orders WHERE id = $1', [order.id]))
      .toEqual({ order_status: 'cancelled', payment_status: 'pending', refunded_usd_cents: 5100, stripe_payment_intent_id: 'pi_early_test' })
    expect(await applyCheckoutSession(getServiceClient(), sessionFor(order) as any)).toMatchObject({ status: 'paid' })
    expect(await queryOne('SELECT order_status, payment_status FROM pet_orders WHERE id = $1', [order.id]))
      .toEqual({ order_status: 'cancelled', payment_status: 'paid' })
  })

  it('a stale dispute event never replaces a final status', async () => {
    const { applyDispute } = await import('@/lib/pet-card-checkout')
    const order = await seedCardOrder(null)
    await queryDB(`UPDATE pet_orders SET stripe_payment_intent_id = 'pi_dispute_test' WHERE id = $1`, [order.id])
    const d = (status: string): any => ({ id: 'dp_t', payment_intent: 'pi_dispute_test', status })
    await applyDispute(getServiceClient(), d('needs_response'), 'created')
    await applyDispute(getServiceClient(), d('won'), 'closed')
    expect(await applyDispute(getServiceClient(), d('needs_response'), 'created')).toMatchObject({ status: 'unchanged' })
    expect(await queryOne('SELECT dispute_status FROM pet_orders WHERE id = $1', [order.id])).toEqual({ dispute_status: 'won' })
  })
})
