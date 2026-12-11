/**
 * Integration: POST /api/family/member (remove someone, or move a kid to
 * the parents) against the real database, with auth mocked to a seeded user.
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

import { POST } from '@/app/api/family/member/route'

function call(body: unknown) {
  return POST(new Request('http://localhost/api/family/member', { method: 'POST', body: JSON.stringify(body) }))
}

async function familyWithKid() {
  const parent = await seedUser({ name: 'Pat Lee' })
  const kid = await seedUser()
  await seedConnectedAccount(parent.id, kid.id)
  const { data: familyId } = await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family')
  return { parent, kid, familyId: familyId as string }
}

describe('POST /api/family/member', () => {
  it('a parent removes a kid, and the family does not add them back', async () => {
    const { parent, kid, familyId } = await familyWithKid()
    authState.userId = parent.id

    const res = await call({ familyId, userId: kid.id, action: 'remove' })
    expect(res.status).toBe(200)

    await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family')
    const row = await queryOne<{ status: string }>('SELECT status FROM group_members WHERE group_id = $1 AND user_id = $2', [familyId, kid.id])
    expect(row!.status).toBe('rejected')
  })

  it('a parent moves a kid to the parents', async () => {
    const { parent, kid, familyId } = await familyWithKid()
    authState.userId = parent.id

    const res = await call({ familyId, userId: kid.id, action: 'make_parent' })
    expect(res.status).toBe(200)
    const row = await queryOne<{ role: string }>('SELECT role FROM group_members WHERE group_id = $1 AND user_id = $2', [familyId, kid.id])
    expect(row!.role).toBe('admin')
  })

  it('removing a kid who was moved to the parents also sticks', async () => {
    const { parent, kid, familyId } = await familyWithKid()
    authState.userId = parent.id

    expect((await call({ familyId, userId: kid.id, action: 'make_parent' })).status).toBe(200)
    expect((await call({ familyId, userId: kid.id, action: 'remove' })).status).toBe(200)
    await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family')
    const row = await queryOne<{ status: string }>('SELECT status FROM group_members WHERE group_id = $1 AND user_id = $2', [familyId, kid.id])
    expect(row!.status).toBe('rejected')
  })

  it('a kid cannot remove anyone', async () => {
    const { parent, kid, familyId } = await familyWithKid()
    const kid2 = await seedUser()
    await seedConnectedAccount(parent.id, kid2.id)
    await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family')
    authState.userId = kid.id

    const res = await call({ familyId, userId: kid2.id, action: 'remove' })
    expect(res.status).toBe(403)
  })

  it("nobody can remove the family's creator, and nobody can act on themselves", async () => {
    const { parent, kid, familyId } = await familyWithKid()
    await queryDB(`UPDATE group_members SET role = 'admin' WHERE group_id = $1 AND user_id = $2`, [familyId, kid.id])
    authState.userId = kid.id

    expect((await call({ familyId, userId: parent.id, action: 'remove' })).status).toBe(403)
    expect((await call({ familyId, userId: kid.id, action: 'remove' })).status).toBe(400)
  })

  it("an outsider can't touch another family", async () => {
    const { kid, familyId } = await familyWithKid()
    const outsider = await seedUser()
    authState.userId = outsider.id

    const res = await call({ familyId, userId: kid.id, action: 'remove' })
    expect(res.status).toBe(403)
  })
})
