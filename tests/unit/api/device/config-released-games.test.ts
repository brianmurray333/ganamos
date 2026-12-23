/**
 * GET /api/device/config: releasedGames, the new games a pet may offer.
 *
 * Firmware with Pong and Sat Fighter shows each on its game menu only when
 * it is listed here. The original games (flappy, pickleball, satcatcher) are
 * always on and never listed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/rate-limiter', () => ({
  checkRateLimit: vi.fn(() => ({ allowed: true, totalRequests: 1, resetTime: Date.now() + 60000 })),
  RATE_LIMITS: { DEVICE_CONFIG: { requests: 30, window: 60 } },
}))

import { GET } from '@/app/api/device/config/route'
import { GAME_RELEASED } from '@/lib/game-types'
import { createFakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const DEVICE = '11111111-2222-4333-8444-555555555555'
const KID = 'kid-1'
const saved = { ...GAME_RELEASED }

const config = async () => {
  const res = await GET(new NextRequest(`http://localhost:3000/api/device/config?deviceId=${DEVICE}`, { method: 'GET' }))
  return { status: res.status, body: await res.json() }
}

beforeEach(() => {
  // Each test starts from both new games unreleased, whatever ships
  Object.assign(GAME_RELEASED, { pong: false, satfighter: false })
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  process.env.SUPABASE_SECRET_API_KEY = 'test-service-key'
  createFakeSupabase({
    devices: [{ id: DEVICE, user_id: KID, status: 'paired', pet_name: 'Skippy', pet_type: 'rabbit', pairing_code: 'LINK-x', coins: 0 }],
    profiles: [{ id: KID, name: 'Ava', balance: 1000, pet_coins: 10, updated_at: '2026-12-01T00:00:00Z', status: 'active' }],
    device_unpairs: [],
  }).install()
})

afterEach(() => Object.assign(GAME_RELEASED, saved))

describe('GET /api/device/config: releasedGames', () => {
  it('is an empty list while Pong and Sat Fighter are unreleased', async () => {
    const { status, body } = await config()
    expect(status).toBe(200)
    expect(body.config.releasedGames).toEqual([])
  })

  it('lists a game once its switch is flipped', async () => {
    GAME_RELEASED.pong = true
    expect((await config()).body.config.releasedGames).toEqual(['pong'])
  })

  it('lists both new games, never the original three', async () => {
    GAME_RELEASED.pong = true
    GAME_RELEASED.satfighter = true
    const games: string[] = (await config()).body.config.releasedGames
    expect(games).toEqual(['pong', 'satfighter'])
    for (const g of ['flappy', 'pickleball', 'satcatcher']) expect(games).not.toContain(g)
  })
})
