/**
 * Integration: adding people to a group (app/api/groups/add-member) and
 * answering invites (app/api/groups/invites) against the real database.
 *
 * See 20261223060000_group_invites.
 */
import { describe, it, expect, vi } from 'vitest'
import { getAuthenticatedClient, seedUser, seedConnectedAccount, queryDB, queryOne } from './helpers'

const authState = vi.hoisted(() => ({ userId: null as string | null }))

vi.mock('@supabase/auth-helpers-nextjs', async () => {
  const { getAuthenticatedClient, getAnonClient } = await import('./helpers/db-client')
  return {
    createRouteHandlerClient: vi.fn(() => {
      const client = authState.userId ? getAuthenticatedClient(authState.userId) : getAnonClient()
      const mockClient = Object.create(client)
      const user = authState.userId ? { id: authState.userId } : null
      mockClient.auth = { getUser: async () => ({ data: { user }, error: null }) }
      return mockClient
    }),
  }
})
vi.mock('next/headers', () => ({ cookies: vi.fn(() => ({})) }))
const sendInvite = vi.hoisted(() => vi.fn(async () => ({ success: true })))
vi.mock('@/lib/transaction-emails', () => ({ sendGroupInviteEmail: sendInvite }))

import { POST as ADD } from '@/app/api/groups/add-member/route'
import { GET as INVITES, POST as ANSWER } from '@/app/api/groups/invites/route'

const post = (fn: (r: Request) => Promise<Response>, path: string, body: unknown) =>
  fn(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

async function groupWithAdmin() {
  const admin = await seedUser({ name: 'Brian Murray' })
  const code = crypto.randomUUID().replace(/-/g, '')
  const group = await queryOne<{ id: string }>(
    `INSERT INTO groups (name, created_by, invite_code, group_code) VALUES ('MurHejna', $1, $2, $3) RETURNING id`,
    [admin.id, `inv${code.slice(0, 12)}`, code.slice(0, 6).toUpperCase()],
  )
  await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'admin', 'approved')`, [
    group!.id,
    admin.id,
  ])
  return { admin, groupId: group!.id }
}

const memberRow = async (groupId: string, userId: string) =>
  (
    await queryDB<{ role: string; status: string }>('SELECT role, status FROM group_members WHERE group_id = $1 AND user_id = $2', [
      groupId,
      userId,
    ])
  )[0] ?? null

describe('group_invites table', () => {
  it('is out of reach of browser sessions', async () => {
    const { admin, groupId } = await groupWithAdmin()
    const other = await seedUser()
    const client = getAuthenticatedClient(admin.id)

    const insert = await client.from('group_invites' as any).insert({ group_id: groupId, user_id: other.id, invited_by: admin.id })
    expect(insert.error).not.toBeNull()
    const read = await client.from('group_invites' as any).select('*')
    expect(read.error).not.toBeNull()
    const rows = await queryDB('SELECT 1 FROM group_invites WHERE group_id = $1', [groupId])
    expect(rows).toHaveLength(0)
  })
})

describe('POST /api/groups/add-member', () => {
  it("adds the admin's own kid as an approved member", async () => {
    const { admin, groupId } = await groupWithAdmin()
    const kid = await seedUser()
    await seedConnectedAccount(admin.id, kid.id)
    authState.userId = admin.id

    const res = await post(ADD, '/api/groups/add-member', { groupId, userId: kid.id })
    expect(res.status).toBe(200)
    expect((await res.json()).state).toBe('added')
    expect(await memberRow(groupId, kid.id)).toEqual({ role: 'member', status: 'approved' })
  })

  it('invites an adult, who joins only by accepting', async () => {
    const { admin, groupId } = await groupWithAdmin()
    const spouse = await seedUser({ name: 'Annie Murray' })
    authState.userId = admin.id

    const res = await post(ADD, '/api/groups/add-member', { groupId, userId: spouse.id })
    expect((await res.json()).state).toBe('invited')
    expect(await memberRow(groupId, spouse.id)).toBeNull()
    expect(sendInvite).toHaveBeenCalledWith(expect.objectContaining({ toEmail: spouse.email, groupName: 'MurHejna' }))
    const activity = await queryOne<{ type: string }>('SELECT type FROM activities WHERE user_id = $1', [spouse.id])
    expect(activity?.type).toBe('group_invite_received')

    // The admin can't accept it for them
    expect((await post(ANSWER, '/api/groups/invites', { groupId, action: 'accept' })).status).toBe(404)
    expect(await memberRow(groupId, spouse.id)).toBeNull()

    authState.userId = spouse.id
    const list = await (await INVITES(new Request('http://localhost/api/groups/invites'))).json()
    expect(list.invites).toEqual([expect.objectContaining({ groupId, groupName: 'MurHejna', inviterName: 'Brian Murray' })])

    const accepted = await post(ANSWER, '/api/groups/invites', { groupId, action: 'accept' })
    expect(accepted.status).toBe(200)
    expect(await memberRow(groupId, spouse.id)).toEqual({ role: 'member', status: 'approved' })
    expect(await queryDB('SELECT 1 FROM group_invites WHERE group_id = $1', [groupId])).toHaveLength(0)
  })

  it("refuses another family's kid, a non-admin, and a parent viewing as a kid", async () => {
    const { admin, groupId } = await groupWithAdmin()
    const otherParent = await seedUser()
    const otherKid = await seedUser()
    await seedConnectedAccount(otherParent.id, otherKid.id)
    const kid = await seedUser()
    await seedConnectedAccount(admin.id, kid.id)
    const member = await seedUser()
    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'approved')`, [
      groupId,
      member.id,
    ])

    authState.userId = admin.id
    expect((await post(ADD, '/api/groups/add-member', { groupId, userId: otherKid.id })).status).toBe(403)
    expect((await post(ADD, '/api/groups/add-member', { groupId, userId: kid.id, as: kid.id })).status).toBe(403)
    authState.userId = member.id
    expect((await post(ADD, '/api/groups/add-member', { groupId, userId: kid.id })).status).toBe(403)

    expect(await memberRow(groupId, otherKid.id)).toBeNull()
    expect(await memberRow(groupId, kid.id)).toBeNull()
    expect(await queryDB('SELECT 1 FROM group_invites WHERE group_id = $1', [groupId])).toHaveLength(0)
  })
})
