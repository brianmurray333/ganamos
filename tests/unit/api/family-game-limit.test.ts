/**
 * POST /api/family/game-time: a parent sets the family's games per day and
 * gives a kid "+3 today". Only an approved parent (admin) of that family.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const session = vi.hoisted(() => ({ userId: null as string | null }))
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createRouteHandlerClient: vi.fn(() => ({
    auth: { getUser: async () => ({ data: { user: session.userId ? { id: session.userId } : null }, error: null }) },
  })),
}))
vi.mock('next/headers', () => ({ cookies: vi.fn(() => ({})) }))

import { POST } from '@/app/api/family/game-time/route'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const FAMILY = 'fam-1'
const OTHER_FAMILY = 'fam-2'
const PARENT = 'parent-1'
const COPARENT = 'parent-2'
const KID = 'kid-1'
const OUTSIDER = 'stranger'
const OTHER_PARENT = 'parent-3'
const OTHER_KID = 'kid-3'
const today = new Date().toISOString().slice(0, 10)

let fake: FakeSupabase
const call = (body: unknown) =>
  POST(new Request('http://localhost/api/family/game-time', { method: 'POST', body: JSON.stringify(body) }))
const limit = () => fake.row('groups', FAMILY)!.games_per_day
const bonusCalls = () => fake.ops((o) => o.op === 'rpc' && o.table === 'ganamos_add_bonus_games')

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  session.userId = null
  fake = createFakeSupabase({
    groups: [
      { id: FAMILY, kind: 'family', games_per_day: null },
      { id: OTHER_FAMILY, kind: 'family', games_per_day: null },
      { id: 'club', kind: 'group', games_per_day: null },
    ],
    group_members: [
      { id: 'm1', group_id: FAMILY, user_id: PARENT, role: 'admin', status: 'approved' },
      { id: 'm2', group_id: FAMILY, user_id: COPARENT, role: 'admin', status: 'approved' },
      { id: 'm3', group_id: FAMILY, user_id: KID, role: 'member', status: 'approved' },
      { id: 'm4', group_id: OTHER_FAMILY, user_id: OTHER_PARENT, role: 'admin', status: 'approved' },
      { id: 'm5', group_id: OTHER_FAMILY, user_id: OTHER_KID, role: 'member', status: 'approved' },
      { id: 'm6', group_id: FAMILY, user_id: 'asked', role: 'admin', status: 'pending' },
      { id: 'm7', group_id: 'club', user_id: PARENT, role: 'admin', status: 'approved' },
    ],
  }).install()
  fake.rpcHandlers.ganamos_add_bonus_games = (args) => ({ data: Math.min(args.p_games, 60), error: null })
})

describe('games per day: the limit', () => {
  it('a parent or co-parent sets 3, 5, 10, 20 or no limit', async () => {
    session.userId = PARENT
    for (const games of [3, 5, 10, 20]) {
      const res = await call({ familyId: FAMILY, action: 'limit', games })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ success: true, gamesPerDay: games })
      expect(limit()).toBe(games)
    }
    session.userId = COPARENT
    expect((await call({ familyId: FAMILY, action: 'limit', games: null })).status).toBe(200)
    expect(limit()).toBeNull()
  })

  it('refuses any other value, and the old minutes', async () => {
    session.userId = PARENT
    for (const games of [0, 4, 15, 30, 21, 200, '5', 5.5, undefined]) {
      expect((await call({ familyId: FAMILY, action: 'limit', games })).status).toBe(400)
    }
    expect((await call({ familyId: FAMILY, action: 'limit', minutes: 30 })).status).toBe(400)
    expect(limit()).toBeNull()
    expect(fake.ops((o) => o.op === 'update')).toHaveLength(0)
  })

  it('signed out: 401', async () => {
    expect((await call({ familyId: FAMILY, action: 'limit', games: 5 })).status).toBe(401)
  })

  it('a kid, an outsider, a pending parent and another family\'s parent cannot set it', async () => {
    for (const who of [KID, OUTSIDER, 'asked', OTHER_PARENT]) {
      session.userId = who
      expect((await call({ familyId: FAMILY, action: 'limit', games: 20 })).status).toBe(403)
    }
    expect(limit()).toBeNull()
  })

  it('only for a family', async () => {
    session.userId = PARENT
    expect((await call({ familyId: 'club', action: 'limit', games: 5 })).status).toBe(404)
  })
})

describe('games per day: +3 today', () => {
  it('a parent adds 3 games for their kid today', async () => {
    session.userId = PARENT
    const res = await call({ familyId: FAMILY, action: 'bonus', kidId: KID, day: today })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, bonusGames: 3 })
    expect(bonusCalls()).toHaveLength(1)
    expect(bonusCalls()[0].payload).toEqual({ p_user_id: KID, p_day: today, p_games: 3 })
    expect(bonusCalls()[0].role).toBe('admin')
  })

  it('a kid, an outsider and another family\'s parent cannot', async () => {
    for (const who of [KID, OUTSIDER, OTHER_PARENT]) {
      session.userId = who
      expect((await call({ familyId: FAMILY, action: 'bonus', kidId: KID, day: today })).status).toBe(403)
    }
    expect(bonusCalls()).toHaveLength(0)
  })

  it("a parent can't give games to a kid outside their family", async () => {
    session.userId = PARENT
    expect((await call({ familyId: FAMILY, action: 'bonus', kidId: OTHER_KID, day: today })).status).toBe(404)
    expect(bonusCalls()).toHaveLength(0)
  })

  it('only for today (give or take a time zone)', async () => {
    session.userId = PARENT
    expect((await call({ familyId: FAMILY, action: 'bonus', kidId: KID, day: '2020-01-01' })).status).toBe(400)
    expect(bonusCalls()).toHaveLength(0)
  })
})
