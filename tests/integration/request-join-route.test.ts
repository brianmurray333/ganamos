/**
 * Integration: POST /api/groups/request-join against the real database, with
 * auth mocked to a seeded user. Covers asking again after being declined or
 * removed, and re-adding a removed kid to their family as a parent.
 */
import { describe, it, expect, vi } from 'vitest'
import { seedUser, seedConnectedAccount, queryDB, queryOne } from './helpers/test-isolation'
import { getAuthenticatedClient } from './helpers/db-client'

const authState = vi.hoisted(() => ({ userId: null as string | null }))

vi.mock('@supabase/auth-helpers-nextjs', async () => {
  const { getAuthenticatedClient, getAnonClient } = await import('./helpers/db-client')
  return {
    createRouteHandlerClient: vi.fn(() => {
      const client = authState.userId ? getAuthenticatedClient(authState.userId) : getAnonClient()
      const mockClient = Object.create(client)
      const user = authState.userId ? { id: authState.userId } : null
      mockClient.auth = {
        getUser: async () => ({ data: { user }, error: null }),
        getSession: async () => ({ data: { session: user ? { user } : null }, error: null }),
      }
      return mockClient
    }),
  }
})

vi.mock('next/headers', () => ({ cookies: vi.fn(() => ({})) }))

import { POST as requestJoin } from '@/app/api/groups/request-join/route'
import { POST as familyMember } from '@/app/api/family/member/route'
import { POST as memberAction } from '@/app/api/groups/member-action/route'

const post = (handler: (r: Request) => Promise<Response>, body: unknown) =>
  handler(new Request('http://localhost/api', { method: 'POST', body: JSON.stringify(body) }))

async function familyWithKid() {
  const parent = await seedUser({ name: 'Pat Lee' })
  const kid = await seedUser()
  await seedConnectedAccount(parent.id, kid.id)
  const { data: familyId } = await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family')
  return { parent, kid, familyId: familyId as string }
}

const memberRow = (groupId: string, userId: string) =>
  queryOne<{ id: string; status: string; role: string }>(
    'SELECT id, status, role FROM group_members WHERE group_id = $1 AND user_id = $2',
    [groupId, userId]
  )

describe('POST /api/groups/request-join', () => {
  it('a removed kid asks to join again and a parent approves them as a parent', async () => {
    const { parent, kid, familyId } = await familyWithKid()

    authState.userId = parent.id
    expect((await post(familyMember, { familyId, userId: kid.id, action: 'remove' })).status).toBe(200)
    // A linked kid with their own login is disconnected and leaves the family
    expect(await queryDB('SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2', [familyId, kid.id])).toHaveLength(0)
    expect(await queryDB('SELECT 1 FROM connected_accounts WHERE primary_user_id = $1 AND connected_user_id = $2', [parent.id, kid.id])).toHaveLength(0)

    authState.userId = kid.id
    const res = await post(requestJoin, { groupId: familyId })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true, status: 'pending', requested: true })
    const pending = (await memberRow(familyId, kid.id))!
    expect(pending).toMatchObject({ status: 'pending', role: 'member' })

    // Loading the family doesn't approve them on its own
    await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family')
    expect((await memberRow(familyId, kid.id))!.status).toBe('pending')

    authState.userId = parent.id
    expect((await post(memberAction, { groupMemberId: pending.id, action: 'approve', groupId: familyId })).status).toBe(200)
    expect(await memberRow(familyId, kid.id)).toMatchObject({ status: 'approved', role: 'admin' })
  })

  it("a parent's request for their own child account into another family is approved as a member, never a parent", async () => {
    const { parent: otherParent, familyId: otherFamily } = await familyWithKid()
    const parent = await seedUser()
    const kid = await seedUser()
    await seedConnectedAccount(parent.id, kid.id)

    authState.userId = parent.id
    expect((await post(requestJoin, { groupId: otherFamily, userId: kid.id })).status).toBe(200)
    const pending = (await memberRow(otherFamily, kid.id))!
    expect(pending).toMatchObject({ status: 'pending', role: 'member' })

    authState.userId = otherParent.id
    expect((await post(memberAction, { groupMemberId: pending.id, action: 'approve', groupId: otherFamily })).status).toBe(200)
    expect(await memberRow(otherFamily, kid.id)).toMatchObject({ status: 'approved', role: 'member' })
    // Not linked to the family's kids as a parent
    expect(await queryDB('SELECT 1 FROM connected_accounts WHERE primary_user_id = $1', [kid.id])).toHaveLength(0)
  })

  it('a new request is pending, and asking again changes nothing', async () => {
    const owner = await seedUser()
    const joiner = await seedUser()
    const [{ id: groupId }] = await queryDB<{ id: string }>(
      `INSERT INTO groups (name, created_by, group_code, invite_code) VALUES ('Club', $1, 'RJT' || substr(md5(random()::text), 1, 3), md5(random()::text)) RETURNING id`,
      [owner.id]
    )
    authState.userId = joiner.id

    expect(await (await post(requestJoin, { groupId })).json()).toMatchObject({ status: 'pending', requested: true })
    expect(await (await post(requestJoin, { groupId })).json()).toMatchObject({ status: 'pending', requested: false })
    expect(await memberRow(groupId, joiner.id)).toMatchObject({ status: 'pending', role: 'member' })
  })

  it('a member who is already in gets "approved" back and keeps their role', async () => {
    const { parent, familyId } = await familyWithKid()
    authState.userId = parent.id

    expect(await (await post(requestJoin, { groupId: familyId })).json()).toMatchObject({ status: 'approved', requested: false })
    expect((await memberRow(familyId, parent.id))!.role).toBe('admin')
  })

  it('a parent can ask for their own child account, but not for anyone else', async () => {
    const { parent, kid, familyId } = await familyWithKid()
    const stranger = await seedUser()
    const otherFamily = await familyWithKid()
    authState.userId = parent.id

    expect((await post(requestJoin, { groupId: otherFamily.familyId, userId: kid.id })).status).toBe(200)
    expect((await memberRow(otherFamily.familyId, kid.id))!.status).toBe('pending')

    expect((await post(requestJoin, { groupId: familyId, userId: stranger.id })).status).toBe(403)
    expect(await queryDB('SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2', [familyId, stranger.id])).toHaveLength(0)
  })

  it('a kid cannot ask on behalf of their parent', async () => {
    const { parent, kid } = await familyWithKid()
    const other = await familyWithKid()
    authState.userId = kid.id

    expect((await post(requestJoin, { groupId: other.familyId, userId: parent.id })).status).toBe(403)
  })

  it('needs a signed-in user and a real group', async () => {
    authState.userId = null
    expect((await post(requestJoin, { groupId: '00000000-0000-0000-0000-000000000000' })).status).toBe(401)
    const u = await seedUser()
    authState.userId = u.id
    expect((await post(requestJoin, { groupId: '00000000-0000-0000-0000-000000000000' })).status).toBe(404)
  })
})
