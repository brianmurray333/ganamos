/**
 * Integration tests for supabase/migrations/20261225000000_coin_rules.sql against the
 * real local database:
 *  - only an active account spends pet coins (spend_coins, spend_pet_coins,
 *    pet_shop_buy, pet_revive and the device routes), refused as 'account_inactive';
 *  - coins never go below zero, also when spends race;
 *  - pay_fix_reward: a fixer paid for their own job (posted or funded by them)
 *    gets the sats but no coins; anyone else still earns coins 1:1.
 *
 * Run: npm run test:integration
 */
import { describe, it, expect, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { seedUser, seedDevice, queryDB, queryOne } from './helpers'
import { getServiceClient, getAnonClient, getAuthenticatedClient } from './helpers/db-client'
import { getPool } from '../setup-db'
import { POST as SPEND } from '@/app/api/device/spend-coins/route'
import { POST as SYNC } from '@/app/api/device/economy/sync/route'

const createdPostIds: string[] = []

afterEach(async () => {
  if (createdPostIds.length) {
    await queryDB('DELETE FROM posts WHERE id = ANY($1::uuid[])', [createdPostIds])
    createdPostIds.length = 0
  }
})

const coins = async (id: string) =>
  (await queryOne<{ pet_coins: number }>('SELECT pet_coins FROM profiles WHERE id = $1', [id])).pet_coins
const profile = (id: string) =>
  queryOne<{ balance: number; pet_coins: number }>('SELECT balance, pet_coins FROM profiles WHERE id = $1', [id])
const spends = (userId: string) =>
  queryDB<{ amount: number; action: string }>('SELECT amount, action FROM pending_spends WHERE user_id = $1', [userId])

// The status guard trigger keeps a profile's status unless the change comes
// with the service role's claims (as the app's server sends it), so set the
// claims for this one transaction, then check the change really stuck.
async function setStatus(id: string, status: string, deleted = false) {
  const client = await getPool().connect()
  try {
    await client.query('BEGIN')
    await client.query(`SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
    await client.query('UPDATE profiles SET status = $2, deleted_at = $3 WHERE id = $1', [
      id, status, deleted ? new Date().toISOString() : null,
    ])
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
  const row = await queryOne<{ status: string | null; deleted_at: string | null }>(
    'SELECT status, deleted_at FROM profiles WHERE id = $1', [id]
  )
  expect(row.status).toBe(status)
  if (deleted) expect(row.deleted_at).not.toBeNull()
}

const deviceReq = (path: string, deviceId: string, body: unknown) =>
  new NextRequest(`http://localhost:3000${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Device-Id': deviceId },
    body: JSON.stringify(body),
  })

async function seedPost(overrides: Record<string, any> = {}) {
  const id = overrides.id ?? crypto.randomUUID()
  const row = { id, title: 'Coin rules post', description: 'Coin rules post', reward: 1000, fixed: false, ...overrides }
  const cols = Object.keys(row)
  await queryDB(
    `INSERT INTO posts (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`,
    cols.map(c => (row as any)[c])
  )
  createdPostIds.push(id)
  return id
}

// ============================================================================
describe('only an active account spends pet coins', () => {
  it.each([
    ['suspended', false],
    ['deleted', true],
  ])('spend_coins refuses a %s account (account_inactive) and records nothing', async (status, deleted) => {
    const user = await seedUser({ balance: 500, petCoins: 300 })
    const device = await seedDevice(user.id)
    await setStatus(user.id, status, deleted)

    const { data, error } = await getServiceClient().rpc('spend_coins' as any, {
      p_spend_id: crypto.randomUUID(),
      p_device_id: device.id,
      p_user_id: user.id,
      p_amount: 50,
      p_action: 'feed',
      p_timestamp: new Date().toISOString(),
    })

    expect(data).toBeNull()
    expect(error?.message).toContain('account_inactive')
    expect(await coins(user.id)).toBe(300)
    expect(await spends(user.id)).toEqual([])
  })

  it('spend_pet_coins refuses a suspended account', async () => {
    const user = await seedUser({ balance: 500, petCoins: 300 })
    await setStatus(user.id, 'suspended')

    const { data, error } = await getServiceClient().rpc('spend_pet_coins' as any, {
      p_user_id: user.id, p_device_id: null, p_amount: 10, p_action: 'feed',
    })

    expect(error).toBeNull()
    expect(data).toEqual({ ok: false, reason: 'account_inactive' })
    expect(await coins(user.id)).toBe(300)
  })

  it('pet_shop_buy and pet_revive refuse a suspended account', async () => {
    const user = await seedUser({ balance: 500, petCoins: 5000 })
    const device = await seedDevice(user.id)
    await setStatus(user.id, 'suspended')
    const svc = getServiceClient()

    const buy = await svc.rpc('pet_shop_buy' as any, {
      p_user_id: user.id, p_device_id: device.id, p_item_id: 'wizard', p_price: 800, p_memo: null,
      p_client_purchase_id: crypto.randomUUID(),
    })
    const revive = await svc.rpc('pet_revive' as any, {
      p_user_id: user.id, p_device_id: device.id, p_client_revive_id: crypto.randomUUID(),
    })

    expect(buy.data).toEqual({ ok: false, reason: 'account_inactive' })
    expect(revive.data).toEqual({ ok: false, reason: 'account_inactive' })
    expect(await coins(user.id)).toBe(5000)
  })

  it('the spend-coins route refuses a suspended account (403) and keeps its coins', async () => {
    const user = await seedUser({ balance: 500, petCoins: 300 })
    const device = await seedDevice(user.id, { coins: 300 })
    await setStatus(user.id, 'suspended')

    const res = await SPEND(deviceReq('/api/device/spend-coins', device.id, { amount: 10, action: 'feed' }))

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ success: false, error: 'account_inactive' })
    expect(await coins(user.id)).toBe(300)
  })

  it('the economy sync route refuses a suspended account (403) and keeps its coins', async () => {
    const user = await seedUser({ balance: 500, petCoins: 300 })
    const device = await seedDevice(user.id, { coins: 300 })
    await setStatus(user.id, 'suspended')

    const res = await SYNC(deviceReq('/api/device/economy/sync', device.id, { spendId: crypto.randomUUID(), amount: 10, action: 'feed' }))

    expect(res.status).toBe(403)
    expect(await coins(user.id)).toBe(300)
    expect(await spends(user.id)).toEqual([])
  })

  it('an active account still spends through the spend-coins route, with a history row', async () => {
    const user = await seedUser({ balance: 500, petCoins: 300 })
    const device = await seedDevice(user.id, { coins: 300 })

    const res = await SPEND(deviceReq('/api/device/spend-coins', device.id, { amount: 40, action: 'feed' }))

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true, coinsSpent: 40, newCoinBalance: 260 })
    expect(await coins(user.id)).toBe(260)
    expect(await spends(user.id)).toEqual([{ amount: 40, action: 'feed' }])
  })

  it('spend_pet_coins is service_role only', async () => {
    const user = await seedUser({ petCoins: 300 })
    const args = { p_user_id: user.id, p_device_id: null, p_amount: 10, p_action: 'feed' }

    const anon = await getAnonClient().rpc('spend_pet_coins' as any, args)
    const authed = await getAuthenticatedClient(user.id).rpc('spend_pet_coins' as any, args)

    expect(anon.error).toBeTruthy()
    expect(authed.error).toBeTruthy()
    expect(await coins(user.id)).toBe(300)
  })
})

// ============================================================================
describe('coins never go below zero', () => {
  it('spend_pet_coins refuses a spend larger than the balance', async () => {
    const user = await seedUser({ balance: 500, petCoins: 20 })

    const { data } = await getServiceClient().rpc('spend_pet_coins' as any, {
      p_user_id: user.id, p_device_id: null, p_amount: 21, p_action: 'game',
    })

    expect(data).toEqual({ ok: false, reason: 'insufficient', coins: 20 })
    expect(await coins(user.id)).toBe(20)
  })

  it('racing spends take only what is there (row lock)', async () => {
    const user = await seedUser({ balance: 500, petCoins: 100 })
    const svc = getServiceClient()

    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        svc.rpc('spend_pet_coins' as any, { p_user_id: user.id, p_device_id: null, p_amount: 30, p_action: 'feed' })
      )
    )

    const ok = results.filter(r => (r.data as any)?.ok)
    expect(ok).toHaveLength(3)
    results.filter(r => !(r.data as any)?.ok).forEach(r => expect((r.data as any).reason).toBe('insufficient'))
    expect(await coins(user.id)).toBe(10)
  })

  it('the spend-coins route refuses a spend larger than the balance', async () => {
    const user = await seedUser({ balance: 500, petCoins: 5 })
    const device = await seedDevice(user.id, { coins: 5 })

    const res = await SPEND(deviceReq('/api/device/spend-coins', device.id, { amount: 10, action: 'game' }))

    expect(res.status).toBe(400)
    expect(await coins(user.id)).toBe(5)
  })

  it('spend_coins (offline sync) settles a short balance at 0, never below', async () => {
    const user = await seedUser({ balance: 500, petCoins: 10 })
    const device = await seedDevice(user.id)

    const { data } = await getServiceClient().rpc('spend_coins' as any, {
      p_spend_id: crypto.randomUUID(), p_device_id: device.id, p_user_id: user.id,
      p_amount: 50, p_action: 'game', p_timestamp: new Date().toISOString(),
    })

    expect((data as any[])[0]).toMatchObject({ new_balance: 0, success: true })
    expect(await coins(user.id)).toBe(0)
  })
})

// ============================================================================
describe('pay_fix_reward: no coins for your own job', () => {
  const pay = (postId: string, fixerId: string) =>
    getServiceClient().rpc('pay_fix_reward' as any, { p_post_id: postId, p_fixer_id: fixerId, p_memo: 'Fix reward earned: test' })

  it('a poster fixing their own job gets the sats back but no coins', async () => {
    const poster = await seedUser({ balance: 100, petCoins: 40 })
    const postId = await seedPost({ user_id: poster.id, reward: 1000 })

    const { data, error } = await pay(postId, poster.id)

    expect(error).toBeNull()
    expect((data as any[])[0]).toMatchObject({ amount: 1000, new_balance: 1100 })
    expect(await profile(poster.id)).toEqual({ balance: 1100, pet_coins: 40 })
  })

  it('the account that funded the job gets no coins for fixing it either', async () => {
    const funder = await seedUser({ balance: 100, petCoins: 40 })
    const tx = await queryOne<{ id: string }>(
      `INSERT INTO transactions (user_id, type, amount, status, memo)
       VALUES ($1, 'internal', -500, 'completed', 'Post reward for: test') RETURNING id`,
      [funder.id]
    )
    const postId = await seedPost({ reward: 500, funding_transaction_id: tx.id })

    const { error } = await pay(postId, funder.id)

    expect(error).toBeNull()
    expect(await profile(funder.id)).toEqual({ balance: 600, pet_coins: 40 })
  })

  it('anyone else fixing the job still earns coins 1:1 with the sats', async () => {
    const poster = await seedUser({ balance: 0, petCoins: 0 })
    const fixer = await seedUser({ balance: 100, petCoins: 40 })
    const postId = await seedPost({ user_id: poster.id, reward: 700 })

    const { error } = await pay(postId, fixer.id)

    expect(error).toBeNull()
    expect(await profile(fixer.id)).toEqual({ balance: 800, pet_coins: 740 })
    expect(await profile(poster.id)).toEqual({ balance: 0, pet_coins: 0 })
  })
})
