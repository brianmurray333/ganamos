/**
 * POST /api/device/pet/revive (app/api/device/pet/revive/route.ts). The
 * database function pet_revive is emulated with the same rules as the SQL in
 * supabase/migrations/20261222000000_pet_revive.sql
 * (reason 'account_inactive' since 20261225000000_coin_rules.sql).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/device/pet/revive/route'
import { hashGameSecret } from '@/lib/game-rooms'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const KID = 'kid-1'
const SECRET = 'a'.repeat(64)
let DEVICE = ''
let n = 0
let db: FakeSupabase
let calls: any[]

const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`

function setup({ coins = 250, status = 'paired', kid = 'active' } = {}) {
  DEVICE = uuid(2000 + ++n)
  calls = []
  db = createFakeSupabase({
    devices: [{ id: DEVICE, user_id: KID, pet_name: 'Biscuit', status, game_secret_hash: hashGameSecret(SECRET) }],
    profiles: [{ id: KID, balance: 5000, pet_coins: coins, status: kid }],
    pet_revives: [],
  }).install()
  db.rpcHandlers.pet_revive = (a: any) => {
    calls.push(a)
    const profile = db.tables.profiles.find((p: any) => p.id === a.p_user_id)!
    if ((profile.status ?? 'active') !== 'active') return { data: { ok: false, reason: 'account_inactive' }, error: null }
    if (db.tables.pet_revives.some((r: any) => r.user_id === a.p_user_id && r.client_revive_id === a.p_client_revive_id))
      return { data: { ok: true, repeat: true, coins: profile.pet_coins, cost: 100 }, error: null }
    if (profile.pet_coins < 100) return { data: { ok: false, reason: 'insufficient', coins: profile.pet_coins }, error: null }
    profile.pet_coins -= 100
    db.tables.pet_revives.push({ user_id: a.p_user_id, client_revive_id: a.p_client_revive_id, cost: 100 })
    return { data: { ok: true, repeat: false, coins: profile.pet_coins, cost: 100 }, error: null }
  }
}

const revive = async (body: unknown, secret = SECRET) => {
  const res = await POST(
    new NextRequest('http://localhost/api/device/pet/revive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': DEVICE, 'X-Device-Secret': secret },
      body: JSON.stringify(body),
    }),
  )
  return { status: res.status, body: await res.json() }
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/device/pet/revive', () => {
  it('takes 100 coins, whatever the request says', async () => {
    setup()
    const { status, body } = await revive({ reviveId: uuid(1), cost: 1, amount: 0 })
    expect(status).toBe(200)
    expect(body).toEqual({ success: true, coins: 150, cost: 100 })
    expect(calls[0]).toEqual({ p_user_id: KID, p_device_id: DEVICE, p_client_revive_id: uuid(1) })
    expect(db.tables.profiles[0].balance).toBe(5000) // sats never move
  })

  it('a retried revive id charges once', async () => {
    setup()
    await revive({ reviveId: uuid(1) })
    const again = await revive({ reviveId: uuid(1) })
    expect(again.status).toBe(200)
    expect(db.tables.profiles[0].pet_coins).toBe(150)
    expect(db.tables.pet_revives).toHaveLength(1)
  })

  it('returns 402 with the coins when there are fewer than 100', async () => {
    setup({ coins: 40 })
    const { status, body } = await revive({ reviveId: uuid(1) })
    expect(status).toBe(402)
    expect(body).toMatchObject({ coins: 40, cost: 100 })
    expect(db.tables.profiles[0].pet_coins).toBe(40)
  })

  it('needs a revive id', async () => {
    setup()
    expect((await revive({})).status).toBe(400)
    expect((await revive({ reviveId: 'not-a-uuid' })).status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it('rejects a wrong secret and an unpaired pet', async () => {
    setup()
    expect((await revive({ reviveId: uuid(1) }, 'b'.repeat(64))).status).toBe(401)
    setup({ status: 'unpaired' })
    expect((await revive({ reviveId: uuid(1) })).status).toBe(401)
    expect(calls).toHaveLength(0)
  })

  it('refuses an inactive account', async () => {
    setup({ kid: 'deleted' })
    expect((await revive({ reviveId: uuid(1) })).status).toBe(403)
  })

  it('refuses a suspended account and keeps its coins', async () => {
    setup({ kid: 'suspended' })
    const { status, body } = await revive({ reviveId: uuid(1) })
    expect(status).toBe(403)
    expect(body.success).toBe(false)
    expect(db.tables.profiles[0].pet_coins).toBe(250)
    expect(db.tables.pet_revives).toHaveLength(0)
  })
})
