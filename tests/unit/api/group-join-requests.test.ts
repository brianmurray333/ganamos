/**
 * GET/POST /api/group-join-requests (app/api/group-join-requests/route.ts)
 *
 * A group admin's in-app "<name> wants to join <group>" notices: only
 * requests in groups the caller is an approved admin of, from the last 24 h,
 * never for a child account, and each one only until this admin has seen it.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const routeClient = vi.hoisted(() => ({ current: null as any }))
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createRouteHandlerClient: vi.fn(() => routeClient.current),
}))
vi.mock('next/headers', () => ({ cookies: vi.fn(() => ({})) }))

import { GET, POST } from '@/app/api/group-join-requests/route'
import { notifyGroupJoined } from '@/lib/group-joined'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

let n = 0
const id = (k: number) => `00000000-0000-4000-8000-${String(k).padStart(12, '0')}`
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const H = 3600_000

let OWNER: string, COADMIN: string, MEMBER: string, BEN: string, OLDIE: string, KID: string, PARENT: string, OTHER: string
let GROUP: string, FAMILY: string, OTHER_GROUP: string, KID_GROUP: string
let REQ_BEN: string, REQ_OLD: string, REQ_FAMILY: string, REQ_OTHER: string, REQ_KIDGROUP: string
let db: FakeSupabase

function setup(signedInAs: () => string | null = () => OWNER, { ownerStatus = 'active' } = {}) {
  // Fresh ids per test keep the in-memory rate limiter out of the way
  const base = ++n * 100
  ;[OWNER, COADMIN, MEMBER, BEN, OLDIE, KID, PARENT, OTHER] = [1, 2, 3, 4, 5, 6, 7, 8].map((k) => id(base + k))
  ;[GROUP, FAMILY, OTHER_GROUP, KID_GROUP] = [11, 12, 13, 14].map((k) => id(base + k))
  ;[REQ_BEN, REQ_OLD, REQ_FAMILY, REQ_OTHER, REQ_KIDGROUP] = [21, 22, 23, 24, 25].map((k) => id(base + k))
  const m = (rowId: string, group: string, user: string, role: string, status: string, at: string, updated = at) => ({
    id: rowId, group_id: group, user_id: user, role, status, created_at: at, updated_at: updated,
  })
  db = createFakeSupabase({
    profiles: [
      { id: OWNER, name: 'Brian Murray', status: ownerStatus },
      { id: COADMIN, name: 'Annie Murray', status: 'active' },
      { id: MEMBER, name: 'Plain Member', status: 'active' },
      { id: BEN, name: 'Ben Hejna', status: 'active' },
      { id: OLDIE, name: 'Old Request', status: 'active' },
      { id: KID, name: 'Brynn Murray', status: 'active' },
      { id: PARENT, name: 'Pat Parent', status: 'active' },
      { id: OTHER, name: 'Other Person', status: 'active' },
    ],
    connected_accounts: [{ id: 'c1', primary_user_id: OWNER, connected_user_id: KID }],
    groups: [
      { id: GROUP, name: 'MurHejna', kind: 'group' },
      { id: FAMILY, name: 'Murray family', kind: 'family' },
      { id: OTHER_GROUP, name: 'Elsewhere', kind: 'group' },
      { id: KID_GROUP, name: 'Kid Club', kind: 'group' },
    ],
    group_members: [
      m(id(base + 31), GROUP, OWNER, 'admin', 'approved', ago(900 * H)),
      m(id(base + 32), GROUP, COADMIN, 'admin', 'approved', ago(900 * H)),
      m(id(base + 33), GROUP, MEMBER, 'member', 'approved', ago(900 * H)),
      m(REQ_BEN, GROUP, BEN, 'member', 'pending', ago(5 * 60_000)),
      m(REQ_OLD, GROUP, OLDIE, 'member', 'pending', ago(25 * H)),
      m(id(base + 34), FAMILY, OWNER, 'admin', 'approved', ago(900 * H)),
      m(REQ_FAMILY, FAMILY, PARENT, 'member', 'pending', ago(H)),
      m(id(base + 35), OTHER_GROUP, OTHER, 'admin', 'approved', ago(900 * H)),
      m(REQ_OTHER, OTHER_GROUP, BEN, 'member', 'pending', ago(60_000)),
      // A child account that's an admin of its own group
      m(id(base + 36), KID_GROUP, KID, 'admin', 'approved', ago(900 * H)),
      m(REQ_KIDGROUP, KID_GROUP, OTHER, 'member', 'pending', ago(60_000)),
    ],
    activities: [],
  }).install()
  const who = signedInAs()
  db.user = who ? { id: who } : null
  routeClient.current = db.sessionClient
}

const get = async (url = 'http://localhost:3000/api/group-join-requests') => {
  const res = await GET(new Request(url))
  return { status: res.status, body: await res.json() }
}
const post = async (body: unknown) => {
  const res = await POST(
    new Request('http://localhost:3000/api/group-join-requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
  return { status: res.status, body: await res.json() }
}
const ids = (body: any) => body.requests.map((r: any) => r.id).sort()

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /api/group-join-requests', () => {
  it('returns requests from the last 24 h in the admin’s own groups, families included', async () => {
    setup()
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(ids(body)).toEqual([REQ_BEN, REQ_FAMILY].sort())
    expect(body.requests[0]).toEqual({
      id: REQ_BEN,
      groupId: GROUP,
      groupName: 'MurHejna',
      family: false,
      requesterName: 'Ben Hejna',
      createdAt: expect.any(String),
    })
    expect(body.requests.find((r: any) => r.id === REQ_FAMILY).family).toBe(true)
  })

  it('leaves out requests older than 24 h, but a re-opened old row counts from when it re-opened', async () => {
    setup()
    expect(ids((await get()).body)).not.toContain(REQ_OLD)
    const row = db.tables.group_members.find((r) => r.id === REQ_OLD)!
    row.updated_at = ago(60_000)
    expect(ids((await get()).body)).toContain(REQ_OLD)
  })

  it('a member who isn’t an admin gets nothing', async () => {
    setup(() => MEMBER)
    expect((await get()).body.requests).toEqual([])
  })

  it('another group’s admin sees only their own group', async () => {
    setup(() => OTHER)
    expect(ids((await get()).body)).toEqual([REQ_OTHER])
  })

  it('a pending admin row doesn’t count', async () => {
    setup(() => COADMIN)
    db.tables.group_members.find((r) => r.group_id === GROUP && r.user_id === COADMIN)!.status = 'pending'
    expect((await get()).body.requests).toEqual([])
  })

  it('a child account never gets requests, even as a group’s admin', async () => {
    setup(() => KID)
    expect((await get()).body.requests).toEqual([])
  })

  it('a parent viewing as their kid still gets only their own (the session decides, not the query)', async () => {
    setup(() => OWNER)
    const { body } = await get(`http://localhost:3000/api/group-join-requests?as=${KID}&userId=${OTHER}&groupId=${OTHER_GROUP}`)
    expect(ids(body)).toEqual([REQ_BEN, REQ_FAMILY].sort())
  })

  it('returns nothing for an inactive admin', async () => {
    setup(() => OWNER, { ownerStatus: 'suspended' })
    expect((await get()).body.requests).toEqual([])
  })

  it('reads with the service role, never the session', async () => {
    setup()
    await get()
    expect(db.ops((o) => ['group_members', 'activities', 'groups'].includes(o.table)).every((o) => o.role === 'admin')).toBe(true)
  })

  it('401 when signed out', async () => {
    setup(() => null)
    expect((await get()).status).toBe(401)
  })

  it('500 (not an empty list) when a read fails', async () => {
    setup()
    db.failOp = (op) => (op.table === 'group_members' ? { message: 'boom' } : null)
    expect((await get()).status).toBe(500)
  })

  it('429 past the per-user rate limit', async () => {
    setup()
    const statuses: number[] = []
    for (let i = 0; i < 31; i++) statuses.push((await get()).status)
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true)
    expect(statuses[30]).toBe(429)
  })
})

describe('POST /api/group-join-requests', () => {
  it('marks a request seen once, on the admin’s existing activity, and it stops showing', async () => {
    setup()
    db.tables.activities.push({
      id: 'act-1', user_id: OWNER, type: 'group_join_request_received', related_id: GROUP, timestamp: ago(4 * 60_000),
      metadata: { group_name: 'MurHejna', requester_name: 'Ben Hejna', requester_id: BEN, status: 'pending' },
    })
    expect(await post({ ids: [REQ_BEN] })).toEqual({ status: 200, body: { success: true, marked: 1 } })
    const act = db.tables.activities.find((a) => a.id === 'act-1')!
    expect(act.metadata).toMatchObject({ requester_id: BEN, status: 'pending', toast_seen_at: expect.any(String) })
    expect(db.tables.activities).toHaveLength(1)

    expect((await post({ ids: [REQ_BEN] })).body.marked).toBe(0)
    expect(ids((await get()).body)).toEqual([REQ_FAMILY])
  })

  it('adds the activity, already seen, when there isn’t one yet', async () => {
    setup()
    await post({ ids: [REQ_BEN] })
    const rows = db.tables.activities.filter((a) => a.user_id === OWNER)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      type: 'group_join_request_received',
      related_id: GROUP,
      metadata: { requester_id: BEN, requester_name: 'Ben Hejna', toast_seen_at: expect.any(String) },
    })
    expect(ids((await get()).body)).toEqual([REQ_FAMILY])
  })

  it('seen is per admin: the co-admin still gets it', async () => {
    setup()
    await post({ ids: [REQ_BEN] })
    db.user = { id: COADMIN }
    expect(ids((await get()).body)).toEqual([REQ_BEN])
  })

  it('an old seen mark doesn’t hide the same person asking again later', async () => {
    setup()
    db.tables.activities.push({
      id: 'act-old', user_id: OWNER, type: 'group_join_request_received', related_id: GROUP, timestamp: ago(2 * H),
      metadata: { requester_id: BEN, toast_seen_at: ago(2 * H) },
    })
    expect(ids((await get()).body)).toContain(REQ_BEN)
  })

  it('ignores requests the caller can’t see: other groups, old ones, unknown ids', async () => {
    setup()
    const { status, body } = await post({ ids: [REQ_OTHER, REQ_OLD, REQ_KIDGROUP, id(999999)] })
    expect(status).toBe(200)
    expect(body.marked).toBe(0)
    expect(db.tables.activities).toHaveLength(0)
  })

  it('a non-admin can’t mark anything', async () => {
    setup(() => MEMBER)
    expect((await post({ ids: [REQ_BEN] })).body.marked).toBe(0)
    expect(db.tables.activities).toHaveLength(0)
  })

  it.each([
    [{}],
    [{ ids: [] }],
    [{ ids: 'x' }],
    [{ ids: ['not-a-uuid'] }],
    [{ ids: Array.from({ length: 21 }, (_, i) => id(900 + i)) }],
  ])('400 for a bad body %j', async (body) => {
    setup()
    expect((await post(body)).status).toBe(400)
    expect(db.tables.activities).toHaveLength(0)
  })

  it('401 when signed out', async () => {
    setup(() => null)
    expect((await post({ ids: [REQ_BEN] })).status).toBe(401)
  })
})

describe('someone joined', () => {
  const joinAct = (k: number, user: string, group: string, name: string, at = ago(60_000), extra = {}) => ({
    id: id(n * 100 + k), user_id: user, type: 'group_member_joined', related_id: group, related_table: 'groups', timestamp: at,
    metadata: { group_name: 'Cedar Street', family: false, member_name: name, member_id: BEN, ...extra },
  })

  it('lists the caller’s own unseen joins from the last 24 h, in groups they still run', async () => {
    setup()
    db.tables.activities.push(
      joinAct(41, OWNER, GROUP, 'Alex'),
      joinAct(42, COADMIN, GROUP, 'Alex'),
      joinAct(43, OWNER, OTHER_GROUP, 'Elsewhere'),
      joinAct(44, OWNER, GROUP, 'Old', ago(25 * H)),
      joinAct(45, OWNER, GROUP, 'Seen', ago(60_000), { toast_seen_at: ago(1000) }),
    )
    const { body } = await get()
    expect(body.joined).toEqual([{ id: id(n * 100 + 41), groupId: GROUP, groupName: 'Cedar Street', family: false, memberName: 'Alex' }])
  })

  it('marks only the caller’s own seen', async () => {
    setup()
    db.tables.activities.push(joinAct(41, OWNER, GROUP, 'Alex'), joinAct(42, COADMIN, GROUP, 'Alex'))
    const res = await post({ ids: [id(n * 100 + 41), id(n * 100 + 42)] })
    expect(res.body).toEqual({ success: true, marked: 1 })
    expect((await get()).body.joined).toEqual([])
    expect(db.rows('activities', (a) => a.user_id === COADMIN)[0].metadata.toast_seen_at).toBeUndefined()
  })
})

describe('notifyGroupJoined', () => {
  const run = (memberId: string, actorId: string) =>
    notifyGroupJoined(db.adminClient as any, { group: { id: GROUP, name: 'Cedar Street' }, memberId, actorId, now: ago(0) })
  const told = () => db.rows('activities', (a) => a.type === 'group_member_joined').map((a) => a.user_id).sort()

  it('tells the other admins, not whoever added them, members or child accounts', async () => {
    setup()
    db.tables.group_members.push({ id: id(n * 100 + 50), group_id: GROUP, user_id: KID, role: 'admin', status: 'approved' })
    await run(BEN, COADMIN)
    expect(told()).toEqual([OWNER])
  })

  it('tells every admin when someone accepts an invite', async () => {
    setup()
    await run(BEN, BEN)
    expect(told()).toEqual([OWNER, COADMIN].sort())
  })
})
