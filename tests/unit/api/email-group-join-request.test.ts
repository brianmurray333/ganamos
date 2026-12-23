/**
 * POST /api/email/group-join-request (app/api/email/group-join-request/route.ts)
 *
 * Needs a signed-in user, names only the caller or the caller's own child
 * account, and only sends for a recent pending request, once.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const routeClient = vi.hoisted(() => ({ current: null as any }))
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createRouteHandlerClient: vi.fn(() => routeClient.current),
}))
vi.mock('next/headers', () => ({ cookies: vi.fn(() => ({})) }))
vi.mock('@/lib/transaction-emails', () => ({
  sendGroupJoinRequestEmail: vi.fn(async () => ({ success: true })),
  sendGroupJoinRequestConfirmationEmail: vi.fn(async () => ({ success: true })),
}))

import { POST, PENDING_WINDOW_MS, RATE_LIMIT } from '@/app/api/email/group-join-request/route'
import { sendGroupJoinRequestEmail, sendGroupJoinRequestConfirmationEmail } from '@/lib/transaction-emails'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

let n = 0
const id = (k: number) => `00000000-0000-4000-8000-${String(k).padStart(12, '0')}`
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

let PARENT: string, KID: string, STRANGER: string, ADMIN: string, GROUP: string
let db: FakeSupabase

function setup(signedInAs: () => string | null = () => PARENT, pendingAt = ago(5_000)) {
  // Fresh ids per test keep the in-memory rate limiter out of the way
  const base = ++n * 100
  ;[PARENT, KID, STRANGER, ADMIN, GROUP] = [1, 2, 3, 4, 5].map((k) => id(base + k))
  db = createFakeSupabase({
    profiles: [
      { id: PARENT, name: 'Pat Lee', email: 'pat@example.com' },
      { id: KID, name: 'Kit Lee', email: 'kit@ganamos.app' },
      { id: STRANGER, name: 'Sam Stranger', email: 'sam@example.com' },
      { id: ADMIN, name: 'Ada Admin', email: 'ada@example.com' },
    ],
    connected_accounts: [{ id: 'c1', primary_user_id: PARENT, connected_user_id: KID }],
    groups: [{ id: GROUP, name: 'Block Club' }],
    group_members: [
      { id: 'm-admin', group_id: GROUP, user_id: ADMIN, role: 'admin', status: 'approved', created_at: ago(9e8), updated_at: ago(9e8) },
      { id: 'm-parent', group_id: GROUP, user_id: PARENT, role: 'member', status: 'pending', created_at: pendingAt, updated_at: pendingAt },
      { id: 'm-kid', group_id: GROUP, user_id: KID, role: 'member', status: 'pending', created_at: pendingAt, updated_at: pendingAt },
      { id: 'm-stranger', group_id: GROUP, user_id: STRANGER, role: 'member', status: 'pending', created_at: pendingAt, updated_at: pendingAt },
    ],
    activities: [],
  }).install()
  const who = signedInAs()
  db.user = who ? { id: who } : null
  routeClient.current = db.sessionClient
}

const post = async (body: unknown) => {
  const res = await POST(
    new Request('http://localhost:3000/api/email/group-join-request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
  return { status: res.status, body: await res.json() }
}

const adminEmails = () => vi.mocked(sendGroupJoinRequestEmail).mock.calls.map((c) => c[0].toEmail)

beforeEach(() => {
  vi.mocked(sendGroupJoinRequestEmail).mockClear()
  vi.mocked(sendGroupJoinRequestConfirmationEmail).mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/email/group-join-request', () => {
  it('emails the admins and confirms to the requester for a fresh pending request', async () => {
    setup()
    const { status, body } = await post({ groupId: GROUP, requesterId: PARENT })
    expect(status).toBe(200)
    expect(body.success).toBe(true)
    expect(adminEmails()).toEqual(['ada@example.com'])
    expect(vi.mocked(sendGroupJoinRequestEmail).mock.calls[0][0]).toMatchObject({ requesterName: 'Pat Lee', groupName: 'Block Club' })
    expect(sendGroupJoinRequestConfirmationEmail).toHaveBeenCalledTimes(1)
    expect(db.rows('activities', (a) => a.user_id === PARENT && a.type === 'group_join_requested')).toHaveLength(1)
    expect(db.rows('activities', (a) => a.user_id === ADMIN && a.type === 'group_join_request_received')).toHaveLength(1)
  })

  it('defaults the requester to the signed-in user', async () => {
    setup()
    const { status } = await post({ groupId: GROUP })
    expect(status).toBe(200)
    expect(adminEmails()).toEqual(['ada@example.com'])
  })

  it('401 when signed out, and nothing is read or sent', async () => {
    setup(() => null)
    const { status } = await post({ groupId: GROUP, requesterId: PARENT })
    expect(status).toBe(401)
    expect(sendGroupJoinRequestEmail).not.toHaveBeenCalled()
    expect(db.log).toHaveLength(0)
  })

  it('403 when naming someone else, even with a pending request', async () => {
    setup()
    const { status } = await post({ groupId: GROUP, requesterId: STRANGER })
    expect(status).toBe(403)
    expect(sendGroupJoinRequestEmail).not.toHaveBeenCalled()
    expect(db.rows('activities')).toHaveLength(0)
  })

  it('a kid cannot name their parent', async () => {
    setup(() => KID)
    expect((await post({ groupId: GROUP, requesterId: PARENT })).status).toBe(403)
  })

  it('a parent can send for their own child account', async () => {
    setup()
    const { status } = await post({ groupId: GROUP, requesterId: KID })
    expect(status).toBe(200)
    expect(vi.mocked(sendGroupJoinRequestEmail).mock.calls[0][0]).toMatchObject({ requesterName: 'Kit Lee' })
    // Child accounts' placeholder emails get no confirmation
    expect(sendGroupJoinRequestConfirmationEmail).not.toHaveBeenCalled()
  })

  it('404 when there is no pending request', async () => {
    setup()
    db.tables.group_members = db.tables.group_members.filter((m) => m.user_id !== PARENT)
    expect((await post({ groupId: GROUP, requesterId: PARENT })).status).toBe(404)
    // Same answer for a group that doesn't exist
    expect((await post({ groupId: id(999999), requesterId: PARENT })).status).toBe(404)
    expect(sendGroupJoinRequestEmail).not.toHaveBeenCalled()
  })

  it('404 when the membership is approved, not pending', async () => {
    setup(() => ADMIN)
    expect((await post({ groupId: GROUP })).status).toBe(404)
    expect(sendGroupJoinRequestEmail).not.toHaveBeenCalled()
  })

  it('409 when the pending request is stale', async () => {
    setup(() => PARENT, ago(PENDING_WINDOW_MS + 60_000))
    expect((await post({ groupId: GROUP, requesterId: PARENT })).status).toBe(409)
    expect(sendGroupJoinRequestEmail).not.toHaveBeenCalled()
  })

  it('a request re-opened recently (old created_at, new updated_at) counts as fresh', async () => {
    setup()
    const row = db.tables.group_members.find((m) => m.user_id === PARENT)!
    row.created_at = ago(30 * 24 * 3600_000)
    expect((await post({ groupId: GROUP })).status).toBe(200)
  })

  it('sends only once for the same pending request', async () => {
    setup()
    expect((await post({ groupId: GROUP })).status).toBe(200)
    const again = await post({ groupId: GROUP })
    expect(again.status).toBe(200)
    expect(again.body.alreadyNotified).toBe(true)
    expect(sendGroupJoinRequestEmail).toHaveBeenCalledTimes(1)
    expect(db.rows('activities', (a) => a.type === 'group_join_requested')).toHaveLength(1)
  })

  it('a notice from before the request went pending again does not block a new one', async () => {
    setup()
    db.tables.activities.push({ id: 'old', user_id: PARENT, type: 'group_join_requested', related_id: GROUP, timestamp: ago(3600_000) })
    expect((await post({ groupId: GROUP })).status).toBe(200)
    expect(sendGroupJoinRequestEmail).toHaveBeenCalledTimes(1)
  })

  it('doesn’t add a second admin activity when the in-app notice already added one', async () => {
    setup()
    db.tables.activities.push({
      id: 'seen', user_id: ADMIN, type: 'group_join_request_received', related_id: GROUP, timestamp: ago(1_000),
      metadata: { requester_id: PARENT, toast_seen_at: ago(1_000) },
    })
    expect((await post({ groupId: GROUP })).status).toBe(200)
    expect(sendGroupJoinRequestEmail).toHaveBeenCalledTimes(1)
    expect(db.rows('activities', (a) => a.user_id === ADMIN && a.type === 'group_join_request_received')).toHaveLength(1)
  })

  it('429 past the per-user rate limit', async () => {
    setup()
    const statuses: number[] = []
    for (let i = 0; i < RATE_LIMIT.maxRequests + 1; i++) {
      statuses.push((await post({ groupId: GROUP, requesterId: STRANGER })).status)
    }
    expect(statuses.slice(0, RATE_LIMIT.maxRequests).every((s) => s === 403)).toBe(true)
    expect(statuses[RATE_LIMIT.maxRequests]).toBe(429)
  })

  it('400 for a missing or malformed group id', async () => {
    setup()
    expect((await post({ requesterId: PARENT })).status).toBe(400)
    expect((await post({ groupId: 'nope' })).status).toBe(400)
  })
})
