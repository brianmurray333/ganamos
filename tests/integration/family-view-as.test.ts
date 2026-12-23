/**
 * Integration: GET /api/family?as=<kid>: a parent viewing as their own child
 * account sees the kid's family read-only, and can't view as anyone else.
 */
import { describe, it, expect, vi } from 'vitest'
import { seedUser, seedConnectedAccount } from './helpers/test-isolation'
import { getAuthenticatedClient } from './helpers/db-client'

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

import { GET } from '@/app/api/family/route'

const get = (query = '') => GET(new Request(`http://localhost/api/family${query}`))

async function familyWithKid() {
  const parent = await seedUser({ name: 'Pat Lee', balance: 9000 })
  const kid = await seedUser({ balance: 1200 })
  await seedConnectedAccount(parent.id, kid.id)
  await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family')
  return { parent, kid }
}

describe('GET /api/family?as=', () => {
  it("a parent viewing as their kid sees the kid's family, read-only", async () => {
    const { parent, kid } = await familyWithKid()
    authState.userId = parent.id

    const res = await get(`?as=${kid.id}`)
    expect(res.status).toBe(200)
    const { family } = await res.json()
    expect(family.isAdmin).toBe(false)
    expect(family.inviteCode).toBeNull()
    expect(family.pending).toEqual([])
    const me = family.members.find((m: any) => m.id === kid.id)
    const dad = family.members.find((m: any) => m.id === parent.id)
    expect(me).toMatchObject({ isYou: true, role: 'kid', balance: 1200 })
    // A kid doesn't see the parents' balances
    expect(dad).toMatchObject({ isYou: false, role: 'parent', balance: null })
  })

  it('the parent themselves still manage it', async () => {
    const { parent } = await familyWithKid()
    authState.userId = parent.id
    const { family } = await (await get()).json()
    expect(family.isAdmin).toBe(true)
    expect(family.inviteCode).toBeTruthy()
  })

  it("can't view as someone who isn't your child account", async () => {
    const { kid } = await familyWithKid()
    const stranger = await seedUser()
    authState.userId = stranger.id
    expect((await get(`?as=${kid.id}`)).status).toBe(403)
  })
})

describe('GET /api/family?only=roles (pet setup)', () => {
  it('says only who is a parent and who is a kid', async () => {
    const { parent, kid } = await familyWithKid()
    authState.userId = parent.id
    const res = await get('?only=roles')
    expect(res.status).toBe(200)
    const { family } = await res.json()
    expect(family.members).toEqual(
      expect.arrayContaining([
        { id: parent.id, role: 'parent' },
        { id: kid.id, role: 'kid' },
      ]),
    )
    expect(family.members).toHaveLength(2)
    expect(family.inviteCode).toBeUndefined()
  })

  it('needs a signed-in user', async () => {
    authState.userId = null
    expect((await get('?only=roles')).status).toBe(401)
  })
})
