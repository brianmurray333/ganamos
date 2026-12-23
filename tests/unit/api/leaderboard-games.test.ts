/**
 * GET /api/leaderboard answers for every game, including Pong and Sat Fighter
 * before they are released (pets on new firmware post scores; the website
 * just doesn't show those boards yet).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

const eqCalls: Array<[string, unknown]> = []
vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: () => {
    const q: any = {
      select: (_c: string, opts?: { head?: boolean }) => {
        q.head = !!opts?.head
        return q
      },
      eq: (c: string, v: unknown) => {
        eqCalls.push([c, v])
        return q
      },
      order: () => q,
      limit: () => q,
      range: () => q,
      then: (resolve: any) =>
        resolve(
          q.head
            ? { count: 1, error: null }
            : { data: [{ id: 1, score: 12, created_at: '2026-12-23T00:00:00Z', device_id: 'd1', pet_name: 'Zap', pet_type: 'cat', devices: null }], error: null }
        ),
    }
    return { from: () => q }
  },
}))

import { GET } from '@/app/api/leaderboard/route'

const get = async (q: string) => {
  const res = await GET(new NextRequest(`http://localhost:3000/api/leaderboard${q}`))
  return { status: res.status, body: await res.json() }
}

beforeEach(() => {
  eqCalls.length = 0
})

describe('GET /api/leaderboard: game types', () => {
  it.each(['pong', 'satfighter', 'flappy', 'pickleball', 'satcatcher'])('answers for %s, reading only that game', async (game) => {
    const { status, body } = await get(`?game=${game}&best=1`)
    expect(status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.leaderboard[0]).toMatchObject({ rank: 1, petName: 'Zap', petType: 'cat', score: 12 })
    expect(eqCalls.length).toBeGreaterThan(0)
    expect(eqCalls.every(([c, v]) => c === 'game' && v === game)).toBe(true)
  })

  it('still refuses an unknown game', async () => {
    expect((await get('?game=tetris')).status).toBe(400)
  })
})
