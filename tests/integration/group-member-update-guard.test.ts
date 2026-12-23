/**
 * Integration: what a user session may change on group_members
 * (20261223050000_lock_group_member_updates).
 */
import { describe, it, expect } from 'vitest'
import { getAuthenticatedClient, seedUser, seedConnectedAccount, queryDB, queryOne } from './helpers'

async function seedGroup(createdBy: string, kind: 'group' | 'family' = 'group') {
  const code = crypto.randomUUID().replace(/-/g, '')
  const row = await queryOne<{ id: string }>(
    `INSERT INTO groups (name, created_by, invite_code, group_code, kind) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    ['Guard test', createdBy, `inv${code.slice(0, 12)}`, code.slice(0, 6).toUpperCase(), kind]
  )
  await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'admin', 'approved')`, [row!.id, createdBy])
  return row!.id
}

describe('group_members updates from a user session', () => {
  it("an admin can't change a row's user_id to someone else", async () => {
    const admin = await seedUser({ name: 'Guard Admin' })
    const stranger = await seedUser({ name: 'Guard Stranger' })
    const asker = await seedUser({ name: 'Guard Asker' })
    const groupId = await seedGroup(admin.id)
    const row = await queryOne<{ id: string }>(
      `INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'pending') RETURNING id`,
      [groupId, asker.id]
    )
    const client = getAuthenticatedClient(admin.id)
    await client.from('group_members').update({ user_id: stranger.id } as any).eq('id', row!.id)
    const after = await queryOne<{ user_id: string }>('SELECT user_id FROM group_members WHERE id = $1', [row!.id])
    expect(after!.user_id).toBe(asker.id)
  })

  it("an admin can't approve a row from the browser (approvals go through the server)", async () => {
    const admin = await seedUser({ name: 'Guard Admin 2' })
    const asker = await seedUser({ name: 'Guard Asker 2' })
    const groupId = await seedGroup(admin.id)
    const row = await queryOne<{ id: string }>(
      `INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'pending') RETURNING id`,
      [groupId, asker.id]
    )
    await getAuthenticatedClient(admin.id).from('group_members').update({ status: 'approved' } as any).eq('id', row!.id)
    expect((await queryOne<{ status: string }>('SELECT status FROM group_members WHERE id = $1', [row!.id]))!.status).toBe('pending')
  })

  it("rewritten family rows never create links to another family's kid", async () => {
    // Victim family: parent P with kid K
    const victimParent = await seedUser({ name: 'Victim Parent' })
    const victimKid = await seedUser({ name: 'Victim Kid' })
    await seedConnectedAccount(victimParent.id, victimKid.id)
    // Attacker's family, with two spare rows (the attacker's own kids)
    const attacker = await seedUser({ name: 'Attacker' })
    const kidA = await seedUser({ name: 'Attacker Kid A' })
    const kidB = await seedUser({ name: 'Attacker Kid B' })
    const familyId = await seedGroup(attacker.id, 'family')
    const rowA = await queryOne<{ id: string }>(
      `INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'pending') RETURNING id`, [familyId, kidA.id])
    const rowB = await queryOne<{ id: string }>(
      `INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'pending') RETURNING id`, [familyId, kidB.id])

    const client = getAuthenticatedClient(attacker.id)
    await client.from('group_members').update({ user_id: victimParent.id, role: 'admin', status: 'approved' } as any).eq('id', rowA!.id)
    await client.from('group_members').update({ user_id: victimKid.id, status: 'approved' } as any).eq('id', rowB!.id)

    const links = await queryDB('SELECT 1 FROM connected_accounts WHERE primary_user_id = $1 AND connected_user_id = $2', [attacker.id, victimKid.id])
    expect(links).toHaveLength(0)
    const rows = await queryDB<{ user_id: string }>('SELECT user_id FROM group_members WHERE group_id = $1', [familyId])
    expect(rows.map(r => r.user_id).sort()).toEqual([attacker.id, kidA.id, kidB.id].sort())
  })

  it("family roles can't be changed from the browser", async () => {
    const parent = await seedUser({ name: 'Fam Parent' })
    const kid = await seedUser({ name: 'Fam Kid' })
    const familyId = await seedGroup(parent.id, 'family')
    const row = await queryOne<{ id: string }>(
      `INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'approved') RETURNING id`, [familyId, kid.id])
    await getAuthenticatedClient(parent.id).from('group_members').update({ role: 'admin' }).eq('id', row!.id)
    expect((await queryOne<{ role: string }>('SELECT role FROM group_members WHERE id = $1', [row!.id]))!.role).toBe('member')
  })

  it('an admin can still make a member an admin in a regular group (what the app does)', async () => {
    const admin = await seedUser({ name: 'Role Admin' })
    const member = await seedUser({ name: 'Role Member' })
    const groupId = await seedGroup(admin.id)
    const row = await queryOne<{ id: string }>(
      `INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', 'approved') RETURNING id`, [groupId, member.id])
    const { error } = await getAuthenticatedClient(admin.id).from('group_members')
      .update({ role: 'admin', updated_at: new Date().toISOString() }).eq('id', row!.id)
    expect(error).toBeNull()
    expect((await queryOne<{ role: string }>('SELECT role FROM group_members WHERE id = $1', [row!.id]))!.role).toBe('admin')
  })
})
