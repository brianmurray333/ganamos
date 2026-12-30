/**
 * GET /api/device/config: games per day.
 * - gameLimitGames: the family's games a day for a kid's pet, 0 = no limit
 * - gameBonusGames, gamesToday: with a limit, for the pet's day (X-Game-Day)
 * - gameLimitMin: always 0, so firmware from before games per day (which
 *   reads 0 as "no time limit") never limits by minutes again
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/rate-limiter', () => ({
  checkRateLimit: vi.fn(() => ({ allowed: true, totalRequests: 1, resetTime: Date.now() + 60000 })),
  RATE_LIMITS: { DEVICE_CONFIG: { requests: 30, window: 60 } },
}))

import { GET } from '@/app/api/device/config/route'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const DEVICE = '11111111-2222-4333-8444-555555555555'
const PARENT_DEVICE = '11111111-2222-4333-8444-666666666666'
const FAMILY = 'fam-1'
const PARENT = 'parent-1'
const KID = 'kid-1'
const today = new Date().toISOString().slice(0, 10)

let fake: FakeSupabase
const config = async (headers: Record<string, string> = {}, deviceId = DEVICE) => {
  const res = await GET(new NextRequest(`http://localhost:3000/api/device/config?deviceId=${deviceId}`, { method: 'GET', headers }))
  return { status: res.status, config: (await res.json()).config }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  process.env.SUPABASE_SECRET_API_KEY = 'test-service-key'
  const fam = { kind: 'family', created_by: PARENT }
  fake = createFakeSupabase({
    devices: [
      { id: DEVICE, user_id: KID, status: 'paired', pet_name: 'Skippy', pet_type: 'rabbit', pairing_code: 'LINK-x', coins: 0 },
      { id: PARENT_DEVICE, user_id: PARENT, status: 'paired', pet_name: 'Max', pet_type: 'cat', pairing_code: 'LINK-y', coins: 0 },
    ],
    profiles: [
      { id: KID, name: 'Ava', balance: 1000, pet_coins: 10, updated_at: '2026-12-01T00:00:00Z', status: 'active' },
      { id: PARENT, name: 'Pat', balance: 1000, pet_coins: 10, updated_at: '2026-12-01T00:00:00Z', status: 'active' },
    ],
    device_unpairs: [],
    groups: [{ id: FAMILY, kind: 'family', created_by: PARENT, games_per_day: 5, game_minutes_per_day: 30 }],
    group_members: [
      { id: 'm1', group_id: FAMILY, user_id: PARENT, role: 'admin', status: 'approved', created_at: '2026-01-01', groups: fam },
      { id: 'm2', group_id: FAMILY, user_id: KID, role: 'member', status: 'approved', created_at: '2026-01-02', groups: fam },
    ],
    connected_accounts: [{ id: 'c1', primary_user_id: PARENT, connected_user_id: KID }],
    game_time_daily: [{ user_id: KID, day: today, seconds: 4000, bonus_minutes: 15, games_played: 4, bonus_games: 3 }],
  }).install()
})

describe('GET /api/device/config: games per day', () => {
  it("sends a kid's limit, today's bonus and count for the pet's day", async () => {
    const { status, config: c } = await config({ 'X-Game-Day': today })
    expect(status).toBe(200)
    expect(c.gameLimitGames).toBe(5)
    expect(c.gameBonusGames).toBe(3)
    expect(c.gamesToday).toBe(4)
  })

  it('without a usable X-Game-Day, the count and bonus are 0', async () => {
    const { config: c } = await config({ 'X-Game-Day': '2020-01-01' })
    expect(c.gameLimitGames).toBe(5)
    expect(c.gameBonusGames).toBe(0)
    expect(c.gamesToday).toBe(0)
  })

  it('no limit is gameLimitGames 0', async () => {
    fake.tables.groups[0].games_per_day = null
    const { config: c } = await config({ 'X-Game-Day': today })
    expect(c.gameLimitGames).toBe(0)
    expect(c.gamesToday).toBeUndefined()
  })

  it("a parent's own pet is never limited", async () => {
    const { config: c } = await config({ 'X-Game-Day': today }, PARENT_DEVICE)
    expect(c.gameLimitGames).toBe(0)
  })

  it('old firmware: gameLimitMin is always 0 (no time limit), with or without a games limit, and no old minutes fields', async () => {
    for (const games of [5, null]) {
      fake.tables.groups[0].games_per_day = games
      for (const id of [DEVICE, PARENT_DEVICE]) {
        const { config: c } = await config({ 'X-Game-Day': today }, id)
        expect(c.gameLimitMin).toBe(0)
        expect(c.gameBonusMin).toBeUndefined()
        expect(c.gameSecondsToday).toBeUndefined()
      }
    }
  })

  it('gameLimitMin is 0 even when the limit lookup fails', async () => {
    fake.failOp = (op) => (op.table === 'group_members' && op.op === 'select' ? { message: 'boom' } : null)
    const { status, config: c } = await config({ 'X-Game-Day': today })
    expect(status).toBe(200)
    expect(c.gameLimitMin).toBe(0)
  })
})
