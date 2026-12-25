/**
 * Integration tests for supabase/migrations/20261225020000_coins_follow_sats.sql
 * against the real local database: when sats move between users, the pet
 * coins move with them, but only as many as the sender has.
 *  - sender loses min(N, sender's coins) and never goes below 0;
 *  - receiver gains exactly what the sender lost (no coins are created);
 *  - the sats move exactly as before.
 * Covers atomic_transfer (the app's transfer path) and the legacy
 * transfer_sats_to_username / family_transfer_sats.
 *
 * Run: npm run test:integration
 */
import { describe, it, expect } from 'vitest'
import { seedUser, seedConnectedAccount, queryDB, queryOne } from './helpers'
import { getServiceClient } from './helpers/db-client'

const profile = (id: string) =>
  queryOne<{ balance: number; pet_coins: number }>('SELECT balance, pet_coins FROM profiles WHERE id = $1', [id])

// Sends sats the way /api/wallet/transfer does: two pending ledger rows, then
// atomic_transfer completes them and moves the balances.
async function atomicTransfer(senderId: string, receiverId: string, amount: number) {
  const service = getServiceClient()
  const senderTx = crypto.randomUUID()
  const receiverTx = crypto.randomUUID()
  const { error: insertError } = await service.from('transactions').insert([
    { id: senderTx, user_id: senderId, type: 'internal', amount: -amount, status: 'pending', memo: 'Transfer' },
    { id: receiverTx, user_id: receiverId, type: 'internal', amount, status: 'pending', memo: 'Transfer' },
  ] as any)
  expect(insertError).toBeNull()
  const { data, error } = await service.rpc('atomic_transfer', {
    p_sender_id: senderId,
    p_receiver_id: receiverId,
    p_amount: amount,
    p_sender_tx_id: senderTx,
    p_receiver_tx_id: receiverTx,
  })
  expect(error).toBeNull()
  return data as any
}

// The legacy functions check the stored balance against the ledger, so give
// the user a completed deposit matching their seeded balance.
async function seedLedgerUser(opts: { balance: number; petCoins: number; name?: string }) {
  const user = await seedUser(opts)
  await queryDB(
    `INSERT INTO transactions (user_id, type, amount, status, memo) VALUES ($1, 'deposit', $2, 'completed', 'Seed')`,
    [user.id, opts.balance]
  )
  expect((await profile(user.id)).balance).toBe(opts.balance)
  return user
}

describe('atomic_transfer: pet coins follow sats, capped at what the sender has', () => {
  it('a sender with plenty of coins: both sides move by N', async () => {
    const sender = await seedUser({ balance: 1000, petCoins: 800 })
    const receiver = await seedUser({ balance: 100, petCoins: 50 })

    const result = await atomicTransfer(sender.id, receiver.id, 300)
    expect(result).toMatchObject({ success: true, coins_moved: 300 })
    expect(await profile(sender.id)).toEqual({ balance: 700, pet_coins: 500 })
    expect(await profile(receiver.id)).toEqual({ balance: 400, pet_coins: 350 })
  })

  it('a sender with fewer coins than N ends at 0; the receiver gains only what the sender had', async () => {
    const sender = await seedUser({ balance: 1000, petCoins: 120 })
    const receiver = await seedUser({ balance: 0, petCoins: 10 })

    const result = await atomicTransfer(sender.id, receiver.id, 500)
    expect(result).toMatchObject({ success: true, coins_moved: 120 })
    // Sats move in full, exactly as before
    expect(await profile(sender.id)).toEqual({ balance: 500, pet_coins: 0 })
    expect(await profile(receiver.id)).toEqual({ balance: 500, pet_coins: 130 })
  })

  it('a sender with 0 coins: the receiver gains no coins', async () => {
    const sender = await seedUser({ balance: 1000, petCoins: 0 })
    const receiver = await seedUser({ balance: 0, petCoins: 7 })

    const result = await atomicTransfer(sender.id, receiver.id, 250)
    expect(result).toMatchObject({ success: true, coins_moved: 0 })
    expect(await profile(sender.id)).toEqual({ balance: 750, pet_coins: 0 })
    expect(await profile(receiver.id)).toEqual({ balance: 250, pet_coins: 7 })
  })

  it('bouncing sats back and forth never increases the total coins', async () => {
    const a = await seedUser({ balance: 1000, petCoins: 30 })
    const b = await seedUser({ balance: 1000, petCoins: 0 })
    const total = async () => (await profile(a.id)).pet_coins + (await profile(b.id)).pet_coins
    const start = await total()

    for (let i = 0; i < 4; i++) {
      expect((await atomicTransfer(a.id, b.id, 400)).success).toBe(true)
      expect(await total()).toBeLessThanOrEqual(start)
      expect((await atomicTransfer(b.id, a.id, 400)).success).toBe(true)
      expect(await total()).toBeLessThanOrEqual(start)
    }
    expect(await total()).toBe(start)
    expect((await profile(a.id)).pet_coins).toBeGreaterThanOrEqual(0)
    expect((await profile(b.id)).pet_coins).toBeGreaterThanOrEqual(0)
    // Sats end where they started
    expect((await profile(a.id)).balance).toBe(1000)
    expect((await profile(b.id)).balance).toBe(1000)
  })

  it('a refused transfer moves no coins', async () => {
    const sender = await seedUser({ balance: 100, petCoins: 100 })
    const receiver = await seedUser({ balance: 0, petCoins: 0 })

    const result = await atomicTransfer(sender.id, receiver.id, 500)
    expect(result).toMatchObject({ success: false, error: 'Insufficient balance' })
    expect(await profile(sender.id)).toEqual({ balance: 100, pet_coins: 100 })
    expect(await profile(receiver.id)).toEqual({ balance: 0, pet_coins: 0 })
  })
})

describe('legacy transfer functions follow the same rule', () => {
  it('transfer_sats_to_username caps the coins at what the sender has', async () => {
    const sender = await seedLedgerUser({ balance: 1000, petCoins: 40 })
    const receiver = await seedUser({ balance: 0, petCoins: 5 })
    const { username } = await queryOne<{ username: string }>('SELECT username FROM profiles WHERE id = $1', [receiver.id])

    const { data, error } = await getServiceClient().rpc('transfer_sats_to_username' as any, {
      p_from_user_id: sender.id, p_to_username: username, p_amount: 300, p_memo: 'test',
    })
    expect(error).toBeNull()
    expect(data).toMatchObject({ success: true, coins_moved: 40 })
    expect(await profile(sender.id)).toEqual({ balance: 700, pet_coins: 0 })
    expect(await profile(receiver.id)).toEqual({ balance: 300, pet_coins: 45 })
  })

  it('transfer_sats_to_username moves N coins when the sender has plenty', async () => {
    const sender = await seedLedgerUser({ balance: 1000, petCoins: 1000 })
    const receiver = await seedUser({ balance: 0, petCoins: 0 })
    const { username } = await queryOne<{ username: string }>('SELECT username FROM profiles WHERE id = $1', [receiver.id])

    const { data } = await getServiceClient().rpc('transfer_sats_to_username' as any, {
      p_from_user_id: sender.id, p_to_username: username, p_amount: 300, p_memo: 'test',
    })
    expect(data).toMatchObject({ success: true, coins_moved: 300 })
    expect(await profile(sender.id)).toEqual({ balance: 700, pet_coins: 700 })
    expect(await profile(receiver.id)).toEqual({ balance: 300, pet_coins: 300 })
  })

  it('family_transfer_sats caps the coins at what the sender has (0 coins: none move)', async () => {
    const parent = await seedLedgerUser({ balance: 1000, petCoins: 0, name: 'Parent' })
    const kid = await seedUser({ balance: 0, petCoins: 3, name: 'Kid' })
    await seedConnectedAccount(parent.id, kid.id)

    const { data, error } = await getServiceClient().rpc('family_transfer_sats' as any, {
      p_from_user_id: parent.id, p_to_user_id: kid.id, p_amount: 200, p_memo: 'test',
    })
    expect(error).toBeNull()
    expect(data).toMatchObject({ success: true, coins_moved: 0 })
    expect(await profile(parent.id)).toEqual({ balance: 800, pet_coins: 0 })
    expect(await profile(kid.id)).toEqual({ balance: 200, pet_coins: 3 })
  })

  it('family_transfer_sats with fewer coins than N', async () => {
    const parent = await seedLedgerUser({ balance: 1000, petCoins: 60, name: 'Parent' })
    const kid = await seedUser({ balance: 0, petCoins: 0, name: 'Kid' })
    await seedConnectedAccount(parent.id, kid.id)

    const { data } = await getServiceClient().rpc('family_transfer_sats' as any, {
      p_from_user_id: parent.id, p_to_user_id: kid.id, p_amount: 200, p_memo: 'test',
    })
    expect(data).toMatchObject({ success: true, coins_moved: 60 })
    expect(await profile(parent.id)).toEqual({ balance: 800, pet_coins: 0 })
    expect(await profile(kid.id)).toEqual({ balance: 200, pet_coins: 60 })
  })
})

describe('profiles.pet_coins can never be negative', () => {
  it('has a validated CHECK (pet_coins >= 0)', async () => {
    const row = await queryOne<{ convalidated: boolean; def: string }>(
      `SELECT convalidated, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conrelid = 'public.profiles'::regclass AND conname = 'profiles_pet_coins_nonnegative'`
    )
    expect(row.convalidated).toBe(true)
    expect(row.def).toContain('pet_coins >= 0')
  })

  it('a direct write below 0 is refused', async () => {
    const user = await seedUser({ balance: 0, petCoins: 0 })
    await expect(queryDB('UPDATE profiles SET pet_coins = -1 WHERE id = $1', [user.id])).rejects.toThrow(/profiles_pet_coins_nonnegative/)
    expect((await profile(user.id)).pet_coins).toBe(0)
  })
})
