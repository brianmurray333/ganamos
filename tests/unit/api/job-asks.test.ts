/**
 * GET/POST /api/job-asks (app/api/job-asks/route.ts)
 *
 * A parent's in-app "<kid> wants more jobs" notices: only their own active
 * kids' asks from the last 24 h, never another family's, and each ask only
 * until this parent has marked it seen.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const routeClient = vi.hoisted(() => ({ current: null as any }))
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createRouteHandlerClient: vi.fn(() => routeClient.current),
}))
vi.mock('next/headers', () => ({ cookies: vi.fn(() => ({})) }))

import { GET, POST } from '@/app/api/job-asks/route'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

let n = 0
const id = (k: number) => `00000000-0000-4000-8000-${String(k).padStart(12, '0')}`

let MOM: string, DAD: string, STRANGER: string, KID: string, KID2: string, GONE: string, OTHER_KID: string
let ASK: string, ASK_OLD: string, ASK_KID2: string, ASK_GONE: string, ASK_OTHER: string
let db: FakeSupabase

const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const H = 3600_000

function setup(signedInAs: () => string | null = () => MOM, { momStatus = 'active' } = {}) {
  // Fresh ids per test keep the in-memory rate limiter out of the way
  const base = ++n * 100
  ;[MOM, DAD, STRANGER, KID, KID2, GONE, OTHER_KID] = [1, 2, 3, 4, 5, 6, 7].map((k) => id(base + k))
  ;[ASK, ASK_OLD, ASK_KID2, ASK_GONE, ASK_OTHER] = [11, 12, 13, 14, 15].map((k) => id(base + k))
  db = createFakeSupabase({
    profiles: [
      { id: MOM, name: 'Annie Murray', status: momStatus },
      { id: DAD, name: 'Brian Murray', status: 'active' },
      { id: STRANGER, name: 'Stranger', status: 'active' },
      { id: KID, name: 'Brynn Murray', status: 'active' },
      { id: KID2, name: 'Marlowe Murray', status: null },
      { id: GONE, name: 'Removed Kid', status: 'deleted' },
      { id: OTHER_KID, name: 'Other Kid', status: 'active' },
    ],
    connected_accounts: [
      { id: 'c1', primary_user_id: MOM, connected_user_id: KID },
      { id: 'c2', primary_user_id: MOM, connected_user_id: KID2 },
      { id: 'c3', primary_user_id: MOM, connected_user_id: GONE },
      { id: 'c4', primary_user_id: DAD, connected_user_id: KID, via_family: 'fam-1' },
      { id: 'c5', primary_user_id: STRANGER, connected_user_id: OTHER_KID },
    ],
    job_asks: [
      { id: ASK, child_id: KID, created_at: ago(5 * 60_000) },
      { id: ASK_OLD, child_id: KID, created_at: ago(25 * H) },
      { id: ASK_KID2, child_id: KID2, created_at: ago(2 * H) },
      { id: ASK_GONE, child_id: GONE, created_at: ago(60_000) },
      { id: ASK_OTHER, child_id: OTHER_KID, created_at: ago(60_000) },
    ],
    job_ask_seen: [],
  }).install()
  db.user = signedInAs() ? { id: signedInAs() as string } : null
  routeClient.current = db.sessionClient
}

const get = async () => {
  const res = await GET(new Request('http://localhost:3000/api/job-asks'))
  return { status: res.status, body: await res.json() }
}
const post = async (body: unknown) => {
  const res = await POST(
    new Request('http://localhost:3000/api/job-asks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
  return { status: res.status, body: await res.json() }
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /api/job-asks', () => {
  it('returns only the parent’s own active kids’ asks from the last 24 h, newest first', async () => {
    setup()
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(body.asks.map((a: any) => a.id).sort()).toEqual([ASK, ASK_KID2].sort())
    expect(body.asks.find((a: any) => a.id === ASK)).toMatchObject({ childId: KID, childName: 'Brynn Murray' })
    // No other family's ask, no removed kid, nothing older than 24 h
    const ids = body.asks.map((a: any) => a.id)
    expect(ids).not.toContain(ASK_OTHER)
    expect(ids).not.toContain(ASK_GONE)
    expect(ids).not.toContain(ASK_OLD)
  })

  it('shows a family co-parent the shared kid’s asks', async () => {
    setup(() => DAD)
    const { body } = await get()
    expect(body.asks.map((a: any) => a.id)).toEqual([ASK])
  })

  it('a stranger sees only their own kid', async () => {
    setup(() => STRANGER)
    const { body } = await get()
    expect(body.asks.map((a: any) => a.id)).toEqual([ASK_OTHER])
  })

  it('ignores any kid id in the query string', async () => {
    setup(() => STRANGER)
    const res = await GET(new Request(`http://localhost:3000/api/job-asks?childId=${KID}&kid=${KID}`))
    const body = await res.json()
    expect(body.asks.map((a: any) => a.id)).toEqual([ASK_OTHER])
  })

  it('reads the server-only tables with the service role, never the session', async () => {
    setup()
    await get()
    expect(db.ops((o) => o.table === 'job_asks' || o.table === 'job_ask_seen').every((o) => o.role === 'admin')).toBe(true)
  })

  it('leaves out asks this parent has seen, but not ones another parent saw', async () => {
    setup()
    db.tables.job_ask_seen.push({ ask_id: ASK, parent_id: MOM }, { ask_id: ASK_KID2, parent_id: DAD })
    const { body } = await get()
    expect(body.asks.map((a: any) => a.id)).toEqual([ASK_KID2])
  })

  it('returns nothing for an inactive parent', async () => {
    setup(() => MOM, { momStatus: 'suspended' })
    const { body } = await get()
    expect(body.asks).toEqual([])
  })

  it('401 when signed out', async () => {
    setup(() => null)
    expect((await get()).status).toBe(401)
  })

  it('500 (not an empty list) when a read fails', async () => {
    setup()
    db.failOp = (op) => (op.table === 'job_asks' ? { message: 'boom' } : null)
    expect((await get()).status).toBe(500)
  })
})

describe('POST /api/job-asks', () => {
  it('marks the parent’s own asks seen, once', async () => {
    setup()
    const first = await post({ askIds: [ASK, ASK_KID2] })
    expect(first).toEqual({ status: 200, body: { success: true, marked: 2 } })
    expect(db.tables.job_ask_seen).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ask_id: ASK, parent_id: MOM }),
        expect.objectContaining({ ask_id: ASK_KID2, parent_id: MOM }),
      ]),
    )
    const again = await post({ askIds: [ASK] })
    expect(again.body.marked).toBe(0)
    expect(db.tables.job_ask_seen).toHaveLength(2)
    expect((await get()).body.asks).toEqual([])
  })

  it('ignores other families’ asks, removed kids and old asks', async () => {
    setup()
    const { status, body } = await post({ askIds: [ASK_OTHER, ASK_GONE, ASK_OLD] })
    expect(status).toBe(200)
    expect(body.marked).toBe(0)
    expect(db.tables.job_ask_seen).toHaveLength(0)
  })

  it('marking is per parent: the co-parent still sees it', async () => {
    setup()
    await post({ askIds: [ASK] })
    db.user = { id: DAD }
    expect((await get()).body.asks.map((a: any) => a.id)).toEqual([ASK])
  })

  it.each([
    [{}],
    [{ askIds: [] }],
    [{ askIds: 'x' }],
    [{ askIds: ['not-a-uuid'] }],
    [{ askIds: Array.from({ length: 21 }, (_, i) => id(900 + i)) }],
  ])('400 for a bad body %j', async (body) => {
    setup()
    expect((await post(body)).status).toBe(400)
    expect(db.tables.job_ask_seen).toHaveLength(0)
  })

  it('401 when signed out', async () => {
    setup(() => null)
    expect((await post({ askIds: [ASK] })).status).toBe(401)
  })

  it('treats a duplicate from another tab as already marked', async () => {
    setup()
    db.failOp = (op) => (op.table === 'job_ask_seen' && op.op === 'insert' ? { code: '23505', message: 'duplicate' } : null)
    expect((await post({ askIds: [ASK] })).status).toBe(200)
  })
})

describe('rate limit', () => {
  it('429 after 30 requests a minute from one parent', async () => {
    setup()
    for (let i = 0; i < 30; i++) expect((await get()).status).toBe(200)
    expect((await get()).status).toBe(429)
  })
})
