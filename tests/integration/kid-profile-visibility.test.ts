/**
 * Integration: a kid's profile is visible only to their parents and the
 * people they share a group with (20261226030000_kid_profile_visibility).
 *
 *  - a stranger can't read a kid profile: not by id, not by username search,
 *    not through a join
 *  - the parent can, and so can a co-parent (family group) and a groupmate
 *  - an adult profile is still readable by anyone signed in
 *  - signed out (anon) reads no kid profile
 *  - acting as a kid (the parent's own session) still works
 *
 * Run: npm run test:integration
 */
import { describe, it, expect, afterEach } from 'vitest'
import { seedUser, seedConnectedAccount, queryDB } from './helpers'
import { getAnonClient, getAuthenticatedClient, getServiceClient } from './helpers/db-client'
import { getChildLinkState } from '@/lib/connected-account-access'
import { fetchMyProfile } from '@/lib/my-profiles'

const createdGroups: string[] = []

afterEach(async () => {
  if (createdGroups.length) {
    const ids = createdGroups.splice(0)
    await queryDB('DELETE FROM group_members WHERE group_id = ANY($1::uuid[])', [ids])
    await queryDB('DELETE FROM groups WHERE id = ANY($1::uuid[])', [ids])
  }
})

async function seedGroup(createdBy: string, kind: 'group' | 'family' = 'group') {
  const id = crypto.randomUUID()
  const code = id.replace(/-/g, '').slice(0, 10)
  await queryDB(
    `INSERT INTO groups (id, name, created_by, invite_code, group_code, kind) VALUES ($1, 'Test group', $2, $3, $4, $5)`,
    [id, createdBy, `inv${code}`, `g${code}`.slice(0, 10), kind]
  )
  createdGroups.push(id)
  return id
}

async function addMember(groupId: string, userId: string, role: 'admin' | 'member', status = 'approved') {
  await queryDB('INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, $3, $4)', [groupId, userId, role, status])
}

/** A kid account as /api/child-account makes it, linked to its parent */
async function seedKid(parentId: string, name = 'Kid Example') {
  const id = crypto.randomUUID()
  const kid = await seedUser({ id, email: `child-${id}@ganamos.app`, name, username: `kid-${id.slice(0, 8)}` })
  await seedConnectedAccount(parentId, kid.id)
  return kid
}

async function readById(client: ReturnType<typeof getAnonClient>, id: string) {
  const { data, error } = await client.from('profiles').select('id, name, username, avatar_url').eq('id', id)
  expect(error).toBeNull()
  return data || []
}

async function searchUsername(client: ReturnType<typeof getAnonClient>, username: string) {
  const { data, error } = await client.from('profiles').select('id, name, username').ilike('username', `%${username}%`)
  expect(error).toBeNull()
  return data || []
}

describe('kid profile visibility', () => {
  it("a stranger can't read a kid profile, by id or by username search", async () => {
    const parent = await seedUser()
    const kid = await seedKid(parent.id)
    const stranger = await seedUser()
    const db = getAuthenticatedClient(stranger.id)

    expect(await readById(db, kid.id)).toEqual([])
    expect(await searchUsername(db, kid.username)).toEqual([])
    // exact match doesn't find it either; filtering on email is refused
    // outright (a private column, 20261226040001_restrict_profile_columns)
    const { data: exact } = await db.from('profiles').select('id').eq('username', kid.username)
    expect(exact).toEqual([])
    const { data: byEmail, error: byEmailError } = await db.from('profiles').select('id').ilike('email', '%@ganamos.app')
    expect(byEmailError?.message).toMatch(/permission denied/i)
    expect(byEmail).toBeNull()
    // the RPC answers the same
    const { data: can } = await db.rpc('ganamos_can_view_profile' as any, { p_target: kid.id })
    expect(can).toBe(false)
  })

  it('a stranger gets null for a kid through a join', async () => {
    const parent = await seedUser()
    const kid = await seedKid(parent.id)
    const stranger = await seedUser()
    // a public post by the kid: the post is visible, the kid's profile isn't
    const postId = crypto.randomUUID()
    await queryDB(
      `INSERT INTO posts (id, user_id, title, description, image_url, location, reward, created_by)
       VALUES ($1, $2, 'Job', 'A job', '', 'Somewhere', 0, 'Kid E.')`,
      [postId, kid.id]
    )
    try {
      const { data, error } = await getAuthenticatedClient(stranger.id)
        .from('posts')
        .select('id, author:user_id(id, name)')
        .eq('id', postId)
        .single()
      expect(error).toBeNull()
      expect((data as any).id).toBe(postId)
      expect((data as any).author).toBeNull()
    } finally {
      await queryDB('DELETE FROM posts WHERE id = $1', [postId])
    }
  })

  it('the parent can read their kid', async () => {
    const parent = await seedUser()
    const kid = await seedKid(parent.id)
    const db = getAuthenticatedClient(parent.id)
    expect((await readById(db, kid.id)).map((r) => r.id)).toEqual([kid.id])
    expect((await searchUsername(db, kid.username)).map((r) => r.id)).toEqual([kid.id])
  })

  it("a co-parent in the kid's family can read the kid", async () => {
    const parentA = await seedUser()
    const parentB = await seedUser()
    const kid = await seedKid(parentA.id)
    const family = await seedGroup(parentA.id, 'family')
    await addMember(family, parentA.id, 'admin')
    await addMember(family, kid.id, 'member')
    expect(await readById(getAuthenticatedClient(parentB.id), kid.id)).toEqual([])

    await addMember(family, parentB.id, 'admin')
    expect((await readById(getAuthenticatedClient(parentB.id), kid.id)).map((r) => r.id)).toEqual([kid.id])
  })

  it('a groupmate can read the kid; leaving the group hides it again', async () => {
    const parent = await seedUser()
    const kid = await seedKid(parent.id)
    const coach = await seedUser()
    const group = await seedGroup(coach.id)
    await addMember(group, coach.id, 'admin')
    await addMember(group, kid.id, 'member')
    const db = getAuthenticatedClient(coach.id)

    expect((await readById(db, kid.id)).map((r) => r.id)).toEqual([kid.id])
    const { data: members } = await db
      .from('group_members')
      .select('user_id, profile:user_id(name)')
      .eq('group_id', group)
      .eq('user_id', kid.id)
    expect((members as any[])[0].profile).toEqual({ name: 'Kid Example' })

    await queryDB(`UPDATE group_members SET status = 'rejected' WHERE group_id = $1 AND user_id = $2`, [group, kid.id])
    expect(await readById(db, kid.id)).toEqual([])
  })

  it("a pending member of the kid's group can't read the kid; an admin can see a kid's request to join", async () => {
    const parent = await seedUser()
    const kid = await seedKid(parent.id)
    const admin = await seedUser()
    const other = await seedUser()
    const group = await seedGroup(admin.id)
    await addMember(group, admin.id, 'admin')
    await addMember(group, other.id, 'member', 'pending')
    await addMember(group, kid.id, 'member', 'pending')

    expect((await readById(getAuthenticatedClient(admin.id), kid.id)).map((r) => r.id)).toEqual([kid.id])
    expect(await readById(getAuthenticatedClient(other.id), kid.id)).toEqual([])
    // an approved plain member doesn't see who's asking
    await queryDB(`UPDATE group_members SET status = 'approved' WHERE group_id = $1 AND user_id = $2`, [group, other.id])
    expect(await readById(getAuthenticatedClient(other.id), kid.id)).toEqual([])
  })

  it('an adult profile is still readable by anyone signed in, and by anon', async () => {
    const adult = await seedUser({ name: 'Adult Example' })
    const stranger = await seedUser()
    expect((await readById(getAuthenticatedClient(stranger.id), adult.id)).map((r) => r.id)).toEqual([adult.id])
    expect((await searchUsername(getAuthenticatedClient(stranger.id), adult.username)).map((r) => r.id)).toEqual([adult.id])
    expect((await readById(getAnonClient(), adult.id)).map((r) => r.id)).toEqual([adult.id])
  })

  it('anon reads no kid profile', async () => {
    const parent = await seedUser()
    const kid = await seedKid(parent.id)
    const anon = getAnonClient()
    expect(await readById(anon, kid.id)).toEqual([])
    expect(await searchUsername(anon, kid.username)).toEqual([])
    // email is a private column: refused outright
    const { data, error } = await anon.from('profiles').select('id, email').ilike('email', '%@ganamos.app').limit(1000)
    expect(error?.message).toMatch(/permission denied/i)
    expect(data).toBeNull()
    const { data: can } = await anon.rpc('ganamos_can_view_profile' as any, { p_target: kid.id })
    expect(can).toBe(false)
  })

  it('the service role still reads every kid', async () => {
    const parent = await seedUser()
    const kid = await seedKid(parent.id)
    const { data } = await getServiceClient().from('profiles').select('id').eq('id', kid.id)
    expect((data || []).map((r) => r.id)).toEqual([kid.id])
  })

  it("acting as a kid works with the parent's session", async () => {
    // The app keeps the parent's session when it switches to a kid
    // (activeUserId), so auth.uid() is the parent's id
    const parent = await seedUser()
    const kid = await seedKid(parent.id, 'First Kid')
    const db = getAuthenticatedClient(parent.id)

    // the switch check and the active profile load
    expect(await getChildLinkState(db as any, parent.id, kid.id)).toBe('active')
    // (the full row, as the app loads it: through get_my_profiles)
    const { data: active, error } = await fetchMyProfile(db, kid.id)
    expect(error).toBeNull()
    expect(active!.id).toBe(kid.id)
    expect(active!.email).toBe(kid.email)
    // the account switcher's bulk load of the parent's kids
    const { data: links } = await db.from('connected_accounts').select('connected_user_id').eq('primary_user_id', parent.id)
    const { data: kids } = await db.from('profiles').select('id').in('id', (links || []).map((l) => l.connected_user_id))
    expect((kids || []).map((k) => k.id)).toEqual([kid.id])

    // the kid's own groups: a groupmate (another family's kid) is readable
    // by the parent acting as the kid, though the parent isn't in that group
    // (e.g. who fixed a job in the kid's group, a post the parent can see)
    const otherParent = await seedUser()
    const friend = await seedKid(otherParent.id, 'Friend Kid')
    const coach = await seedUser()
    const team = await seedGroup(coach.id)
    await addMember(team, coach.id, 'admin')
    await addMember(team, kid.id, 'member')
    await addMember(team, friend.id, 'member')
    expect((await readById(db, friend.id)).map((r) => r.name)).toEqual(['Friend Kid'])
    // ...but not to a stranger
    expect(await readById(getAuthenticatedClient((await seedUser()).id), friend.id)).toEqual([])
  })

  it("a parent can still update their own profile, and the kid's profile stays the parent's to read after", async () => {
    const parent = await seedUser()
    const kid = await seedKid(parent.id)
    const db = getAuthenticatedClient(parent.id)
    const { error } = await db.from('profiles').update({ name: 'Renamed Parent' }).eq('id', parent.id)
    expect(error).toBeNull()
    expect((await readById(db, parent.id))[0].name).toBe('Renamed Parent')
    expect((await readById(db, kid.id)).map((r) => r.id)).toEqual([kid.id])
  })
})
