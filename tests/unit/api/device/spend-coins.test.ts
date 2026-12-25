/**
 * The pet's coin spends: POST /api/device/spend-coins and
 * POST /api/device/economy/sync. The database functions spend_pet_coins and
 * spend_coins are emulated with the same rules as the SQL in
 * supabase/migrations/20261225000000_coin_rules.sql: only an active account
 * spends, and coins never go below zero.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/rate-limiter', () => ({
  checkRateLimit: vi.fn(() => ({ allowed: true, totalRequests: 1, resetTime: Date.now() + 60_000 })),
  RATE_LIMITS: { DEVICE_SPEND: {}, DEVICE_SYNC: {} },
}))

import { POST as SPEND } from '@/app/api/device/spend-coins/route'
import { POST as SYNC } from '@/app/api/device/economy/sync/route'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const KID = 'kid-1'
const DEVICE = 'device-1'
let db: FakeSupabase
let calls: Record<string, any[]>

const active = (p: any) => (p.status ?? 'active') === 'active' && !p.deleted_at

function setup({ coins = 100, status = 'active' as string | null, deletedAt = null as string | null, deviceCoins = 100 } = {}) {
  calls = { spend_pet_coins: [], spend_coins: [] }
  db = createFakeSupabase({
    devices: [{ id: DEVICE, user_id: KID, status: 'paired', coins: deviceCoins }],
    profiles: [{ id: KID, balance: 5000, pet_coins: coins, status, deleted_at: deletedAt }],
    pending_spends: [],
  }).install()

  db.rpcHandlers.spend_pet_coins = (a: any) => {
    calls.spend_pet_coins.push(a)
    const p = db.tables.profiles.find((r: any) => r.id === a.p_user_id)
    if (!p) return { data: { ok: false, reason: 'no_profile' }, error: null }
    if (!active(p)) return { data: { ok: false, reason: 'account_inactive' }, error: null }
    if (!Number.isInteger(a.p_amount) || a.p_amount <= 0 || a.p_amount > 10000)
      return { data: { ok: false, reason: 'bad_amount' }, error: null }
    if ((p.pet_coins ?? 0) < a.p_amount) return { data: { ok: false, reason: 'insufficient', coins: p.pet_coins ?? 0 }, error: null }
    p.pet_coins -= a.p_amount
    db.tables.pending_spends.push({ user_id: a.p_user_id, device_id: a.p_device_id, amount: a.p_amount, action: a.p_action })
    return { data: { ok: true, coins: p.pet_coins, spent: a.p_amount }, error: null }
  }

  db.rpcHandlers.spend_coins = (a: any) => {
    calls.spend_coins.push(a)
    const p = db.tables.profiles.find((r: any) => r.id === a.p_user_id)
    if (!p) return { data: null, error: { message: 'pending_spends_user_id_fkey', code: '23503' } }
    if (!active(p)) return { data: null, error: { message: 'account_inactive', code: 'P0001' } }
    const seen = db.tables.pending_spends.some((s: any) => s.spend_id === a.p_spend_id && s.device_id === a.p_device_id)
    if (seen) return { data: [{ new_balance: p.pet_coins ?? 0, already_processed: true, success: true }], error: null }
    db.tables.pending_spends.push({ spend_id: a.p_spend_id, device_id: a.p_device_id, user_id: a.p_user_id, amount: a.p_amount })
    p.pet_coins = Math.max(0, (p.pet_coins ?? 0) - a.p_amount)
    return { data: [{ new_balance: p.pet_coins, already_processed: false, success: true }], error: null }
  }
}

const post = async (handler: (r: NextRequest) => Promise<Response>, path: string, body: unknown) => {
  const res = await handler(
    new NextRequest(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': DEVICE },
      body: JSON.stringify(body),
    }),
  )
  return { status: res.status, body: await res.json() }
}
const spend = (body: unknown) => post(SPEND, '/api/device/spend-coins', body)
const sync = (body: unknown) => post(SYNC, '/api/device/economy/sync', body)

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('POST /api/device/spend-coins', () => {
  it('spends through spend_pet_coins and returns the new balance', async () => {
    setup({ coins: 100, deviceCoins: 100 })
    const { status, body } = await spend({ amount: 30, action: 'feed' })
    expect(status).toBe(200)
    expect(body).toEqual({ success: true, coinsSpent: 30, newCoinBalance: 70, action: 'feed' })
    expect(calls.spend_pet_coins).toEqual([{ p_user_id: KID, p_device_id: DEVICE, p_amount: 30, p_action: 'feed' }])
    expect(db.tables.profiles[0].pet_coins).toBe(70)
    expect(db.tables.devices[0].coins).toBe(70)
  })

  it('never writes pet_coins directly (the database function does it under a lock)', async () => {
    setup()
    await spend({ amount: 10, action: 'feed' })
    expect(db.ops((op: any) => op.table === 'profiles' && op.op === 'update')).toEqual([])
  })

  it.each([
    ['suspended', 'suspended', null],
    ['deleted', 'deleted', null],
    ['soft-deleted', 'active', '2026-12-01T00:00:00Z'],
  ])('refuses a %s account with account_inactive (403) and keeps its coins', async (_label, status, deletedAt) => {
    setup({ coins: 100, status, deletedAt })
    const { status: code, body } = await spend({ amount: 10, action: 'feed' })
    expect(code).toBe(403)
    expect(body).toEqual({ success: false, error: 'account_inactive' })
    expect(db.tables.profiles[0].pet_coins).toBe(100)
    expect(db.tables.devices[0].coins).toBe(100)
    expect(db.tables.pending_spends).toEqual([])
  })

  it('refuses a spend larger than the balance (coins never go negative)', async () => {
    setup({ coins: 5 })
    const { status, body } = await spend({ amount: 10, action: 'game' })
    expect(status).toBe(400)
    expect(body).toEqual({ success: false, error: 'Insufficient coins', currentCoins: 5, required: 10 })
    expect(db.tables.profiles[0].pet_coins).toBe(5)
  })

  it('can spend the whole balance down to exactly 0', async () => {
    setup({ coins: 10 })
    const { status, body } = await spend({ amount: 10, action: 'heal' })
    expect(status).toBe(200)
    expect(body.newCoinBalance).toBe(0)
  })

  it.each([[0], [-5], [1.5], ['abc']])('refuses amount %p before touching the database', async (amount) => {
    setup()
    const { status, body } = await spend({ amount, action: 'feed' })
    expect(status).toBe(400)
    expect(body.error).toBe('Valid amount required')
    expect(calls.spend_pet_coins).toEqual([])
  })

  it('returns 404 when the device is not paired', async () => {
    setup()
    db.tables.devices[0].status = 'unpaired'
    expect((await spend({ amount: 1, action: 'feed' })).status).toBe(404)
    expect(calls.spend_pet_coins).toEqual([])
  })

  it('returns 500 when the database call fails', async () => {
    setup()
    db.rpcHandlers.spend_pet_coins = () => ({ data: null, error: { message: 'boom' } })
    const { status, body } = await spend({ amount: 1, action: 'feed' })
    expect(status).toBe(500)
    expect(body.success).toBe(false)
  })
})

describe('POST /api/device/economy/sync', () => {
  it('spends an active account\'s coins', async () => {
    setup({ coins: 100 })
    const { status, body } = await sync({ spendId: 's-1', amount: 25, action: 'feed' })
    expect(status).toBe(200)
    expect(body).toMatchObject({ success: true, newCoinBalance: 75, spendId: 's-1' })
  })

  it('refuses a suspended account with account_inactive (403) and keeps its coins', async () => {
    setup({ coins: 100, status: 'suspended' })
    const { status, body } = await sync({ spendId: 's-1', amount: 25, action: 'feed' })
    expect(status).toBe(403)
    expect(body).toEqual({ success: false, error: 'account_inactive' })
    expect(db.tables.profiles[0].pet_coins).toBe(100)
    expect(db.tables.pending_spends).toEqual([])
  })

  it('settles a short balance at 0, never below', async () => {
    setup({ coins: 10 })
    const { status, body } = await sync({ spendId: 's-1', amount: 50, action: 'game' })
    expect(status).toBe(200)
    expect(body.newCoinBalance).toBe(0)
    expect(db.tables.profiles[0].pet_coins).toBe(0)
  })
})
