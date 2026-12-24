/**
 * /api/groups/add-member and /api/groups/invites
 *
 * A group admin adds their own kids directly; anyone else only gets an
 * invite and joins when they accept it. Non-admins, kids and parents viewing
 * as a kid are refused; other families' kids never show up.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const routeClient = vi.hoisted(() => ({ current: null as any }))
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createRouteHandlerClient: vi.fn(() => routeClient.current),
}))
vi.mock('next/headers', () => ({ cookies: vi.fn(() => ({})) }))
const sendInvite = vi.hoisted(() => vi.fn(async () => ({ success: true })))
vi.mock('@/lib/transaction-emails', () => ({ sendGroupInviteEmail: sendInvite }))

import { GET, POST, DELETE } from '@/app/api/groups/add-member/route'
import { GET as GET_INVITES, POST as POST_INVITES } from '@/app/api/groups/invites/route'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

let n = 0
const id = (k: number) => `00000000-0000-4000-8000-${String(k).padStart(12, '0')}`

let ADMIN: string, MEMBER: string, SPOUSE: string, KID: string, STRANGER: string, OTHER_KID: string, OTHER_PARENT: string, GONE: string
let GROUP: string, FAMILY: string, OTHER_FAMILY: string
let db: FakeSupabase

function setup(signedInAs: () => string | null = () => ADMIN) {
  // Fresh ids per test keep the in-memory rate limiter out of the way
  const base = ++n * 100
  ;[ADMIN, MEMBER, SPOUSE, KID, STRANGER, OTHER_KID, OTHER_PARENT, GONE] = [1, 2, 3, 4, 5, 6, 7, 8].map((k) => id(base + k))
  ;[GROUP, FAMILY, OTHER_FAMILY] = [21, 22, 23].map((k) => id(base + k))
  db = createFakeSupabase({
    profiles: [
      { id: ADMIN, name: 'Brian Murray', username: 'brian', email: 'brian@example.com', status: 'active' },
      { id: MEMBER, name: 'Mo Member', username: 'momember', email: 'mo@example.com', status: 'active' },
      { id: SPOUSE, name: 'Annie Murray', username: 'annie', email: 'annie@example.com', status: 'active', avatar_url: 'a.png' },
      { id: KID, name: 'Brynn Murray', username: 'brynn', email: 'brynn@ganamos.app', status: null },
      { id: STRANGER, name: 'Sam Stranger', username: 'samstranger', email: 'sam@example.com', status: 'active' },
      { id: OTHER_KID, name: 'Other Kid', username: 'samkid', email: 'kid@ganamos.app', status: 'active' },
      { id: OTHER_PARENT, name: 'Pat Parent', username: 'patparent', email: 'pat@example.com', status: 'active' },
      { id: GONE, name: 'Gone', username: 'samgone', email: 'gone@example.com', status: 'deleted' },
    ],
    connected_accounts: [
      { id: 'c1', primary_user_id: ADMIN, connected_user_id: KID },
      { id: 'c2', primary_user_id: SPOUSE, connected_user_id: KID, via_family: FAMILY },
      { id: 'c3', primary_user_id: OTHER_PARENT, connected_user_id: OTHER_KID },
    ],
    groups: [
      { id: GROUP, name: 'MurHejna', kind: 'group' },
      { id: FAMILY, name: 'Murray family', kind: 'family' },
      { id: OTHER_FAMILY, name: 'Parent family', kind: 'family' },
    ],
    group_members: [
      { id: 'm1', group_id: GROUP, user_id: ADMIN, role: 'admin', status: 'approved' },
      { id: 'm2', group_id: GROUP, user_id: MEMBER, role: 'member', status: 'approved' },
      { id: 'f1', group_id: FAMILY, user_id: ADMIN, role: 'admin', status: 'approved' },
      { id: 'f2', group_id: FAMILY, user_id: SPOUSE, role: 'admin', status: 'approved' },
      { id: 'f3', group_id: FAMILY, user_id: KID, role: 'member', status: 'approved' },
      { id: 'o1', group_id: OTHER_FAMILY, user_id: OTHER_PARENT, role: 'admin', status: 'approved' },
      { id: 'o2', group_id: OTHER_FAMILY, user_id: OTHER_KID, role: 'member', status: 'approved' },
    ],
    group_invites: [],
    activities: [],
  }).install()
  db.user = signedInAs() ? { id: signedInAs() as string } : null
  routeClient.current = db.sessionClient
}

const call = async (fn: (r: Request) => Promise<Response>, url: string, init?: RequestInit) => {
  const res = await fn(new Request(`http://localhost:3000${url}`, init))
  return { status: res.status, body: await res.json() }
}
const add = (body: unknown) =>
  call(POST, '/api/groups/add-member', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const answer = (body: unknown) =>
  call(POST_INVITES, '/api/groups/invites', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const membership = (userId: string, groupId = GROUP) => db.rows('group_members', (r) => r.group_id === groupId && r.user_id === userId)

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  sendInvite.mockClear()
})

describe('POST /api/groups/add-member: who may add', () => {
  it('401 when signed out', async () => {
    setup(() => null)
    expect((await add({ groupId: GROUP, userId: KID })).status).toBe(401)
  })

  it('refuses a member who is not an admin', async () => {
    setup(() => MEMBER)
    const { status } = await add({ groupId: GROUP, userId: STRANGER })
    expect(status).toBe(403)
    expect(db.tables.group_invites).toHaveLength(0)
  })

  it('refuses someone outside the group, and a pending admin row', async () => {
    setup(() => STRANGER)
    expect((await add({ groupId: GROUP, userId: MEMBER })).status).toBe(403)
    setup(() => STRANGER)
    db.tables.group_members.push({ id: 'p', group_id: GROUP, user_id: STRANGER, role: 'admin', status: 'pending' })
    expect((await add({ groupId: GROUP, userId: MEMBER })).status).toBe(403)
  })

  it('refuses a parent viewing as their kid', async () => {
    setup()
    const { status } = await add({ groupId: GROUP, userId: KID, as: KID })
    expect(status).toBe(403)
    expect(membership(KID)).toHaveLength(0)
  })

  it('refuses a child account session, even one made an admin', async () => {
    setup(() => KID)
    db.tables.group_members.push({ id: 'k', group_id: GROUP, user_id: KID, role: 'admin', status: 'approved' })
    expect((await add({ groupId: GROUP, userId: STRANGER })).status).toBe(403)
    expect(db.tables.group_invites).toHaveLength(0)
  })

  it('in a family: only a parent of it may invite, and never a child account', async () => {
    setup(() => STRANGER)
    expect((await add({ groupId: FAMILY, userId: MEMBER })).status).toBe(403)
    setup(() => OTHER_PARENT)
    expect((await add({ groupId: FAMILY, userId: STRANGER })).status).toBe(403)
    expect((await add({ groupId: OTHER_FAMILY, userId: KID })).status).toBe(403)
    // Not even the caller's own kid
    expect((await add({ groupId: OTHER_FAMILY, userId: OTHER_KID })).status).toBe(403)
    expect(db.tables.group_invites).toHaveLength(0)
  })

  it('400 on bad input', async () => {
    setup()
    expect((await add({ groupId: 'nope', userId: KID })).status).toBe(400)
    expect((await add({ groupId: GROUP, userId: 'x' })).status).toBe(400)
    expect((await add({ groupId: GROUP })).status).toBe(400)
    expect((await add({ groupId: GROUP, userId: ADMIN })).status).toBe(400)
    const res = await POST(new Request('http://localhost:3000/api/groups/add-member', { method: 'POST', body: 'not json' }))
    expect(res.status).toBe(400)
  })

  it('404 for a deleted account', async () => {
    setup()
    expect((await add({ groupId: GROUP, userId: GONE })).status).toBe(404)
  })
})

describe('POST /api/groups/add-member: what happens', () => {
  it("adds the admin's own kid as an approved member", async () => {
    setup()
    const { status, body } = await add({ groupId: GROUP, userId: KID })
    expect(status).toBe(200)
    expect(body.state).toBe('added')
    expect(membership(KID)).toEqual([expect.objectContaining({ role: 'member', status: 'approved' })])
    expect(db.tables.group_invites).toHaveLength(0)
    expect(sendInvite).not.toHaveBeenCalled()
    // Written with the service role, never the session
    expect(db.ops((o) => o.table === 'group_members' && o.op !== 'select').every((o) => o.role === 'admin')).toBe(true)
  })

  it('approves an own kid who had asked to join or was removed', async () => {
    setup()
    db.tables.group_members.push({ id: 'kr', group_id: GROUP, user_id: KID, role: 'member', status: 'rejected' })
    expect((await add({ groupId: GROUP, userId: KID })).body.state).toBe('added')
    expect(membership(KID)).toEqual([expect.objectContaining({ id: 'kr', status: 'approved' })])
  })

  it('only invites a spouse: no membership until they accept', async () => {
    setup()
    const { status, body } = await add({ groupId: GROUP, userId: SPOUSE })
    expect(status).toBe(200)
    expect(body.state).toBe('invited')
    expect(membership(SPOUSE)).toHaveLength(0)
    expect(db.tables.group_invites).toEqual([expect.objectContaining({ group_id: GROUP, user_id: SPOUSE, invited_by: ADMIN })])
    expect(db.rows('activities', (a) => a.user_id === SPOUSE && a.type === 'group_invite_received')).toHaveLength(1)
    expect(sendInvite).toHaveBeenCalledWith(
      expect.objectContaining({ toEmail: 'annie@example.com', inviterName: 'Brian Murray', groupName: 'MurHejna' }),
    )
  })

  it('only invites a stranger', async () => {
    setup()
    expect((await add({ groupId: GROUP, userId: STRANGER })).body.state).toBe('invited')
    expect(membership(STRANGER)).toHaveLength(0)
  })

  it("refuses another family's kid", async () => {
    setup()
    const { status } = await add({ groupId: GROUP, userId: OTHER_KID })
    expect(status).toBe(403)
    expect(membership(OTHER_KID)).toHaveLength(0)
    expect(db.tables.group_invites).toHaveLength(0)
  })

  it('takes no user id from the client for the inviter', async () => {
    setup()
    await add({ groupId: GROUP, userId: STRANGER, invitedBy: MEMBER, callerId: MEMBER })
    expect(db.tables.group_invites[0].invited_by).toBe(ADMIN)
  })
})

describe('POST /api/groups/add-member: duplicates', () => {
  it('an existing member is "added", with nothing inserted', async () => {
    setup()
    const before = db.tables.group_members.length
    expect((await add({ groupId: GROUP, userId: MEMBER })).body.state).toBe('added')
    expect(db.tables.group_members).toHaveLength(before)
    expect(db.tables.group_invites).toHaveLength(0)
  })

  it('a second invite is "invited", with one invite and one email', async () => {
    setup()
    await add({ groupId: GROUP, userId: STRANGER })
    expect((await add({ groupId: GROUP, userId: STRANGER })).body.state).toBe('invited')
    expect(db.tables.group_invites).toHaveLength(1)
    expect(sendInvite).toHaveBeenCalledTimes(1)
  })

  it('someone who asked to join is "requested" (approve them instead)', async () => {
    setup()
    db.tables.group_members.push({ id: 'req', group_id: GROUP, user_id: STRANGER, role: 'member', status: 'pending' })
    expect((await add({ groupId: GROUP, userId: STRANGER })).body.state).toBe('requested')
    expect(db.tables.group_invites).toHaveLength(0)
    expect(membership(STRANGER)[0].status).toBe('pending')
  })
})

describe('rate limits', () => {
  it('429 after 20 adds a minute', async () => {
    setup()
    for (let i = 0; i < 20; i++) expect((await add({ groupId: GROUP, userId: MEMBER })).status).toBe(200)
    expect((await add({ groupId: GROUP, userId: MEMBER })).status).toBe(429)
  })

  it('429 after 30 searches a minute', async () => {
    setup()
    for (let i = 0; i < 30; i++) expect((await call(GET, `/api/groups/add-member?groupId=${GROUP}&q=sam`)).status).toBe(200)
    expect((await call(GET, `/api/groups/add-member?groupId=${GROUP}&q=sam`)).status).toBe(429)
  })
})

describe('GET /api/groups/add-member', () => {
  it('suggests the family: co-parent first, then own kids, with where they stand', async () => {
    setup()
    const { status, body } = await call(GET, `/api/groups/add-member?groupId=${GROUP}`)
    expect(status).toBe(200)
    expect(body.suggestions.map((p: any) => p.id)).toEqual([SPOUSE, KID])
    expect(body.suggestions[0]).toEqual({ id: SPOUSE, name: 'Annie Murray', username: 'annie', avatarUrl: 'a.png', kid: false, state: null })
    expect(body.suggestions[1]).toMatchObject({ kid: true, state: null })
    // Only name, username and avatar about a person
    expect(Object.keys(body.suggestions[0]).sort()).toEqual(['avatarUrl', 'id', 'kid', 'name', 'state', 'username'])
  })

  it('lists open invites', async () => {
    setup()
    await add({ groupId: GROUP, userId: STRANGER })
    const { body } = await call(GET, `/api/groups/add-member?groupId=${GROUP}`)
    expect(body.invited.map((p: any) => p.id)).toEqual([STRANGER])
  })

  it("search leaves out the caller, deleted accounts and other families' kids", async () => {
    setup()
    const { body } = await call(GET, `/api/groups/add-member?groupId=${GROUP}&q=sam`)
    expect(body.results.map((p: any) => p.id)).toEqual([STRANGER])
    expect(Object.keys(body.results[0]).sort()).toEqual(['avatarUrl', 'id', 'kid', 'name', 'state', 'username'])
  })

  it('search shows own kids and members with their state', async () => {
    setup()
    const kid = await call(GET, `/api/groups/add-member?groupId=${GROUP}&q=@brynn`)
    expect(kid.body.results).toEqual([expect.objectContaining({ id: KID, kid: true, state: null })])
    const member = await call(GET, `/api/groups/add-member?groupId=${GROUP}&q=momember`)
    expect(member.body.results).toEqual([expect.objectContaining({ id: MEMBER, state: 'added' })])
  })

  it('400 on a bad search, 403 for a non-admin or when viewing as a kid', async () => {
    setup()
    expect((await call(GET, `/api/groups/add-member?groupId=${GROUP}&q=a`)).status).toBe(400)
    expect((await call(GET, `/api/groups/add-member?groupId=${GROUP}&q=${encodeURIComponent('a%')}`)).status).toBe(400)
    expect((await call(GET, `/api/groups/add-member?groupId=${GROUP}&as=${KID}`)).status).toBe(403)
    setup(() => MEMBER)
    expect((await call(GET, `/api/groups/add-member?groupId=${GROUP}&q=sam`)).status).toBe(403)
  })
})

describe('DELETE /api/groups/add-member', () => {
  it('a member cannot cancel an invite; an admin can', async () => {
    setup()
    await add({ groupId: GROUP, userId: STRANGER })
    db.user = { id: MEMBER }
    expect((await call(DELETE, `/api/groups/add-member?groupId=${GROUP}&userId=${STRANGER}`, { method: 'DELETE' })).status).toBe(403)
    expect(db.tables.group_invites).toHaveLength(1)
    db.user = { id: ADMIN }
    expect((await call(DELETE, `/api/groups/add-member?groupId=${GROUP}&userId=${STRANGER}`, { method: 'DELETE' })).status).toBe(200)
    expect(db.tables.group_invites).toHaveLength(0)
  })
})

describe('inviting a parent to a family', () => {
  it('search finds adults only; the invited person shows as invited, and is no parent yet', async () => {
    setup(() => OTHER_PARENT)
    const search = await call(GET, `/api/groups/add-member?groupId=${OTHER_FAMILY}&q=sam`)
    expect(search.body.results.map((p: any) => p.id)).toEqual([STRANGER])
    expect((await add({ groupId: OTHER_FAMILY, userId: STRANGER })).body.state).toBe('invited')
    expect(membership(STRANGER, OTHER_FAMILY)).toEqual([])
    expect(sendInvite).toHaveBeenCalledWith(expect.objectContaining({ family: true }))
    const list = await call(GET, `/api/groups/add-member?groupId=${OTHER_FAMILY}`)
    expect(list.body.suggestions).toEqual([expect.objectContaining({ id: STRANGER, state: 'invited', kid: false })])
  })

  it('accepting makes them a parent; only they can accept', async () => {
    setup(() => OTHER_PARENT)
    await add({ groupId: OTHER_FAMILY, userId: STRANGER })
    db.user = { id: MEMBER }
    expect((await answer({ groupId: OTHER_FAMILY, action: 'accept' })).status).toBe(404)
    db.user = { id: STRANGER }
    const list = await call(GET_INVITES, '/api/groups/invites')
    expect(list.body.invites).toEqual([expect.objectContaining({ groupId: OTHER_FAMILY, family: true })])
    expect((await answer({ groupId: OTHER_FAMILY, action: 'accept' })).body.state).toBe('added')
    expect(membership(STRANGER, OTHER_FAMILY)).toEqual([expect.objectContaining({ role: 'admin', status: 'approved' })])
  })
})

describe('/api/groups/invites', () => {
  it('the invitee sees the invite and joins by accepting it', async () => {
    setup()
    await add({ groupId: GROUP, userId: SPOUSE })
    db.user = { id: SPOUSE }
    const list = await call(GET_INVITES, '/api/groups/invites')
    expect(list.body.invites).toEqual([expect.objectContaining({ groupId: GROUP, groupName: 'MurHejna', inviterName: 'Brian Murray' })])

    const { status, body } = await answer({ groupId: GROUP, action: 'accept' })
    expect(status).toBe(200)
    expect(body.state).toBe('added')
    expect(membership(SPOUSE)).toEqual([expect.objectContaining({ role: 'member', status: 'approved' })])
    expect(db.tables.group_invites).toHaveLength(0)
  })

  it('declining drops the invite without joining', async () => {
    setup()
    await add({ groupId: GROUP, userId: STRANGER })
    db.user = { id: STRANGER }
    expect((await answer({ groupId: GROUP, action: 'decline' })).body.state).toBe('declined')
    expect(membership(STRANGER)).toHaveLength(0)
    expect(db.tables.group_invites).toHaveLength(0)
  })

  it('nobody else can accept it, and the admin cannot accept it for them', async () => {
    setup()
    await add({ groupId: GROUP, userId: STRANGER })
    db.user = { id: MEMBER }
    expect((await answer({ groupId: GROUP, action: 'accept' })).status).toBe(404)
    db.user = { id: ADMIN }
    expect((await answer({ groupId: GROUP, action: 'accept', userId: STRANGER })).status).toBe(404)
    expect(membership(STRANGER)).toHaveLength(0)
    expect(db.tables.group_invites).toHaveLength(1)
  })

  it('an invite expires when its sender is no longer an admin', async () => {
    setup()
    await add({ groupId: GROUP, userId: STRANGER })
    db.row('group_members', 'm1')!.role = 'member'
    db.user = { id: STRANGER }
    expect((await answer({ groupId: GROUP, action: 'accept' })).status).toBe(410)
    expect(membership(STRANGER)).toHaveLength(0)
    expect(db.tables.group_invites).toHaveLength(0)
    // Listing leaves it out too (and deletes it)
    db.tables.group_invites.push({ id: 'again', group_id: GROUP, user_id: STRANGER, invited_by: ADMIN, created_at: '2026-12-01T00:00:00Z' })
    expect((await call(GET_INVITES, '/api/groups/invites')).body.invites).toEqual([])
    expect(db.tables.group_invites).toHaveLength(0)
  })

  it('a live invite still shows behind more than 20 obsolete ones, which are deleted', async () => {
    setup(() => STRANGER)
    for (let i = 0; i < 25; i++) {
      const gid = id(n * 100 + 50 + i)
      // Gone groups, and groups whose sender isn't an admin any more
      if (i % 2) {
        db.tables.groups.push({ id: gid, name: `Old ${i}`, kind: 'group' })
        db.tables.group_members.push({ id: `x${i}`, group_id: gid, user_id: MEMBER, role: 'member', status: 'approved' })
      }
      db.tables.group_invites.push({ id: `dead${i}`, group_id: gid, user_id: STRANGER, invited_by: MEMBER, created_at: `2026-06-${String(i + 1).padStart(2, '0')}T00:00:00Z` })
    }
    // The live invite is the oldest: last in newest-first order, behind 25 dead ones
    db.tables.group_invites.push({ id: 'live', group_id: GROUP, user_id: STRANGER, invited_by: ADMIN, created_at: '2026-01-01T00:00:00Z' })
    const { status, body } = await call(GET_INVITES, '/api/groups/invites')
    expect(status).toBe(200)
    expect(body.invites.map((i: any) => i.groupId)).toEqual([GROUP])
    expect(db.tables.group_invites.map((i) => i.id)).toEqual(['live'])
  })

  it('deletes nothing when a read fails', async () => {
    setup(() => STRANGER)
    db.tables.group_invites.push({ id: 'live', group_id: GROUP, user_id: STRANGER, invited_by: ADMIN, created_at: '2026-01-01T00:00:00Z' })
    db.failOp = (op) => (op.table === 'groups' && op.op === 'select' ? { message: 'boom' } : null)
    expect((await call(GET_INVITES, '/api/groups/invites')).status).toBe(500)
    expect(db.tables.group_invites).toHaveLength(1)
  })

  it('400 on bad input, 403 when viewing as a kid', async () => {
    setup(() => STRANGER)
    expect((await answer({ groupId: GROUP, action: 'join' })).status).toBe(400)
    expect((await answer({ groupId: 'x', action: 'accept' })).status).toBe(400)
    expect((await answer({ groupId: GROUP, action: 'accept', as: KID })).status).toBe(403)
  })
})
