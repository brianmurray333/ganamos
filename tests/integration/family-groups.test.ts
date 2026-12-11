/**
 * Integration: families (groups of kind 'family') and who can see groups.
 *
 * See 20261211000000_family_groups and 20261211010000_groups_visibility_lockdown.
 */
import { describe, it, expect } from 'vitest'
import { getAnonClient, getAuthenticatedClient, seedUser, seedConnectedAccount, queryDB, queryOne } from './helpers'

async function seedGroup(createdBy: string, name = 'Test group') {
  const code = crypto.randomUUID().replace(/-/g, '')
  const row = await queryOne<{ id: string; invite_code: string; group_code: string }>(
    `INSERT INTO groups (name, created_by, invite_code, group_code) VALUES ($1, $2, $3, $4)
     RETURNING id, invite_code, group_code`,
    [name, createdBy, `inv${code.slice(0, 12)}`, code.slice(0, 6).toUpperCase()]
  )
  await queryDB(
    `INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'admin', 'approved')`,
    [row!.id, createdBy]
  )
  return row!
}

describe('ganamos_ensure_family', () => {
  it('creates one family for a parent, with the parent as admin and their kids as members', async () => {
    const parent = await seedUser({ name: 'Ana Rivera' })
    const kid = await seedUser({ name: 'Leo Rivera' })
    await seedConnectedAccount(parent.id, kid.id)
    const client = getAuthenticatedClient(parent.id)

    const { data: familyId, error } = await client.rpc('ganamos_ensure_family')
    expect(error).toBeNull()
    expect(familyId).toBeTruthy()

    const family = await queryOne<{ name: string; kind: string }>('SELECT name, kind FROM groups WHERE id = $1', [familyId])
    expect(family).toEqual({ name: 'Rivera family', kind: 'family' })

    const members = await queryDB<{ user_id: string; role: string; status: string }>(
      'SELECT user_id, role, status FROM group_members WHERE group_id = $1 ORDER BY role',
      [familyId]
    )
    expect(members).toEqual(
      expect.arrayContaining([
        { user_id: parent.id, role: 'admin', status: 'approved' },
        { user_id: kid.id, role: 'member', status: 'approved' },
      ])
    )

    // Calling again returns the same family and picks up a new kid
    const kid2 = await seedUser()
    await seedConnectedAccount(parent.id, kid2.id)
    const { data: again } = await client.rpc('ganamos_ensure_family')
    expect(again).toBe(familyId)
    const count = await queryOne<{ n: string }>('SELECT COUNT(*) AS n FROM group_members WHERE group_id = $1', [familyId])
    expect(Number(count!.n)).toBe(3)
  })

  it('a kid gets its parent\'s family and never makes its own', async () => {
    const parent = await seedUser()
    const kid = await seedUser()
    await seedConnectedAccount(parent.id, kid.id)

    const { data: none } = await getAuthenticatedClient(kid.id).rpc('ganamos_ensure_family')
    expect(none).toBeNull()

    const { data: familyId } = await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family')
    const { data: kidsFamily } = await getAuthenticatedClient(kid.id).rpc('ganamos_ensure_family')
    expect(kidsFamily).toBe(familyId)
    const owned = await queryDB('SELECT id FROM groups WHERE created_by = $1', [kid.id])
    expect(owned).toHaveLength(0)
  })

  it('does not pull in someone else\'s child', async () => {
    const parent = await seedUser()
    const otherParent = await seedUser()
    const otherKid = await seedUser()
    await seedConnectedAccount(otherParent.id, otherKid.id)

    const { data: familyId } = await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family')
    const rows = await queryDB('SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2', [familyId, otherKid.id])
    expect(rows).toHaveLength(0)
  })

  it('a co-parent who already had their own family lands in the one they joined, with their kids', async () => {
    const parentA = await seedUser({ name: 'Ana Rivera' })
    const parentB = await seedUser({ name: 'Ben Rivera' })
    const kidOfB = await seedUser()
    await seedConnectedAccount(parentB.id, kidOfB.id)

    // Both open Family before joining each other
    const { data: familyA } = await getAuthenticatedClient(parentA.id).rpc('ganamos_ensure_family')
    const { data: ownB } = await getAuthenticatedClient(parentB.id).rpc('ganamos_ensure_family')
    expect(ownB).not.toBe(familyA)

    // B is approved into A's family (as an admin of it would approve a join request)
    await queryDB(
      `INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'approved')`,
      [familyA, parentB.id]
    )

    const { data: nowB } = await getAuthenticatedClient(parentB.id).rpc('ganamos_ensure_family')
    expect(nowB).toBe(familyA)
    const kidRow = await queryDB('SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2', [familyA, kidOfB.id])
    expect(kidRow).toHaveLength(1)
    // B keeps the role they were approved with
    const bRow = await queryOne<{ role: string }>('SELECT role FROM group_members WHERE group_id = $1 AND user_id = $2', [familyA, parentB.id])
    expect(bRow!.role).toBe('member')
  })

  it('a browser cannot create a family or turn a group into one', async () => {
    const user = await seedUser()
    const client = getAuthenticatedClient(user.id)

    const { error: insertError } = await client.from('groups').insert({
      name: 'Fake family',
      created_by: user.id,
      invite_code: `inv${crypto.randomUUID().slice(0, 10)}`,
      group_code: crypto.randomUUID().slice(0, 6),
      kind: 'family',
    } as any)
    expect(insertError).not.toBeNull()

    const group = await seedGroup(user.id)
    await client.from('groups').update({ kind: 'family' } as any).eq('id', group.id)
    const after = await queryOne<{ kind: string }>('SELECT kind FROM groups WHERE id = $1', [group.id])
    expect(after!.kind).toBe('group')
  })
})

describe('group visibility', () => {
  it('a signed-out visitor cannot list groups or read their codes', async () => {
    const owner = await seedUser()
    const group = await seedGroup(owner.id)
    const { data } = await getAnonClient().from('groups').select('id, invite_code').eq('id', group.id)
    expect(data ?? []).toHaveLength(0)
  })

  it('a signed-in non-member cannot read a group, but a member can', async () => {
    const owner = await seedUser()
    const stranger = await seedUser()
    const group = await seedGroup(owner.id)

    const { data: hidden } = await getAuthenticatedClient(stranger.id).from('groups').select('id').eq('id', group.id)
    expect(hidden ?? []).toHaveLength(0)

    const { data: visible } = await getAuthenticatedClient(owner.id).from('groups').select('id').eq('id', group.id)
    expect(visible).toHaveLength(1)
  })

  it('a parent can read a group their kid is in', async () => {
    const parent = await seedUser()
    const kid = await seedUser()
    const owner = await seedUser()
    await seedConnectedAccount(parent.id, kid.id)
    const group = await seedGroup(owner.id)
    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'approved')`, [group.id, kid.id])

    const { data } = await getAuthenticatedClient(parent.id).from('groups').select('id').eq('id', group.id)
    expect(data).toHaveLength(1)
  })

  it('the preview finds a group by invite code (even signed out) and by code, without its codes', async () => {
    const owner = await seedUser()
    const stranger = await seedUser()
    const group = await seedGroup(owner.id, 'Park cleanup')

    const { data: byInvite } = await getAnonClient().rpc('ganamos_group_preview', { p_invite_code: group.invite_code })
    expect(byInvite).toHaveLength(1)
    expect(byInvite![0]).toMatchObject({ id: group.id, name: 'Park cleanup', member_count: 1 })
    expect(Object.keys(byInvite![0])).not.toContain('invite_code')

    const { data: byCode } = await getAuthenticatedClient(stranger.id).rpc('ganamos_group_preview', {
      p_group_code: group.group_code,
    })
    expect(byCode).toHaveLength(1)

    // Signed out, the code search answers nothing
    const { data: anonCode } = await getAnonClient().rpc('ganamos_group_preview', { p_group_code: group.group_code })
    expect(anonCode ?? []).toHaveLength(0)
  })

  it('a family is not found by its code or id by outsiders, only by its invite link', async () => {
    const parent = await seedUser()
    const stranger = await seedUser()
    const { data: familyId } = await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family')
    const family = await queryOne<{ group_code: string; invite_code: string }>(
      'SELECT group_code, invite_code FROM groups WHERE id = $1',
      [familyId]
    )
    const client = getAuthenticatedClient(stranger.id)

    const { data: byCode } = await client.rpc('ganamos_group_preview', { p_group_code: family!.group_code })
    expect(byCode ?? []).toHaveLength(0)
    const { data: byId } = await client.rpc('ganamos_group_preview', { p_group_id: familyId })
    expect(byId ?? []).toHaveLength(0)
    const { data: byInvite } = await client.rpc('ganamos_group_preview', { p_invite_code: family!.invite_code })
    expect(byInvite).toHaveLength(1)
  })
})
