/**
 * Integration: one family per person (20261224000000_one_family_per_user).
 *
 * A parent approved into a family moves there with the kids they created; a
 * family left empty is deleted; a kid can't be in two families.
 */
import { describe, it, expect } from 'vitest'
import { getAuthenticatedClient, seedUser, seedConnectedAccount, queryDB, queryOne } from './helpers'

async function ensureFamily(userId: string): Promise<string> {
  const { data, error } = await getAuthenticatedClient(userId).rpc('ganamos_ensure_family')
  expect(error).toBeNull()
  return data as string
}

async function familiesOf(userId: string): Promise<string[]> {
  const rows = await queryDB<{ group_id: string }>(
    `SELECT gm.group_id FROM group_members gm JOIN groups g ON g.id = gm.group_id
     WHERE gm.user_id = $1 AND gm.status = 'approved' AND g.kind = 'family'`,
    [userId]
  )
  return rows.map((r) => r.group_id)
}

async function groupExists(id: string): Promise<boolean> {
  return (await queryDB('SELECT 1 FROM groups WHERE id = $1', [id])).length > 0
}

describe('one family per person', () => {
  it('a parent approved into another family moves there with their kids; their empty family goes', async () => {
    const parentA = await seedUser({ name: 'Ana Lopez' })
    const kidOfA = await seedUser()
    await seedConnectedAccount(parentA.id, kidOfA.id)
    const parentB = await seedUser({ name: 'Sam Lopez' })
    const kidOfB = await seedUser()
    await seedConnectedAccount(parentB.id, kidOfB.id)

    const familyA = await ensureFamily(parentA.id)
    const ownB = await ensureFamily(parentB.id)
    expect(ownB).not.toBe(familyA)

    // B asks to join A's family and is approved (pending -> approved)
    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'pending')`, [
      familyA,
      parentB.id,
    ])
    await queryDB(`UPDATE group_members SET status = 'approved', role = 'admin' WHERE group_id = $1 AND user_id = $2`, [
      familyA,
      parentB.id,
    ])

    expect(await familiesOf(parentB.id)).toEqual([familyA])
    expect(await familiesOf(kidOfB.id)).toEqual([familyA])
    expect(await familiesOf(kidOfA.id)).toEqual([familyA])
    expect(await groupExists(ownB)).toBe(false)

    // Both parents now see all the kids
    const bLinks = await queryDB<{ connected_user_id: string }>(
      'SELECT connected_user_id FROM connected_accounts WHERE primary_user_id = $1',
      [parentB.id]
    )
    expect(bLinks.map((l) => l.connected_user_id).sort()).toEqual([kidOfA.id, kidOfB.id].sort())

    // Opening Family again keeps B there and makes no new family
    expect(await ensureFamily(parentB.id)).toBe(familyA)
    expect(await familiesOf(parentB.id)).toEqual([familyA])
  })

  it('a family the mover leaves behind stays when others are still in it', async () => {
    const parentA = await seedUser()
    const parentB = await seedUser()
    const kidOfA = await seedUser()
    await seedConnectedAccount(parentA.id, kidOfA.id)
    const famA = await ensureFamily(parentA.id)
    const famB = await ensureFamily(parentB.id)

    // Someone else's kid in A's family stays put when A leaves
    const otherParent = await seedUser()
    const otherKid = await seedUser()
    await seedConnectedAccount(otherParent.id, otherKid.id)
    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'admin', 'approved')`, [
      famA,
      otherParent.id,
    ])
    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'approved')`, [
      famA,
      otherKid.id,
    ])

    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'admin', 'approved')`, [
      famB,
      parentA.id,
    ])

    expect(await familiesOf(parentA.id)).toEqual([famB])
    expect(await familiesOf(kidOfA.id)).toEqual([famB])
    expect(await groupExists(famA)).toBe(true)
    expect(await familiesOf(otherParent.id)).toEqual([famA])
    expect(await familiesOf(otherKid.id)).toEqual([famA])

    // A's creator rights pass to the parent still there
    const owner = await queryOne<{ created_by: string }>('SELECT created_by FROM groups WHERE id = $1', [famA])
    expect(owner!.created_by).toBe(otherParent.id)
    const { data: stillAdmin, error } = await getAuthenticatedClient(parentA.id).rpc('ganamos_is_group_admin', {
      p_group_id: famA,
    })
    expect(error).toBeNull()
    expect(stillAdmin).toBe(false)
  })

  it('a family with no parent left to take over is wound up when its creator moves', async () => {
    const parentA = await seedUser()
    const famA = await ensureFamily(parentA.id)
    // Only someone else's kid left behind
    const otherParent = await seedUser()
    const otherKid = await seedUser()
    await seedConnectedAccount(otherParent.id, otherKid.id)
    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'approved')`, [
      famA,
      otherKid.id,
    ])
    const parentB = await seedUser()
    const famB = await ensureFamily(parentB.id)

    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'admin', 'approved')`, [
      famB,
      parentA.id,
    ])
    expect(await groupExists(famA)).toBe(false)
    expect(await familiesOf(otherKid.id)).toEqual([])
  })

  it('a kid cannot be approved into a second family', async () => {
    const parent = await seedUser()
    const kid = await seedUser()
    await seedConnectedAccount(parent.id, kid.id)
    await ensureFamily(parent.id)
    const stranger = await seedUser()
    const strangersFamily = await ensureFamily(stranger.id)

    await expect(
      queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'approved')`, [
        strangersFamily,
        kid.id,
      ])
    ).rejects.toThrow(/already_in_family/)

    // A pending request is fine; approving it is not
    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'pending')`, [
      strangersFamily,
      kid.id,
    ])
    await expect(
      queryDB(`UPDATE group_members SET status = 'approved' WHERE group_id = $1 AND user_id = $2`, [
        strangersFamily,
        kid.id,
      ])
    ).rejects.toThrow(/already_in_family/)
    expect((await familiesOf(kid.id)).length).toBe(1)
  })

  it('ganamos_ensure_family leaves a kid who is already in another family there', async () => {
    const creator = await seedUser()
    const kid = await seedUser()
    await seedConnectedAccount(creator.id, kid.id)
    const famCreator = await ensureFamily(creator.id)

    // A second parent with a direct link to the same kid opens Family
    const second = await seedUser()
    await seedConnectedAccount(second.id, kid.id)
    const famSecond = await ensureFamily(second.id)

    expect(famSecond).not.toBe(famCreator)
    expect(await familiesOf(kid.id)).toEqual([famCreator])
  })

  it('regular groups are unaffected: anyone can be in many', async () => {
    const user = await seedUser()
    const ids: string[] = []
    for (let i = 0; i < 2; i++) {
      const code = crypto.randomUUID().replace(/-/g, '')
      const g = await queryOne<{ id: string }>(
        `INSERT INTO groups (name, created_by, invite_code, group_code) VALUES ('G', $1, $2, $3) RETURNING id`,
        [user.id, `inv${code.slice(0, 12)}`, code.slice(0, 6).toUpperCase()]
      )
      await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'admin', 'approved')`, [
        g!.id,
        user.id,
      ])
      ids.push(g!.id)
    }
    const rows = await queryDB('SELECT 1 FROM group_members WHERE user_id = $1 AND status = $2', [user.id, 'approved'])
    expect(rows.length).toBe(2)
  })
})
