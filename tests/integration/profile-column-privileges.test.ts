/**
 * Integration: only a profile's public columns are readable from the table
 * (20261226040001_restrict_profile_columns); your own row and your linked
 * accounts' full rows come from get_my_profiles (20261226040000).
 *
 *  - anon and a signed-in stranger can't read email, balance, pet_coins (or
 *    select=*): the query is refused
 *  - public columns (id, name, username, avatar_url, status, created_at,
 *    fixed_issues_count) are still readable, also through joins
 *  - you read your own full row through get_my_profiles
 *  - a parent reads their kids' full rows (balance) through it; a kid or a
 *    stranger doesn't get the parent's
 *  - co-parents (approved admins of the same family) read each other's full
 *    rows; a plain member, a pending admin, an admin of an ordinary group
 *    or an unrelated user doesn't (20261226040002)
 *  - anon can't write profiles; a signed-in user creates and edits only the
 *    columns the app writes
 *  - kid rows: private columns closed to everyone but the parent; public
 *    columns only to those the kid-visibility policy allows
 *
 * Run: npm run test:integration
 */
import { describe, it, expect, afterEach } from 'vitest'
import { seedUser, seedConnectedAccount, queryDB } from './helpers'
import { getAnonClient, getAuthenticatedClient, getServiceClient } from './helpers/db-client'
import { fetchMyProfile, fetchMyProfiles, PUBLIC_PROFILE_COLUMNS } from '@/lib/my-profiles'

const PRIVATE_COLUMNS = ['email', 'balance', 'pet_coins', 'updated_at', 'deleted_at', 'deleted_by', 'wallet_prompt_dismissed']

type Client = ReturnType<typeof getAnonClient>

async function expectRefused(client: Client, columns: string, id: string) {
  const { data, error } = await client.from('profiles').select(columns).eq('id', id)
  expect(data).toBeNull()
  expect(error?.message).toMatch(/permission denied/i)
}

async function seedKid(parentId: string) {
  const id = crypto.randomUUID()
  const kid = await seedUser({ id, email: `child-${id}@ganamos.app`, name: 'Kid Example', username: `kid-${id.slice(0, 8)}`, balance: 321 })
  await seedConnectedAccount(parentId, kid.id)
  return kid
}

const createdGroups: string[] = []

afterEach(async () => {
  if (createdGroups.length) {
    const ids = createdGroups.splice(0)
    await queryDB('DELETE FROM connected_accounts WHERE via_family = ANY($1::uuid[])', [ids])
    await queryDB('DELETE FROM group_members WHERE group_id = ANY($1::uuid[])', [ids])
    await queryDB('DELETE FROM groups WHERE id = ANY($1::uuid[])', [ids])
  }
})

async function seedGroup(createdBy: string, kind: 'group' | 'family') {
  const id = crypto.randomUUID()
  const code = id.replace(/-/g, '').slice(0, 10)
  await queryDB(
    `INSERT INTO groups (id, name, created_by, invite_code, group_code, kind) VALUES ($1, 'Test group', $2, $3, $4, $5)`,
    [id, createdBy, `inv${code}`, `g${code}`.slice(0, 10), kind]
  )
  createdGroups.push(id)
  return id
}

async function addMember(groupId: string, userId: string, role: 'admin' | 'member', status: 'approved' | 'pending' = 'approved') {
  await queryDB('INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, $3, $4)', [groupId, userId, role, status])
}

/** The ids of rows get_my_profiles gives `viewerId` among `ids` */
async function visibleTo(viewerId: string, ids: string[]): Promise<string[]> {
  const { data, error } = await fetchMyProfiles(getAuthenticatedClient(viewerId), ids)
  expect(error).toBeNull()
  return (data || []).map((p) => p.id).sort()
}

async function kidPolicyInstalled(): Promise<boolean> {
  const rows = await queryDB<{ n: number }>(
    `SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' AND permissive = 'RESTRICTIVE'`
  )
  return rows[0].n > 0
}

describe('profile column privileges', () => {
  it("anon can't read private columns, or select *", async () => {
    const user = await seedUser({ balance: 5000 })
    const anon = getAnonClient()

    await expectRefused(anon, '*', user.id)
    for (const col of PRIVATE_COLUMNS) await expectRefused(anon, `id, ${col}`, user.id)
    // not as a filter either
    const { error: filterError } = await anon.from('profiles').select('id').ilike('email', '%@%')
    expect(filterError?.message).toMatch(/permission denied/i)
    // nor through get_my_profiles
    const { error: rpcError } = await anon.rpc('get_my_profiles' as any, {})
    expect(rpcError?.message).toMatch(/permission denied/i)
  })

  it("a signed-in stranger can't read another user's private columns", async () => {
    const user = await seedUser({ balance: 5000 })
    const stranger = getAuthenticatedClient((await seedUser()).id)

    await expectRefused(stranger, '*', user.id)
    for (const col of PRIVATE_COLUMNS) await expectRefused(stranger, `id, ${col}`, user.id)
    // get_my_profiles leaves out an id that isn't theirs
    const { data, error } = await fetchMyProfiles(stranger, [user.id])
    expect(error).toBeNull()
    expect(data).toEqual([])
  })

  it('public columns are still readable, by anon and signed in, also through joins', async () => {
    const user = await seedUser({ name: 'Public Name' })
    for (const client of [getAnonClient(), getAuthenticatedClient((await seedUser()).id)]) {
      const { data, error } = await client.from('profiles').select(PUBLIC_PROFILE_COLUMNS).eq('id', user.id).single()
      expect(error).toBeNull()
      expect(data).toMatchObject({ id: user.id, name: 'Public Name', username: user.username, status: 'active' })
      expect(data).not.toHaveProperty('email')
    }

    // A public post with its author (the home feed's join)
    const postId = crypto.randomUUID()
    await queryDB(
      `INSERT INTO posts (id, user_id, title, description, image_url, location, reward, created_by)
       VALUES ($1, $2, 'Join test', 'Join test', 'https://example.com/x.jpg', 'Somewhere', 0, 'Public Name')`,
      [postId, user.id]
    )
    try {
      const anon = getAnonClient()
      const { data: post, error } = await anon
        .from('posts')
        .select('id, author:user_id(id, name, username, avatar_url)')
        .eq('id', postId)
        .single()
      expect(error).toBeNull()
      expect((post as any).author).toMatchObject({ id: user.id, name: 'Public Name' })
      // a private column through the join is refused too
      const { error: joinError } = await anon.from('posts').select('id, author:user_id(email)').eq('id', postId)
      expect(joinError?.message).toMatch(/permission denied/i)
    } finally {
      await queryDB('DELETE FROM posts WHERE id = $1', [postId])
    }
  })

  it('you read your own full row through get_my_profiles', async () => {
    const user = await seedUser({ balance: 4321 })
    const db = getAuthenticatedClient(user.id)

    // directly from the table: refused, even your own row
    await expectRefused(db, 'email, balance', user.id)

    const { data, error } = await fetchMyProfile(db, user.id)
    expect(error).toBeNull()
    expect(data).toMatchObject({ id: user.id, email: user.email, balance: 4321 })

    // no ids: just your own (you have no linked accounts)
    const { data: all } = await fetchMyProfiles(db)
    expect(all?.map((p) => p.id)).toEqual([user.id])
  })

  it("a parent reads their kids' full rows; a kid or stranger doesn't get the parent's", async () => {
    const parent = await seedUser({ balance: 1000 })
    const kid = await seedKid(parent.id)
    const otherKid = await seedKid((await seedUser()).id)

    const parentDb = getAuthenticatedClient(parent.id)
    const { data: mine } = await fetchMyProfiles(parentDb)
    expect(new Set(mine?.map((p) => p.id))).toEqual(new Set([parent.id, kid.id]))
    expect(mine?.find((p) => p.id === kid.id)).toMatchObject({ balance: 321, email: kid.email })

    // someone else's kid: left out
    const { data: other } = await fetchMyProfiles(parentDb, [otherKid.id])
    expect(other).toEqual([])

    // the kid's session doesn't see the parent's private row
    const { data: fromKid } = await fetchMyProfiles(getAuthenticatedClient(kid.id), [parent.id])
    expect(fromKid).toEqual([])
  })

  it("co-parents read each other's full row, balance included", async () => {
    const parentA = await seedUser({ balance: 1111 })
    const parentB = await seedUser({ balance: 2222 })
    const family = await seedGroup(parentA.id, 'family')
    await addMember(family, parentA.id, 'admin')
    await addMember(family, parentB.id, 'admin')

    const { data: fromA } = await fetchMyProfile(getAuthenticatedClient(parentA.id), parentB.id)
    expect(fromA).toMatchObject({ id: parentB.id, balance: 2222, email: parentB.email })
    const { data: fromB } = await fetchMyProfile(getAuthenticatedClient(parentB.id), parentA.id)
    expect(fromB).toMatchObject({ id: parentA.id, balance: 1111 })
    // with no ids: themself and the co-parent
    const { data: all } = await fetchMyProfiles(getAuthenticatedClient(parentA.id))
    expect(all?.map((p) => p.id).sort()).toEqual([parentA.id, parentB.id].sort())
    // still refused straight from the table
    await expectRefused(getAuthenticatedClient(parentA.id), 'id, balance', parentB.id)
  })

  it("a plain member or a pending admin of the family isn't a co-parent, either way", async () => {
    const parent = await seedUser()
    const member = await seedUser()
    const pendingAdmin = await seedUser()
    const family = await seedGroup(parent.id, 'family')
    await addMember(family, parent.id, 'admin')
    await addMember(family, member.id, 'member')
    await addMember(family, pendingAdmin.id, 'admin', 'pending')

    expect(await visibleTo(parent.id, [member.id, pendingAdmin.id])).toEqual([])
    expect(await visibleTo(member.id, [parent.id, pendingAdmin.id])).toEqual([])
    expect(await visibleTo(pendingAdmin.id, [parent.id, member.id])).toEqual([])
  })

  it("admins of an ordinary group (not a family) aren't co-parents", async () => {
    const a = await seedUser()
    const b = await seedUser()
    const group = await seedGroup(a.id, 'group')
    await addMember(group, a.id, 'admin')
    await addMember(group, b.id, 'admin')

    expect(await visibleTo(a.id, [b.id])).toEqual([])
    expect(await visibleTo(b.id, [a.id])).toEqual([])
  })

  it("an unrelated user doesn't see a family's parents", async () => {
    const parentA = await seedUser()
    const parentB = await seedUser()
    const family = await seedGroup(parentA.id, 'family')
    await addMember(family, parentA.id, 'admin')
    await addMember(family, parentB.id, 'admin')
    // an admin of another family isn't theirs either
    const outsider = await seedUser()
    const otherFamily = await seedGroup(outsider.id, 'family')
    await addMember(otherFamily, outsider.id, 'admin')

    expect(await visibleTo(outsider.id, [parentA.id, parentB.id])).toEqual([])
    expect(await visibleTo(parentA.id, [outsider.id])).toEqual([])
    const { data } = await fetchMyProfiles(getAuthenticatedClient(outsider.id))
    expect(data?.map((p) => p.id)).toEqual([outsider.id])
  })

  it("anon can't write profiles; a signed-in user creates and edits only what the app writes", async () => {
    const user = await seedUser({ balance: 700 })
    const anon = getAnonClient()

    const { error: anonUpdate } = await anon.from('profiles').update({ name: 'Hacked' }).eq('id', user.id)
    expect(anonUpdate?.message).toMatch(/permission denied/i)
    const { error: anonInsert } = await anon.from('profiles').insert({ id: crypto.randomUUID(), email: 'x@example.com', name: 'x' } as any)
    expect(anonInsert?.message).toMatch(/permission denied/i)

    const db = getAuthenticatedClient(user.id)
    // name, username, avatar: yes (as the settings sheet does)
    const { error: nameError } = await db.from('profiles').update({ name: 'New Name', avatar_url: 'https://example.com/a.png' }).eq('id', user.id)
    expect(nameError).toBeNull()
    // email, balance, status: no
    for (const patch of [{ email: 'admin@example.com' }, { balance: 999999 }, { status: 'active' }]) {
      const { error } = await db.from('profiles').update(patch as any).eq('id', user.id)
      expect(error?.message).toMatch(/permission denied/i)
    }
    const [row] = await queryDB<{ name: string; email: string; balance: number }>('SELECT name, email, balance FROM profiles WHERE id = $1', [user.id])
    expect(row).toMatchObject({ name: 'New Name', email: user.email, balance: 700 })
  })

  it('a new user creates their own profile on first sign-in, as the app does', async () => {
    // An auth user without a profile row
    const seeded = await seedUser()
    await queryDB('DELETE FROM profiles WHERE id = $1', [seeded.id])
    const db = getAuthenticatedClient(seeded.id)
    const now = new Date().toISOString()

    const { error } = await db.from('profiles').insert({
      id: seeded.id,
      email: seeded.email,
      name: 'Brand New',
      username: `new-${seeded.id.slice(0, 8)}`,
      avatar_url: null,
      balance: 5000, // the guard trigger makes it 0
      created_at: now,
      updated_at: now,
    } as any)
    expect(error).toBeNull()

    const { data } = await fetchMyProfile(db, seeded.id)
    expect(data).toMatchObject({ id: seeded.id, name: 'Brand New', email: seeded.email, balance: 0 })
  })

  it('kid rows: private columns closed, public columns as the kid-visibility rule says', async () => {
    const parent = await seedUser()
    const kid = await seedKid(parent.id)
    const stranger = getAuthenticatedClient((await seedUser()).id)

    // Private columns: refused for a stranger whether or not the kid policy is installed
    await expectRefused(stranger, 'id, email, balance', kid.id)
    await expectRefused(getAnonClient(), 'id, email, balance', kid.id)

    // Public columns: hidden from strangers (20261226030000_kid_profile_visibility)
    expect(await kidPolicyInstalled()).toBe(true)
    const { data: pub, error } = await stranger.from('profiles').select('id, name').eq('id', kid.id)
    expect(error).toBeNull()
    expect(pub).toEqual([])

    // The parent sees the kid either way: public columns from the table, the rest from get_my_profiles
    const parentDb = getAuthenticatedClient(parent.id)
    const { data: fromTable } = await parentDb.from('profiles').select('id, name').eq('id', kid.id)
    expect(fromTable).toEqual([{ id: kid.id, name: 'Kid Example' }])
    const { data: full } = await fetchMyProfile(parentDb, kid.id)
    expect(full).toMatchObject({ id: kid.id, balance: 321 })
  })

  it('admin-only policies on other tables no longer read profiles (a signed-in read is not refused)', async () => {
    const user = getAuthenticatedClient((await seedUser()).id)
    for (const table of ['submission_rate_limits', 'fraud_queue', 'image_hashes']) {
      const { error } = await user.from(table as any).select('*').limit(1)
      expect(error).toBeNull()
    }
  })

  it('the service role still reads every column', async () => {
    const user = await seedUser({ balance: 1234 })
    const { data, error } = await getServiceClient().from('profiles').select('*').eq('id', user.id).single()
    expect(error).toBeNull()
    expect(data).toMatchObject({ email: user.email, balance: 1234 })
  })
})
