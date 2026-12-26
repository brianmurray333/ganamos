/**
 * "Beat your score" notices (lib/rank-drops.ts): the device config's
 * `rankDrop` field (firmware contract) and the X-RankDrop-Seen ack. The
 * database side (who gets a notice) is in tests/integration/rank-drops.test.ts.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/rate-limiter', () => ({
  checkRateLimit: vi.fn(() => ({ allowed: true, totalRequests: 1, resetTime: Date.now() + 60000 })),
  RATE_LIMITS: { DEVICE_CONFIG: { requests: 30, window: 60 } },
}))

import { GET as CONFIG } from '@/app/api/device/config/route'
import { parseRankDropSeen, toRankDropNotice } from '@/lib/rank-drops'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const DEVICE = '11111111-2222-4333-8444-555555555555'
const OTHER = '99999999-2222-4333-8444-555555555555'
const KID = 'kid-1'
let db: FakeSupabase

const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const HOUR = 3600_000

const row = (over: Record<string, unknown> = {}) => ({
  pet_key: DEVICE,
  game: 'flappy',
  rival_name: 'Player A',
  rival_score: 27,
  new_rank: 4,
  passed_count: 1,
  first_at: ago(2 * HOUR),
  updated_at: ago(HOUR),
  seen_at: null,
  ...over,
})

function setup(drops: any[] = []) {
  db = createFakeSupabase({
    devices: [{ id: DEVICE, user_id: KID, status: 'paired', pet_name: 'Biscuit', pet_type: 'cat', pairing_code: 'LINK-x', coins: 0 }],
    profiles: [{ id: KID, name: 'Kid', balance: 1000, pet_coins: 10, updated_at: '2026-12-01T00:00:00Z', status: 'active' }],
    device_unpairs: [],
    game_rank_drops: drops,
  }).install()
}

const config = async (headers: Record<string, string> = {}) => {
  const res = await CONFIG(new NextRequest(`http://localhost:3000/api/device/config?deviceId=${DEVICE}`, { headers }))
  return { status: res.status, body: await res.json() }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  process.env.SUPABASE_SECRET_API_KEY = 'test-service-key'
})

describe('GET /api/device/config: rankDrop', () => {
  it('is left out without a notice', async () => {
    setup()
    const { status, body } = await config()
    expect(status).toBe(200)
    expect(body.config).not.toHaveProperty('rankDrop')
  })

  it('sends the unseen notice in the firmware shape, name untruncated', async () => {
    const name = 'A very long pet name that the firmware will fit'
    const r = row({ rival_name: name, passed_count: 2 })
    setup([r])
    const { body } = await config()
    expect(body.config.rankDrop).toEqual({
      game: 'flappy',
      name,
      score: 27,
      rank: 4,
      n: 2,
      at: new Date(r.updated_at).toISOString(),
    })
    expect(Object.keys(body.config.rankDrop).sort()).toEqual(['at', 'game', 'n', 'name', 'rank', 'score'])
  })

  it('only reads this pet\'s rows', async () => {
    setup([row({ pet_key: OTHER })])
    expect((await config()).body.config).not.toHaveProperty('rankDrop')
    const reads = db.ops((o) => o.table === 'game_rank_drops')
    expect(reads.length).toBeGreaterThan(0)
    for (const op of reads) expect(op.filters).toContainEqual(['eq', 'pet_key', DEVICE])
  })

  it('stops sending a notice older than 3 days, and a seen one', async () => {
    setup([row({ updated_at: ago(3 * 24 * HOUR + 60_000) })])
    expect((await config()).body.config).not.toHaveProperty('rankDrop')
    setup([row({ seen_at: ago(HOUR) })])
    expect((await config()).body.config).not.toHaveProperty('rankDrop')
  })

  it('X-RankDrop-Seen marks that notice and older ones seen, already in that reply', async () => {
    const at = ago(HOUR)
    setup([row({ updated_at: at }), row({ game: 'pong', updated_at: ago(2 * HOUR) }), row({ pet_key: OTHER, updated_at: ago(2 * HOUR) })])
    const acked = await config({ 'X-RankDrop-Seen': at })
    expect(acked.body.config).not.toHaveProperty('rankDrop')
    const mine = db.rows('game_rank_drops', (r) => r.pet_key === DEVICE)
    expect(mine.every((r) => r.seen_at)).toBe(true)
    // Another pet's notice is untouched by this pet's ack
    expect(db.rows('game_rank_drops', (r) => r.pet_key === OTHER)[0].seen_at).toBeNull()
  })

  it('an ack of an older notice leaves a newer one', async () => {
    const older = ago(5 * HOUR)
    setup([row({ updated_at: ago(HOUR) }), row({ game: 'pong', updated_at: older })])
    const { body } = await config({ 'X-RankDrop-Seen': older })
    expect(body.config.rankDrop).toMatchObject({ game: 'flappy' })
    expect(db.rows('game_rank_drops', (r) => r.game === 'pong')[0].seen_at).toBeTruthy()
    expect(db.rows('game_rank_drops', (r) => r.game === 'flappy')[0].seen_at).toBeNull()
  })

  it('ignores a malformed ack', async () => {
    setup([row()])
    for (const bad of ['yesterday', '2026-12-26', '1735', '2026-13-40T00:00:00Z']) {
      expect((await config({ 'X-RankDrop-Seen': bad })).body.config.rankDrop).toBeTruthy()
    }
    expect(db.rows('game_rank_drops')[0].seen_at).toBeNull()
  })
})

describe('parseRankDropSeen', () => {
  it('takes an ISO instant and normalizes it to the `at` form', () => {
    expect(parseRankDropSeen('2026-12-26T19:16:44.966Z')).toBe('2026-12-26T19:16:44.966Z')
    expect(parseRankDropSeen(' 2026-12-26T19:16:44Z ')).toBe('2026-12-26T19:16:44.000Z')
    expect(parseRankDropSeen('2026-12-26T20:16:44.966+01:00')).toBe('2026-12-26T19:16:44.966Z')
  })

  it('refuses anything else', () => {
    for (const bad of [null, undefined, '', 'now', '2026-12-26', '2026-12-26 19:16:44Z', '2026-12-26T19:16:44', '2026-02-30T25:00:00Z', '12', 'x'.repeat(50)]) {
      expect(parseRankDropSeen(bad as any)).toBeNull()
    }
  })
})

describe('toRankDropNotice', () => {
  it('drops rows it cannot send (unknown game, missing numbers)', () => {
    expect(toRankDropNotice(null)).toBeNull()
    expect(toRankDropNotice(row({ game: 'chess' }) as any)).toBeNull()
    expect(toRankDropNotice(row({ new_rank: null }) as any)).toBeNull()
    expect(toRankDropNotice(row({ updated_at: 'nope' }) as any)).toBeNull()
  })

  it('keeps n at least 1', () => {
    expect(toRankDropNotice(row({ passed_count: 0 }) as any)!.n).toBe(1)
  })
})
