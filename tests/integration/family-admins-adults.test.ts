/**
 * Integration: a child account is never a family admin
 * (20261224040000_family_admins_are_adults).
 */
import { describe, it, expect } from 'vitest'
import { getAuthenticatedClient, seedUser, seedConnectedAccount, queryDB, queryOne } from './helpers'

async function ensureFamily(userId: string): Promise<string> {
  const { data, error } = await getAuthenticatedClient(userId).rpc('ganamos_ensure_family')
  expect(error).toBeNull()
  return data as string
}

async function roleIn(groupId: string, userId: string): Promise<string | undefined> {
  const row = await queryOne<{ role: string }>('SELECT role FROM group_members WHERE group_id = $1 AND user_id = $2', [
    groupId,
    userId,
  ])
  return row?.role
}

describe('family admins are adults', () => {
  it('a child account approved into a family stays a member and gets no links to its kids', async () => {
    const parentA = await seedUser()
    const kidOfA = await seedUser()
    await seedConnectedAccount(parentA.id, kidOfA.id)
    const familyA = await ensureFamily(parentA.id)

    // Another parent's kid (that parent has no family yet) asks to join, and is approved as admin
    const otherParent = await seedUser()
    const otherKid = await seedUser()
    await seedConnectedAccount(otherParent.id, otherKid.id)
    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'pending')`, [
      familyA,
      otherKid.id,
    ])
    await queryDB(`UPDATE group_members SET status = 'approved', role = 'admin' WHERE group_id = $1 AND user_id = $2`, [
      familyA,
      otherKid.id,
    ])

    expect(await roleIn(familyA, otherKid.id)).toBe('member')
    await queryDB('SELECT ganamos_sync_family_links($1)', [familyA])
    const links = await queryDB('SELECT 1 FROM connected_accounts WHERE primary_user_id = $1', [otherKid.id])
    expect(links).toHaveLength(0)
  })

  it('a child account inserted straight in as a family admin is kept a member', async () => {
    const parentA = await seedUser()
    const familyA = await ensureFamily(parentA.id)
    const otherParent = await seedUser()
    const otherKid = await seedUser()
    await seedConnectedAccount(otherParent.id, otherKid.id)

    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'admin', 'approved')`, [
      familyA,
      otherKid.id,
    ])
    expect(await roleIn(familyA, otherKid.id)).toBe('member')
  })

  it('an adult approved into a family still becomes an admin', async () => {
    const parentA = await seedUser()
    const familyA = await ensureFamily(parentA.id)
    const adult = await seedUser()
    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'pending')`, [
      familyA,
      adult.id,
    ])
    await queryDB(`UPDATE group_members SET status = 'approved', role = 'admin' WHERE group_id = $1 AND user_id = $2`, [
      familyA,
      adult.id,
    ])
    expect(await roleIn(familyA, adult.id)).toBe('admin')
  })

  it('a child account can still be an admin of an ordinary group', async () => {
    const owner = await seedUser()
    const parent = await seedUser()
    const kid = await seedUser()
    await seedConnectedAccount(parent.id, kid.id)
    const group = await queryOne<{ id: string }>(
      `INSERT INTO groups (name, created_by, kind, invite_code, group_code)
       VALUES ('Park cleanup', $1, 'group', md5(random()::text), substr(md5(random()::text), 1, 8)) RETURNING id`,
      [owner.id]
    )
    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'admin', 'approved')`, [
      group!.id,
      kid.id,
    ])
    expect(await roleIn(group!.id, kid.id)).toBe('admin')
  })
})
