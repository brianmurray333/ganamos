/**
 * POST /api/device/game-count: a pet reports its kid's games started today.
 * The fake RPC has the SQL's semantics (keep the highest count, cap 200).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

const rate = vi.hoisted(() => ({ allowed: true }))
vi.mock('@/lib/rate-limiter', () => ({
  checkRateLimit: vi.fn(() => ({ allowed: rate.allowed, totalRequests: 1, resetTime: Date.now() + 60000 })),
  RATE_LIMITS: { DEVICE_CONFIG: { requests: 30, window: 60 } },
}))

import { POST } from '@/app/api/device/game-count/route'
import { checkRateLimit } from '@/lib/rate-limiter'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const DEVICE = '11111111-2222-4333-8444-555555555555'
const PARENT_DEVICE = '11111111-2222-4333-8444-666666666666'
const FAMILY = 'fam-1'
const PARENT = 'parent-1'
const KID = 'kid-1'
const today = new Date().toISOString().slice(0, 10)

let fake: FakeSupabase

function report(body: unknown, deviceId = DEVICE) {
  return POST(
    new NextRequest(`http://localhost/api/device/game-count?deviceId=${deviceId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}
const row = () => fake.rows('game_time_daily', (r) => r.user_id === KID && r.day === today)[0]

beforeEach(() => {
  vi.clearAllMocks()
  rate.allowed = true
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const fam = { kind: 'family', created_by: PARENT }
  fake = createFakeSupabase({
    devices: [
      { id: DEVICE, user_id: KID, status: 'paired' },
      { id: PARENT_DEVICE, user_id: PARENT, status: 'paired' },
    ],
    groups: [{ id: FAMILY, kind: 'family', created_by: PARENT, games_per_day: 5 }],
    group_members: [
      { id: 'm1', group_id: FAMILY, user_id: PARENT, role: 'admin', status: 'approved', created_at: '2026-01-01', groups: fam },
      { id: 'm2', group_id: FAMILY, user_id: KID, role: 'member', status: 'approved', created_at: '2026-01-02', groups: fam },
    ],
    connected_accounts: [{ id: 'c1', primary_user_id: PARENT, connected_user_id: KID }],
    game_time_daily: [],
  }).install()
  // Same as ganamos_record_game_started: insert or keep the higher count, cap 200
  fake.rpcHandlers.ganamos_record_game_started = (args, role) => {
    if (role !== 'admin') return { data: null, error: { message: 'permission denied', code: '42501' } }
    const n = Math.min(Math.max(args.p_count ?? 0, 0), 200)
    const rows = fake.tables.game_time_daily
    let r = rows.find((x) => x.user_id === args.p_user_id && x.day === args.p_day)
    if (!r) rows.push((r = { user_id: args.p_user_id, day: args.p_day, games_played: 0, bonus_games: 0 }))
    r.games_played = Math.max(r.games_played, n)
    return { data: r.games_played, error: null }
  }
})

describe('POST /api/device/game-count', () => {
  it("saves the count for the device's paired owner and answers with the limit and bonus", async () => {
    fake.tables.game_time_daily.push({ user_id: KID, day: today, games_played: 0, bonus_games: 3 })
    const res = await report({ day: today, gamesToday: 2 })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, gamesToday: 2, gameLimitGames: 5, gameBonusGames: 3 })
    expect(row().games_played).toBe(2)
  })

  it('keeps the highest count: a lower or repeated report never lowers it', async () => {
    await report({ day: today, gamesToday: 4 })
    const lower = await report({ day: today, gamesToday: 1 })
    expect((await lower.json()).gamesToday).toBe(4)
    await report({ day: today, gamesToday: 4 })
    expect(row().games_played).toBe(4)
    await report({ day: today, gamesToday: 5 })
    expect(row().games_played).toBe(5)
  })

  it('caps a count above 200', async () => {
    const res = await report({ day: today, gamesToday: 10_000 })
    expect((await res.json()).gamesToday).toBe(200)
    const call = fake.ops((o) => o.op === 'rpc')[0]
    expect(call.payload.p_count).toBe(200)
  })

  it('writes only for the pet\'s owner, whatever the body says', async () => {
    await report({ day: today, gamesToday: 3, userId: PARENT, p_user_id: PARENT })
    const call = fake.ops((o) => o.op === 'rpc')[0]
    expect(call.payload.p_user_id).toBe(KID)
    expect(call.role).toBe('admin')
  })

  it("a parent's own pet has no limit", async () => {
    const res = await report({ day: today, gamesToday: 1 }, PARENT_DEVICE)
    expect((await res.json()).gameLimitGames).toBe(0)
  })

  it('no limit is 0', async () => {
    fake.tables.groups[0].games_per_day = null
    expect((await (await report({ day: today, gamesToday: 1 })).json()).gameLimitGames).toBe(0)
  })

  it('refuses a day far from today, a bad count and an unknown or unpaired pet', async () => {
    expect((await report({ day: '2020-01-01', gamesToday: 1 })).status).toBe(400)
    expect((await report({ day: today, gamesToday: -1 })).status).toBe(400)
    expect((await report({ day: today, gamesToday: 1.5 })).status).toBe(400)
    expect((await report({ day: today, gamesToday: '3' })).status).toBe(400)
    expect((await report({ day: today })).status).toBe(400)
    expect((await report({ day: today, gamesToday: 1 }, '99999999-2222-4333-8444-555555555555')).status).toBe(404)
    fake.tables.devices[0].status = 'unpaired'
    expect((await report({ day: today, gamesToday: 1 })).status).toBe(404)
    expect(fake.ops((o) => o.op === 'rpc')).toHaveLength(0)
  })

  it('is rate limited per device', async () => {
    rate.allowed = false
    expect((await report({ day: today, gamesToday: 1 })).status).toBe(429)
    expect(vi.mocked(checkRateLimit)).toHaveBeenCalledWith(`game-count:${DEVICE}`, expect.anything())
  })

  it('a 500 when the save fails', async () => {
    fake.failOp = (op) => (op.op === 'rpc' ? { message: 'boom' } : null)
    expect((await report({ day: today, gamesToday: 1 })).status).toBe(500)
  })
})
