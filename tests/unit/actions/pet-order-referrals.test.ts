import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * Referrals on Satoshi Pet orders (satoshipet.com/<username>): the server
 * decides the friend price from a validated referrer (never the browser), and
 * the reward is asked for only by the single winner of the paid transition.
 * The reward's own rules (family, inactive, cap, once per order) live in SQL
 * and are covered by tests/integration/referrals.test.ts; here the database
 * function is a recording stand-in that keeps one decision per order.
 */

const h = vi.hoisted(() => ({ ip: '203.0.113.1', cookie: null as string | null }))

vi.mock('next/headers', () => ({
  headers: vi.fn(() => new Map([['x-forwarded-for', h.ip]])),
  cookies: vi.fn(() => ({ get: (name: string) => (name === 'sp_ref' && h.cookie !== null ? { name, value: h.cookie } : undefined) })),
}))
vi.mock('@/lib/lightning', () => ({ checkInvoice: vi.fn(), createInvoice: vi.fn() }))
vi.mock('resend', () => ({ Resend: vi.fn().mockImplementation(() => ({ emails: { send: vi.fn(async () => ({})) } })) }))

import { createPetOrder, checkOrderPaymentStatus, renewPetOrderInvoice } from '@/app/actions/pet-order-actions'
import { reconcilePendingPetOrders } from '@/lib/pet-orders'
import { checkInvoice, createInvoice } from '@/lib/lightning'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'
// A fresh BTC/USD rate of $100,000: 10 sats a cent ($45 = 45,000 sats, $40 = 40,000, $6 = 6,000, $5 = 5,000)
const RATE_ROW = () => ({ id: 'p1', currency: 'USD', price: '100000.00', created_at: new Date().toISOString() })

const KID = '11111111-1111-4111-8111-111111111111'
const ADULT = '22222222-2222-4222-8222-222222222222'
const GONE = '33333333-3333-4333-8333-333333333333'
const HASH = 'c'.repeat(64)
const TOKEN = 'f'.repeat(64)

const shipping = { email: 'friend@example.com', fullName: 'Pat Friend', addressLine1: '1 Main St', city: 'Austin', state: 'TX', postalCode: '78701' }

let fake: FakeSupabase
let rewardCalls: string[]
let ipN = 0

function profiles() {
  return [
    { id: KID, username: 'kiddo', name: 'Robin Smith', email: 'child-1@ganamos.app', status: 'active', balance: 0, pet_coins: 0 },
    { id: ADULT, username: 'grownup', name: 'Adult Person', email: 'adult@example.com', status: 'active', balance: 50000 },
    { id: GONE, username: 'removed', name: 'Gone Kid', email: 'child-2@ganamos.app', status: 'deleted' },
  ]
}

function paidOrderRow(overrides: Record<string, any> = {}) {
  return {
    id: 'order-r1', order_number: 'SP-REF234', access_token: TOKEN, email: 'friend@example.com', full_name: 'Pat Friend',
    address_line1: '1 Main St', address_line2: null, city: 'Austin', state: 'TX', postal_code: '78701',
    device_price_sats: 110000, shipping_price_sats: 12000, total_price_sats: 122000,
    payment_request: 'lnbcfake', payment_hash: HASH, payment_status: 'pending', order_status: 'pending', is_preorder: false,
    referrer_id: KID, referral_discount_sats: 10000, amount_paid_sats: null,
    invoice_expires_at: new Date(Date.now() + 30 * 60_000).toISOString(), created_at: new Date().toISOString(),
    ...overrides,
  }
}

beforeEach(() => {
  h.ip = `198.51.100.${++ipN % 250}`
  h.cookie = null
  vi.mocked(checkInvoice).mockReset()
  vi.mocked(createInvoice).mockReset()
  let n = 0
  vi.mocked(createInvoice).mockImplementation(async () => {
    n++
    return { success: true, paymentRequest: `lnbcfake${n}`, rHash: String(n).repeat(64).slice(0, 64) } as any
  })
  fake = createFakeSupabase({
    pet_orders: [],
    // Newest first; the earlier reading passes the price feed jump check
    bitcoin_prices: [RATE_ROW(), { ...RATE_ROW(), id: 'p0', created_at: new Date(Date.now() - 30 * 60_000).toISOString() }],
    profiles: profiles(),
    devices: [{ id: 'dev-1', user_id: KID, pet_name: 'Chewy', pet_type: 'dog', status: 'paired', created_at: '2026-12-01T00:00:00Z' }],
    pet_outfits: [{ user_id: KID, item_id: 'cowboy' }],
    referral_rewards: [],
  }).install()
  rewardCalls = []
  // Stand-in for pet_order_referral_reward: one decision per order, paid orders only
  fake.rpcHandlers.pet_order_referral_reward = (args: any, role) => {
    if (role !== 'admin') return { data: null, error: { message: 'permission denied', code: '42501' } }
    rewardCalls.push(args.p_order_id)
    const order = fake.tables.pet_orders.find((o) => o.id === args.p_order_id)
    if (!order) return { data: { ok: false, reason: 'no_order' }, error: null }
    if (fake.tables.referral_rewards.some((r) => r.order_id === order.id)) return { data: { ok: true, repeat: true, status: 'rewarded' }, error: null }
    if (order.payment_status !== 'paid') return { data: { ok: false, reason: 'not_paid' }, error: null }
    if (order.order_status === 'cancelled') return { data: { ok: false, reason: 'cancelled' }, error: null }
    fake.tables.referral_rewards.push({ order_id: order.id, referrer_id: order.referrer_id, status: 'rewarded' })
    return { data: { ok: true, status: 'rewarded', amount: 10000, referral_number: 1 }, error: null }
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('createPetOrder price', () => {
  it('without a referral: the $45 bitcoin price plus $6 shipping, no reward', async () => {
    const r = await createPetOrder(shipping)
    expect(r.success).toBe(true)
    const row = fake.tables.pet_orders[0]
    expect(row).toMatchObject({ price_usd_cents: 4500, shipping_usd_cents: 600, bitcoin_price_usd: 100000 })
    expect(row.device_price_sats).toBe(45000)
    expect(row.total_price_sats).toBe(45000 + 6000)
    expect(row.referrer_id).toBeNull()
    expect(row.referral_discount_sats).toBe(0)
    expect(row.referral_reward_sats).toBeNull()
    expect(row.is_preorder).toBe(false)
  })

  it("with a valid kid's link: $40 in sats, the referrer recorded by id, the $5 reward stored", async () => {
    const r = await createPetOrder({ ...shipping, referral: 'Kiddo' })
    expect(r).toMatchObject({ success: true, discountSats: 5000, totalUsdCents: 4600 })
    const row = fake.tables.pet_orders[0]
    expect(row).toMatchObject({ price_usd_cents: 4000, shipping_usd_cents: 600 })
    expect(row.device_price_sats).toBe(40000)
    expect(row.total_price_sats).toBe(40000 + 6000)
    expect(row.referrer_id).toBe(KID)
    expect(row.referral_discount_sats).toBe(5000)
    expect(row.referral_reward_sats).toBe(5000)
    expect(createInvoice).toHaveBeenCalledWith(40000 + 6000, expect.any(String))
    // The result carries no referrer details
    expect(JSON.stringify(r)).not.toContain(KID)
  })

  it('uses the referral cookie when the order names none', async () => {
    h.cookie = 'kiddo'
    await createPetOrder(shipping)
    expect(fake.tables.pet_orders[0]).toMatchObject({ device_price_sats: 40000, referrer_id: KID, referral_reward_sats: 5000 })
  })

  it('ignores a client-sent price, discount or referrer id', async () => {
    await createPetOrder({
      ...shipping, referral: 'kiddo',
      devicePriceSats: 1, totalPriceSats: 1, discountSats: 120000, referral_discount_sats: 120000, referrer_id: ADULT,
    } as any)
    expect(fake.tables.pet_orders[0]).toMatchObject({ device_price_sats: 40000, referral_discount_sats: 5000, referral_reward_sats: 5000, referrer_id: KID })
  })

  it.each([
    ['an unknown username', 'nobody-here'],
    ['an adult account', 'grownup'],
    ['an inactive kid', 'removed'],
    ['a reserved path', 'leaderboard'],
    ['an injection attempt', "kiddo' OR '1'='1"],
    ['a path', '../kiddo'],
    ['a UUID instead of a username', KID],
    ['an over-long name', 'k'.repeat(40)],
    ['a non-string', { username: 'kiddo' } as any],
  ])('gives no discount for %s', async (_label, referral) => {
    const r = await createPetOrder({ ...shipping, referral })
    expect(r.success).toBe(true)
    expect(r.discountSats).toBe(0)
    expect(fake.tables.pet_orders[0]).toMatchObject({ device_price_sats: 45000, referrer_id: null, referral_discount_sats: 0, referral_reward_sats: null })
  })

  it('a forged cookie gets no discount either', async () => {
    for (const cookie of ['grownup', 'removed', 'nobody', '%00kiddo', 'api']) {
      fake.tables.pet_orders.length = 0
      h.cookie = cookie
      h.ip = `192.0.2.${++ipN % 250}`
      await createPetOrder({ ...shipping, email: `f${ipN}@example.com` })
      expect(fake.tables.pet_orders[0]).toMatchObject({ device_price_sats: 45000, referrer_id: null })
    }
  })
})

describe('the reward is asked for once, by the winner of the paid transition', () => {
  const settled = { success: true, settled: true, state: 'SETTLED', amountPaid: '122000' }

  it('a paid referral order records the amount paid and asks for the reward once', async () => {
    fake.tables.pet_orders.push(paidOrderRow())
    vi.mocked(checkInvoice).mockResolvedValue(settled as any)
    expect((await checkOrderPaymentStatus(HASH)).paid).toBe(true)
    expect(fake.tables.pet_orders[0]).toMatchObject({ payment_status: 'paid', amount_paid_sats: 122000 })
    expect(rewardCalls).toEqual(['order-r1'])
    // Polling again: already paid, nothing more
    await checkOrderPaymentStatus(HASH)
    expect(rewardCalls).toEqual(['order-r1'])
  })

  it('concurrent payment checks (polls, tabs, the cron) ask for the reward once', async () => {
    fake.tables.pet_orders.push(paidOrderRow())
    vi.mocked(checkInvoice).mockResolvedValue(settled as any)
    fake.latency = fake.barrier((op) => op.table === 'pet_orders' && op.op === 'update', 4)
    const results = await Promise.all([
      checkOrderPaymentStatus(HASH),
      checkOrderPaymentStatus(HASH),
      checkOrderPaymentStatus(HASH),
      reconcilePendingPetOrders(fake.adminClient),
    ])
    expect(results.slice(0, 3).every((r: any) => r.paid)).toBe(true)
    expect(rewardCalls).toEqual(['order-r1'])
    expect(fake.tables.referral_rewards).toHaveLength(1)
  })

  it('no reward for an order paid after it was cancelled', async () => {
    fake.tables.pet_orders.push(paidOrderRow({ order_status: 'cancelled' }))
    vi.mocked(checkInvoice).mockResolvedValue(settled as any)
    await checkOrderPaymentStatus(HASH)
    expect(fake.tables.pet_orders[0]).toMatchObject({ payment_status: 'paid', order_status: 'cancelled' })
    expect(rewardCalls).toEqual([])
    // The cron's retry sweep leaves cancelled orders alone too
    await reconcilePendingPetOrders(fake.adminClient)
    expect(rewardCalls).toEqual([])
  })

  it('an underpaid invoice is not marked paid and earns nothing', async () => {
    fake.tables.pet_orders.push(paidOrderRow())
    vi.mocked(checkInvoice).mockResolvedValue({ ...settled, amountPaid: '1000' } as any)
    expect((await checkOrderPaymentStatus(HASH)).success).toBe(false)
    expect(fake.tables.pet_orders[0].payment_status).toBe('pending')
    expect(rewardCalls).toEqual([])
  })

  it('the renew path refuses an underpaid settled invoice and passes the amount when paid', async () => {
    fake.tables.pet_orders.push(paidOrderRow({ payment_status: 'expired' }))
    vi.mocked(checkInvoice).mockResolvedValue({ ...settled, amountPaid: '5' } as any)
    expect((await renewPetOrderInvoice('SP-REF234', TOKEN)).success).toBe(false)
    expect(rewardCalls).toEqual([])
    vi.mocked(checkInvoice).mockResolvedValue(settled as any)
    expect(await renewPetOrderInvoice('SP-REF234', TOKEN)).toEqual({ success: true, paid: true })
    expect(fake.tables.pet_orders[0].amount_paid_sats).toBe(122000)
    expect(rewardCalls).toEqual(['order-r1'])
  })

  it('an order with no referrer never asks for a reward', async () => {
    fake.tables.pet_orders.push(paidOrderRow({ referrer_id: null, referral_discount_sats: 0 }))
    vi.mocked(checkInvoice).mockResolvedValue(settled as any)
    await checkOrderPaymentStatus(HASH)
    expect(rewardCalls).toEqual([])
  })

  it('a failed reward call does not undo the payment; the cron sweep decides it later, once', async () => {
    fake.tables.pet_orders.push(paidOrderRow())
    vi.mocked(checkInvoice).mockResolvedValue(settled as any)
    fake.failOp = (op) => (op.op === 'rpc' && op.table === 'pet_order_referral_reward' ? { message: 'db hiccup' } : null)
    expect((await checkOrderPaymentStatus(HASH)).paid).toBe(true)
    expect(fake.tables.referral_rewards).toHaveLength(0)

    fake.failOp = () => null
    fake.tables.pet_orders[0].paid_at = new Date().toISOString()
    const summary = await reconcilePendingPetOrders(fake.adminClient)
    expect(summary.referralsDecided).toBe(1)
    expect(fake.tables.referral_rewards).toHaveLength(1)
    // Decided orders are not asked again
    rewardCalls.length = 0
    await reconcilePendingPetOrders(fake.adminClient)
    expect(rewardCalls).toEqual([])
  })
})
