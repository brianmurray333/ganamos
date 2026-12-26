/**
 * Integration: admin_resolve_referral_reward (20261224050000_referral_notify.sql)
 * against the real database.
 *
 * Rewards held before holds were removed can be released (paid exactly like
 * an automatic payout: sats, coins, a completed 'Referral reward'
 * transaction, its activity, the next referral number, the ambassador
 * rosette) or declined. Under row locks, so a double click or two admins pay
 * once; only a reward that is still held is paid; service role only.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { getServiceClient, getAnonClient, getAuthenticatedClient, seedUser, seedConnectedAccount, queryDB, queryOne } from './helpers'

const createdOrders: string[] = []

afterEach(async () => {
  if (createdOrders.length) {
    await queryDB('DELETE FROM referral_rewards WHERE order_id = ANY($1::uuid[])', [createdOrders])
    await queryDB('DELETE FROM pet_orders WHERE id = ANY($1::uuid[])', [createdOrders])
    createdOrders.length = 0
  }
})

async function seedKid() {
  const id = crypto.randomUUID()
  return seedUser({ id, email: `kid-${id.slice(0, 8)}@ganamos.app`, balance: 0, petCoins: 0 })
}

async function seedOrder(referrerId: string, orderStatus = 'confirmed', email = 'friend@example.com', amountPaid: number | null = 122000, rewardSats: number | null = 10000) {
  const hash = (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, '').slice(0, 64)
  const row = await queryOne<{ id: string }>(
    `INSERT INTO pet_orders (order_number, email, full_name, address_line1, city, state, postal_code,
       device_price_sats, shipping_price_sats, total_price_sats, payment_hash, payment_status, order_status,
       paid_at, is_preorder, referrer_id, referral_discount_sats, amount_paid_sats, referral_reward_sats,
       price_usd_cents, shipping_usd_cents)
     VALUES ($1, $5, 'Pat Friend', '1 Main St', 'Austin', 'TX', '78701', 110000, 12000, 122000,
       $2, 'paid', $3, NOW(), FALSE, $4, 10000, $6, $7, 4000, 600)
     RETURNING id`,
    [`SP-T${crypto.randomUUID().slice(0, 8).toUpperCase()}`, hash, orderStatus, referrerId, email, amountPaid, rewardSats]
  )
  createdOrders.push(row.id)
  return row
}

/** A reward held under the old daily cap */
async function seedHeld(referrerId: string, orderStatus = 'confirmed', email?: string, amountPaid?: number | null, rewardSats?: number | null) {
  const order = await seedOrder(referrerId, orderStatus, email, amountPaid, rewardSats)
  const r = await queryOne<{ id: string }>(
    `INSERT INTO referral_rewards (order_id, referrer_id, status, reason) VALUES ($1, $2, 'held', 'daily_cap') RETURNING id`,
    [order.id, referrerId]
  )
  return { orderId: order.id, rewardId: r.id }
}

const resolve = (id: string, action: string) =>
  getServiceClient().rpc('admin_resolve_referral_reward' as any, { p_reward_id: id, p_action: action, p_admin: 'admin@example.com' })

const money = (id: string) => queryOne<{ balance: number; pet_coins: number }>('SELECT balance, pet_coins FROM profiles WHERE id = $1', [id])
const txCount = async (id: string) =>
  Number((await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM transactions WHERE user_id = $1 AND memo = 'Referral reward'`, [id])).n)

describe('admin_resolve_referral_reward', () => {
  it('release pays a held reward the same way an automatic payout does, once', async () => {
    const kid = await seedKid()
    const { rewardId } = await seedHeld(kid.id)

    const { data, error } = await resolve(rewardId, 'release')
    expect(error).toBeNull()
    expect(data).toMatchObject({ ok: true, status: 'rewarded', amount: 10000, referral_number: 1 })
    expect(await money(kid.id)).toEqual({ balance: 10000, pet_coins: 10000 })

    const tx = await queryOne<{ id: string; type: string; status: string; amount: number }>(
      `SELECT id, type, status, amount FROM transactions WHERE user_id = $1 AND memo = 'Referral reward'`, [kid.id]
    )
    expect(tx).toMatchObject({ type: 'internal', status: 'completed', amount: 10000 })
    expect(await queryOne(`SELECT type, related_id FROM activities WHERE user_id = $1 AND related_table = 'transactions'`, [kid.id]))
      .toEqual({ type: 'internal', related_id: tx.id })
    expect(await queryOne('SELECT item_id, price FROM pet_shop_purchases WHERE user_id = $1', [kid.id])).toEqual({ item_id: 'ambassador', price: 0 })
    expect(await queryOne('SELECT status, amount_sats, referral_number, transaction_id, resolved_by FROM referral_rewards WHERE id = $1', [rewardId]))
      .toEqual({ status: 'rewarded', amount_sats: 10000, referral_number: 1, transaction_id: tx.id, resolved_by: 'admin@example.com' })

    // Again: nothing more
    expect((await resolve(rewardId, 'release')).data).toMatchObject({ ok: true, repeat: true, status: 'rewarded' })
    expect((await resolve(rewardId, 'decline')).data).toMatchObject({ ok: false, reason: 'not_held' })
    expect(await money(kid.id)).toEqual({ balance: 10000, pet_coins: 10000 })
    expect(await txCount(kid.id)).toBe(1)
  })

  it("applies the automatic payout's rules first: an ineligible hold (family purchase, not a kid, inactive) pays nothing", async () => {
    const tag = crypto.randomUUID().slice(0, 6)
    const parent = await seedUser({ email: `pat.parent${tag}@example.com`, balance: 0 })
    const kid = await seedKid()
    await seedConnectedAccount(parent.id, kid.id)
    const family = await seedHeld(kid.id, 'confirmed', ` Pat.Parent${tag.toUpperCase()}@Example.com `)
    expect((await resolve(family.rewardId, 'release')).data).toMatchObject({ ok: false, reason: 'ineligible', skip_reason: 'family', status: 'skipped' })
    expect((await resolve(family.rewardId, 'release')).data).toMatchObject({ ok: false, reason: 'not_held' })
    expect(await queryOne('SELECT status, reason, resolved_by FROM referral_rewards WHERE id = $1', [family.rewardId]))
      .toEqual({ status: 'skipped', reason: 'family', resolved_by: 'admin@example.com' })

    const adult = await seedUser({ balance: 0 })
    const notKid = await seedHeld(adult.id)
    expect((await resolve(notKid.rewardId, 'release')).data).toMatchObject({ ok: false, reason: 'ineligible', skip_reason: 'not_kid' })

    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })
    expect(await money(adult.id)).toEqual({ balance: 0, pet_coins: 0 })
    expect(await txCount(kid.id)).toBe(0)
  })

  it('a legacy hold with no recorded payment cannot be released', async () => {
    const kid = await seedKid()
    const { rewardId } = await seedHeld(kid.id, 'confirmed', undefined, null)
    expect((await resolve(rewardId, 'release')).data).toMatchObject({ ok: false, reason: 'ineligible', skip_reason: 'amount_unknown', status: 'skipped' })
    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })
    expect(await txCount(kid.id)).toBe(0)
  })

  it("release pays the reward stored on the order; a hold with no stored amount can't be released", async () => {
    const kid = await seedKid()
    const usd = await seedHeld(kid.id, 'confirmed', 'usd@example.com', undefined, 6250)
    expect((await resolve(usd.rewardId, 'release')).data).toMatchObject({ ok: true, status: 'rewarded', amount: 6250 })
    expect(await money(kid.id)).toEqual({ balance: 6250, pet_coins: 6250 })
    expect(await queryOne('SELECT amount_sats FROM referral_rewards WHERE id = $1', [usd.rewardId])).toEqual({ amount_sats: 6250 })

    const none = await seedHeld(kid.id, 'confirmed', 'none@example.com', undefined, null)
    expect((await resolve(none.rewardId, 'release')).data).toMatchObject({ ok: false, reason: 'ineligible', skip_reason: 'reward_unknown', status: 'skipped' })
    expect(await money(kid.id)).toEqual({ balance: 6250, pet_coins: 6250 })
    expect(await txCount(kid.id)).toBe(1)
  })

  it('records when a released reward was paid, so the pet notice window starts then', async () => {
    const kid = await seedKid()
    const { rewardId } = await seedHeld(kid.id)
    await queryDB(`UPDATE referral_rewards SET created_at = NOW() - INTERVAL '10 days' WHERE id = $1`, [rewardId])
    await resolve(rewardId, 'release')
    const row = await queryOne<{ fresh: boolean }>(`SELECT rewarded_at > NOW() - INTERVAL '1 minute' AS fresh FROM referral_rewards WHERE id = $1`, [rewardId])
    expect(row.fresh).toBe(true)
  })

  it('concurrent releases (double click, two admins) pay once', async () => {
    const kid = await seedKid()
    const { rewardId } = await seedHeld(kid.id)
    const results = await Promise.all([resolve(rewardId, 'release'), resolve(rewardId, 'release'), resolve(rewardId, 'release')])
    expect(results.every((r) => r.error === null && (r.data as any).ok)).toBe(true)
    expect(results.filter((r) => !(r.data as any).repeat)).toHaveLength(1)
    expect(await money(kid.id)).toEqual({ balance: 10000, pet_coins: 10000 })
    expect(await txCount(kid.id)).toBe(1)
  })

  it('decline pays nothing, and a declined reward cannot be released', async () => {
    const kid = await seedKid()
    const { rewardId } = await seedHeld(kid.id)
    expect((await resolve(rewardId, 'decline')).data).toMatchObject({ ok: true, status: 'declined' })
    expect((await resolve(rewardId, 'decline')).data).toMatchObject({ ok: true, repeat: true })
    expect((await resolve(rewardId, 'release')).data).toMatchObject({ ok: false, reason: 'not_held', status: 'declined' })
    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })
    expect(await txCount(kid.id)).toBe(0)
  })

  it('only held rewards: a paid or skipped one, a cancelled order, or a bad request is refused', async () => {
    const kid = await seedKid()
    const order = await seedOrder(kid.id)
    const skipped = await queryOne<{ id: string }>(
      `INSERT INTO referral_rewards (order_id, referrer_id, status, reason) VALUES ($1, $2, 'skipped', 'family') RETURNING id`,
      [order.id, kid.id]
    )
    expect((await resolve(skipped.id, 'release')).data).toMatchObject({ ok: false, reason: 'not_held', status: 'skipped' })
    const cancelled = await seedHeld(kid.id, 'cancelled')
    expect((await resolve(cancelled.rewardId, 'release')).data).toMatchObject({ ok: false, reason: 'order_not_paid' })
    expect((await resolve(cancelled.rewardId, 'pay')).data).toMatchObject({ ok: false, reason: 'bad_request' })
    expect((await resolve(crypto.randomUUID(), 'release')).data).toMatchObject({ ok: false, reason: 'not_found' })
    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })
  })

  it('only the service role can call it', async () => {
    const kid = await seedKid()
    const { rewardId } = await seedHeld(kid.id)
    for (const client of [getAnonClient(), getAuthenticatedClient(kid.id)]) {
      const { error } = await client.rpc('admin_resolve_referral_reward' as any, { p_reward_id: rewardId, p_action: 'release', p_admin: 'x' })
      expect(error).not.toBeNull()
      const alerts = await client.from('referral_alerts' as any).select('*')
      expect(alerts.data ?? []).toEqual([])
    }
    expect(await money(kid.id)).toEqual({ balance: 0, pet_coins: 0 })
  })
})
