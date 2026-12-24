/**
 * Integration: referral rewards (20261224010000_referrals.sql) against the
 * real database.
 *
 * pet_order_referral_reward decides each referred, paid order once: the kid
 * gets 10,000 sats and 10,000 pet coins (a completed 'internal' transaction
 * the wallet's balance reconciliation counts, plus an activity), the
 * ambassador rosette and a notice; or nothing, for the buyer's own family, an
 * inactive referrer, an underpaid order, or a cancelled or unpaid order.
 * Nothing is held (20261224050000_referral_notify): a referrer over the daily
 * threshold is paid and the admin is emailed; an order with no recorded
 * amount paid is skipped (never paid). Only the service role may call it or
 * read the rewards table.
 */
import { describe, it, expect, afterEach } from 'vitest'
import {
  getServiceClient,
  getAnonClient,
  getAuthenticatedClient,
  seedUser,
  seedDevice,
  seedConnectedAccount,
  queryDB,
  queryOne,
} from './helpers'
import { markPetOrderPaid, PET_ORDER_COLUMNS } from '@/lib/pet-orders'

const createdOrders: string[] = []

afterEach(async () => {
  if (createdOrders.length) {
    await queryDB('DELETE FROM referral_rewards WHERE order_id = ANY($1::uuid[])', [createdOrders])
    await queryDB('DELETE FROM pet_orders WHERE id = ANY($1::uuid[])', [createdOrders])
    createdOrders.length = 0
  }
})

const orderNumber = () => `SP-T${crypto.randomUUID().slice(0, 8).toUpperCase()}`

async function seedOrder(referrerId: string | null, o: {
  email?: string
  paymentStatus?: string
  orderStatus?: string
  amountPaid?: number | null
  total?: number
} = {}) {
  const total = o.total ?? 122000
  const hash = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '')
  const row = await queryOne<{ id: string }>(
    `INSERT INTO pet_orders (order_number, email, full_name, address_line1, city, state, postal_code,
       device_price_sats, shipping_price_sats, total_price_sats, payment_hash, payment_status, order_status,
       paid_at, is_preorder, referrer_id, referral_discount_sats, amount_paid_sats)
     VALUES ($1, $2, 'Pat Friend', '1 Main St', 'Austin', 'TX', '78701', $3, 12000, $4, $5, $6, $7,
       $11, FALSE, $8, $9, $10)
     RETURNING id`,
    [
      orderNumber(), o.email ?? 'friend@example.com', total - 12000, total, hash.slice(0, 64),
      o.paymentStatus ?? 'paid', o.orderStatus ?? 'confirmed', referrerId, referrerId ? 10000 : 0,
      o.amountPaid === undefined ? total : o.amountPaid,
      (o.paymentStatus ?? 'paid') === 'paid' ? new Date().toISOString() : null,
    ]
  )
  createdOrders.push(row.id)
  return { id: row.id, hash: hash.slice(0, 64) }
}

// The status guard trigger keeps a profile's status unless the change comes
// with the service role's claims (as the app's server sends it)
async function setStatus(userId: string, status: string) {
  if (!/^[0-9a-f-]{36}$/.test(userId) || !/^[a-z]+$/.test(status)) throw new Error('bad test input')
  await queryDB(`DO $$ BEGIN
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    UPDATE profiles SET status = '${status}' WHERE id = '${userId}';
  END $$`)
}

async function seedKid(overrides: { email?: string; status?: string } = {}) {
  const id = crypto.randomUUID()
  const kid = await seedUser({ id, email: overrides.email ?? `kid-${id.slice(0, 8)}@ganamos.app`, balance: 0, petCoins: 0 })
  if (overrides.status) await setStatus(id, overrides.status)
  return kid
}

const reward = (orderId: string) => getServiceClient().rpc('pet_order_referral_reward' as any, { p_order_id: orderId })

async function rewardRow(orderId: string) {
  return (await queryDB<{ status: string; reason: string | null; amount_sats: number; referral_number: number | null }>(
    'SELECT status, reason, amount_sats, referral_number FROM referral_rewards WHERE order_id = $1',
    [orderId]
  ))[0]
}

async function money(userId: string) {
  return queryOne<{ balance: number; pet_coins: number }>('SELECT balance, pet_coins FROM profiles WHERE id = $1', [userId])
}

async function referralTxCount(userId: string) {
  return Number((await queryOne<{ n: string }>(
    `SELECT COUNT(*) AS n FROM transactions WHERE user_id = $1 AND memo = 'Referral reward'`, [userId]
  )).n)
}

describe('pet_order_referral_reward', () => {
  it('rewards a paid referral once: sats, coins, ledger, activity, ambassador rosette', async () => {
    const kid = await seedKid()
    const order = await seedOrder(kid.id)

    const { data, error } = await reward(order.id)
    expect(error).toBeNull()
    expect(data).toMatchObject({ ok: true, status: 'rewarded', amount: 10000, referral_number: 1 })
    expect(await money(kid.id)).toEqual({ balance: 10000, pet_coins: 10000 })

    const tx = await queryOne<{ type: string; status: string; amount: number; id: string }>(
      `SELECT id, type, status, amount FROM transactions WHERE user_id = $1 AND memo = 'Referral reward'`, [kid.id]
    )
    expect(tx).toMatchObject({ type: 'internal', status: 'completed', amount: 10000 })
    const act = await queryOne<{ type: string; related_id: string }>(
      `SELECT type, related_id FROM activities WHERE user_id = $1 AND related_table = 'transactions'`, [kid.id]
    )
    expect(act).toEqual({ type: 'internal', related_id: tx.id })
    expect(await queryOne('SELECT item_id, price FROM pet_shop_purchases WHERE user_id = $1', [kid.id])).toEqual({ item_id: 'ambassador', price: 0 })
    expect(await rewardRow(order.id)).toMatchObject({ status: 'rewarded', amount_sats: 10000, referral_number: 1 })

    // Again: the same decision, nothing paid twice
    const again = await reward(order.id)
    expect(again.data).toMatchObject({ ok: true, repeat: true, status: 'rewarded' })
    expect(await money(kid.id)).toEqual({ balance: 10000, pet_coins: 10000 })
    expect(await referralTxCount(kid.id)).toBe(1)
  })

  it('the ledger reconciles: completed transactions add up to the balance (wallet transfer check)', async () => {
    const kid = await seedKid()
    for (let i = 0; i < 3; i++) await reward((await seedOrder(kid.id, { email: `buyer${i}@example.com` })).id)
    const { balance } = await money(kid.id)
    const txs = await queryDB<{ type: string; amount: number }>(
      `SELECT type, amount FROM transactions WHERE user_id = $1 AND status = 'completed'`, [kid.id]
    )
    let calculated = 0
    for (const t of txs) calculated += t.type === 'withdrawal' ? -t.amount : t.amount
    expect(balance).toBe(30000)
    expect(calculated).toBe(balance)
    // A second referral keeps one medal; the count goes up
    expect((await queryDB('SELECT 1 FROM pet_shop_purchases WHERE user_id = $1', [kid.id])).length).toBe(1)
    expect((await queryDB(`SELECT referral_number FROM referral_rewards WHERE referrer_id = $1 ORDER BY referral_number`, [kid.id]))
      .map((r: any) => r.referral_number)).toEqual([1, 2, 3])
  })

  it('concurrent calls for one order pay once', async () => {
    const kid = await seedKid()
    const order = await seedOrder(kid.id)
    const results = await Promise.all(Array.from({ length: 8 }, () => reward(order.id)))
    expect(results.every((r) => !r.error)).toBe(true)
    expect(results.filter((r: any) => r.data.status === 'rewarded' && !r.data.repeat)).toHaveLength(1)
    expect(await money(kid.id)).toEqual({ balance: 10000, pet_coins: 10000 })
    expect(await referralTxCount(kid.id)).toBe(1)
  })

  it('concurrent markPetOrderPaid (polls, tabs, cron) pays the referrer once', async () => {
    const kid = await seedKid()
    const order = await seedOrder(kid.id, { paymentStatus: 'pending', orderStatus: 'pending', amountPaid: null })
    const supabase = getServiceClient()
    const { data: row } = await supabase.from('pet_orders' as any).select(PET_ORDER_COLUMNS).eq('id', order.id).single()
    const results = await Promise.all(Array.from({ length: 6 }, () => markPetOrderPaid(supabase, row as any, 122000)))
    expect(results.filter((r) => r.status === 'paid' && r.newlyPaid)).toHaveLength(1)
    expect(await money(kid.id)).toEqual({ balance: 10000, pet_coins: 10000 })
    expect(await referralTxCount(kid.id)).toBe(1)
    expect(await queryOne('SELECT amount_paid_sats FROM pet_orders WHERE id = $1', [order.id])).toEqual({ amount_paid_sats: '122000' })
  })

  it('no reward (and no decision yet) for an unpaid order; none for a cancelled one', async () => {
    const kid = await seedKid()
    const unpaid = await seedOrder(kid.id, { paymentStatus: 'pending', orderStatus: 'pending' })
    expect((await reward(unpaid.id)).data).toMatchObject({ ok: false, reason: 'not_paid' })
    expect(await rewardRow(unpaid.id)).toBeUndefined()

    const cancelled = await seedOrder(kid.id, { orderStatus: 'cancelled' })
    expect((await reward(cancelled.id)).data).toMatchObject({ ok: false, reason: 'cancelled' })

    // Paid after the admin cancelled it (markPetOrderPaid's cancelled path)
    const lateOrder = await seedOrder(kid.id, { paymentStatus: 'pending', orderStatus: 'cancelled', amountPaid: null })
    const supabase = getServiceClient()
    const { data: row } = await supabase.from('pet_orders' as any).select(PET_ORDER_COLUMNS).eq('id', lateOrder.id).single()
    const r = await markPetOrderPaid(supabase, row as any, 122000)
    expect(r.status).toBe('paid')
    expect(await rewardRow(lateOrder.id)).toBeUndefined()
    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })
  })

  it('no reward when the amount paid is less than the total, or when no payment amount is recorded', async () => {
    const kid = await seedKid()
    const under = await seedOrder(kid.id, { amountPaid: 121999 })
    expect((await reward(under.id)).data).toMatchObject({ status: 'skipped', reason: 'underpaid' })
    const unknown = await seedOrder(kid.id, { amountPaid: null })
    expect((await reward(unknown.id)).data).toMatchObject({ status: 'skipped', reason: 'amount_unknown' })
    expect(await rewardRow(unknown.id)).toMatchObject({ status: 'skipped', reason: 'amount_unknown', amount_sats: 0, referral_number: null })
    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })
    expect(await referralTxCount(kid.id)).toBe(0)
  })

  it("no reward when the buyer is in the referrer's family (parents, co-parents, siblings; email variants too)", async () => {
    const tag = crypto.randomUUID().slice(0, 6)
    const parent = await seedUser({ email: `pat.parent${tag}@gmail.com`, balance: 0 })
    const kid = await seedKid()
    await seedConnectedAccount(parent.id, kid.id)
    const { data: family, error } = await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family')
    expect(error).toBeNull()
    const coParent = await seedUser({ email: `co.parent${tag}@example.com`, balance: 0 })
    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'admin', 'approved')`, [family, coParent.id])
    const pendingAunt = await seedUser({ email: `aunt${tag}@example.com`, balance: 0 })
    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'pending')`, [family, pendingAunt.id])

    for (const email of [
      `pat.parent${tag}@gmail.com`,
      `PatParent${tag}+pets@gmail.com`,
      `p.a.t.parent${tag}@googlemail.com`,
      ` Co.Parent${tag.toUpperCase()}@Example.com `,
      kid.email,
    ]) {
      const order = await seedOrder(kid.id, { email })
      expect((await reward(order.id)).data, email).toMatchObject({ status: 'skipped', reason: 'family' })
    }
    // A parent with no family group yet is still family
    const loneParent = await seedUser({ email: `lone${tag}@example.com`, balance: 0 })
    const loneKid = await seedKid()
    await seedConnectedAccount(loneParent.id, loneKid.id)
    expect((await reward((await seedOrder(loneKid.id, { email: `lone${tag}@example.com` })).id)).data).toMatchObject({ reason: 'family' })

    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })
    // Someone not (yet) approved into the family is a friend
    expect((await reward((await seedOrder(kid.id, { email: `aunt${tag}@example.com` })).id)).data).toMatchObject({ status: 'rewarded' })
  })

  it('no reward when the referrer is inactive at payout time, or is not a kid account', async () => {
    const kid = await seedKid()
    const order = await seedOrder(kid.id)
    await setStatus(kid.id, 'suspended')
    expect((await reward(order.id)).data).toMatchObject({ status: 'skipped', reason: 'inactive' })
    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })

    const adult = await seedUser({ balance: 0 })
    expect((await reward((await seedOrder(adult.id)).id)).data).toMatchObject({ status: 'skipped', reason: 'not_kid' })
  })

  it('pays rewards past 20 a day too (no holding), reporting the 24-hour count for the alert', async () => {
    const kid = await seedKid()
    // 20 rewards already today
    for (let i = 0; i < 20; i++) {
      const o = await seedOrder(kid.id, { email: `b${i}@example.com` })
      await queryDB(
        `INSERT INTO referral_rewards (order_id, referrer_id, status, amount_sats, referral_number) VALUES ($1, $2, 'rewarded', 10000, $3)`,
        [o.id, kid.id, i + 1]
      )
    }
    const order = await seedOrder(kid.id, { email: 'b21@example.com' })
    expect((await reward(order.id)).data).toMatchObject({ status: 'rewarded', referral_number: 21, today: 21 })
    expect(await money(kid.id)).toEqual({ balance: 10000, pet_coins: 10000 })
    // Yesterday's don't count toward the 24-hour count
    await queryDB(`UPDATE referral_rewards SET created_at = NOW() - INTERVAL '25 hours' WHERE referrer_id = $1 AND status = 'rewarded'`, [kid.id])
    expect((await reward((await seedOrder(kid.id, { email: 'b22@example.com' })).id)).data).toMatchObject({ status: 'rewarded', referral_number: 22, today: 1 })
  })

  it('only the service role can call it or read rewards', async () => {
    const kid = await seedKid()
    const order = await seedOrder(kid.id)
    for (const client of [getAnonClient(), getAuthenticatedClient(kid.id)]) {
      const { error } = await client.rpc('pet_order_referral_reward' as any, { p_order_id: order.id })
      expect(error).not.toBeNull()
      const lb = await client.rpc('referral_leaderboard' as any, { p_limit: 10 })
      expect(lb.error).not.toBeNull()
      const { data } = await client.from('referral_rewards' as any).select('*')
      expect(data ?? []).toEqual([])
    }
    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })
  })

  it("the ambassador rosette can't be sold, even straight through pet_shop_buy", async () => {
    const kid = await seedKid()
    await queryDB('UPDATE profiles SET pet_coins = 50000 WHERE id = $1', [kid.id])
    const svc = getServiceClient()
    const zero = await svc.rpc('pet_shop_buy' as any, {
      p_user_id: kid.id, p_device_id: null, p_item_id: 'ambassador', p_price: 0, p_memo: null, p_client_purchase_id: crypto.randomUUID(),
    })
    expect(zero.data).toMatchObject({ ok: false, reason: 'bad_price' })
    const paid = await svc.rpc('pet_shop_buy' as any, {
      p_user_id: kid.id, p_device_id: null, p_item_id: 'ambassador', p_price: 500, p_memo: null, p_client_purchase_id: crypto.randomUUID(),
    })
    expect(paid.error).not.toBeNull() // pet_shop_purchases_price_ambassador_check
    expect((await queryDB('SELECT 1 FROM pet_shop_purchases WHERE user_id = $1', [kid.id])).length).toBe(0)
    expect((await money(kid.id)).pet_coins).toBe(50000)
  })

  it('the leaderboard shows pets and counts only', async () => {
    const kid = await seedKid()
    await seedDevice(kid.id, { petName: 'Ambassadog', petType: 'dog' })
    for (let i = 0; i < 2; i++) await reward((await seedOrder(kid.id, { email: `lb${i}@example.com` })).id)
    const { data, error } = await getServiceClient().rpc('referral_leaderboard' as any, { p_limit: 50 })
    expect(error).toBeNull()
    const mine = (data as any[]).find((r) => r.pet_name === 'Ambassadog')
    expect(mine).toEqual({ pet_name: 'Ambassadog', pet_type: 'dog', wearing: null, referrals: 2 })
    expect(JSON.stringify(data)).not.toContain(kid.id)
  })
})
