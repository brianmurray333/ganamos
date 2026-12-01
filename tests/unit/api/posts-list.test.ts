/**
 * GET /api/posts: the public open-jobs listing agents use to find work.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const calls: Array<[string, unknown[]]> = []
let result: { data: any[] | null; count: number | null; error: any } = { data: [], count: 0, error: null }

function builder() {
  const b: any = {}
  for (const m of ['select', 'eq', 'is', 'not', 'or', 'order', 'range', 'gte', 'ilike']) {
    b[m] = (...args: unknown[]) => {
      calls.push([m, args])
      return b
    }
  }
  b.then = (resolve: (v: unknown) => void) => resolve(result)
  return b
}

vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: vi.fn(() => ({ from: vi.fn(() => builder()) })),
}))

import { GET } from '@/app/api/posts/route'

const get = (qs = '') => GET(new NextRequest(`https://www.ganamos.earth/api/posts${qs}`))
const called = (m: string) => calls.filter(([name]) => name === m).map(([, a]) => a)

beforeEach(() => {
  calls.length = 0
  result = {
    data: [{ id: 'p1', title: 'Fix bench', description: 'Loose slat', reward: 500, location: null, city: 'Danville', latitude: 1, longitude: 2, image_url: '', created_at: '2026-01-01T00:00:00Z', expires_at: null, claimed: null, user_id: 'secret' }],
    count: 1,
    error: null,
  }
})

describe('GET /api/posts', () => {
  it('lists only open, public, unreviewed jobs', async () => {
    await get()
    expect(called('eq')).toContainEqual(['fixed', false])
    expect(called('is')).toEqual(expect.arrayContaining([['deleted_at', null], ['group_id', null]]))
    expect(called('not')).toContainEqual(['under_review', 'is', true])
    expect(called('or')[0][0]).toMatch(/^expires_at\.is\.null,expires_at\.gt\./)
  })

  it('returns the documented PostSummary shape and no private fields', async () => {
    const body = await (await get()).json()
    expect(body.posts).toEqual([
      expect.objectContaining({ id: 'p1', title: 'Fix bench', reward: 500, location: 'Danville', claimed: false, fixed: false }),
    ])
    expect(body.posts[0]).not.toHaveProperty('user_id')
    expect(body.total).toBe(1)
    const select = called('select')[0][0] as string
    expect(select).not.toMatch(/user_id|payment|invoice|preimage/)
  })

  it('applies limit, offset and filters, clamping the limit', async () => {
    await get('?limit=500&offset=40&unclaimed=true&min_reward=100&q=bench')
    expect(called('range')).toContainEqual([40, 89])
    expect(called('not')).toContainEqual(['claimed', 'is', true])
    expect(called('gte')).toContainEqual(['reward', 100])
    expect(called('ilike')).toContainEqual(['title', '%bench%'])
  })

  it('reports a database error as 500 without details', async () => {
    result = { data: null, count: null, error: { message: 'boom' } }
    const res = await get()
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Failed to load jobs' })
  })
})
