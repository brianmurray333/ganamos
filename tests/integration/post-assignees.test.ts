/**
 * Integration: jobs sent to several people (20261227010000_post_assignees),
 * against the real database through PostgREST.
 *
 *  - create_post_atomic with p_assignees: one escrow, post_assignees rows,
 *    assigned_to = the first one
 *  - every assignee (and their parent) can see the job and its assignees and
 *    submit a fix; anyone else can't see or fix it
 *  - a kid from another family can't be assigned; at most 10; not with a
 *    group; not to the poster; posting into a group you're not in is refused
 *  - clients can't write post_assignees or repoint assigned_to
 *  - assignable_user_ids matches the RPC's rule
 *
 * Run: npm run test:integration
 */
import { describe, it, expect, afterEach } from 'vitest'
import { seedUser, seedConnectedAccount, queryDB, queryOne } from './helpers'
import { getAnonClient, getAuthenticatedClient } from './helpers/db-client'

const createdGroups: string[] = []
afterEach(async () => {
  if (createdGroups.length) {
    const ids = createdGroups.splice(0)
    await queryDB('DELETE FROM group_members WHERE group_id = ANY($1::uuid[])', [ids])
    await queryDB('DELETE FROM posts WHERE group_id = ANY($1::uuid[])', [ids])
    await queryDB('DELETE FROM groups WHERE id = ANY($1::uuid[])', [ids])
  }
})

async function seedGroup(createdBy: string) {
  const id = crypto.randomUUID()
  const code = id.replace(/-/g, '').slice(0, 10)
  await queryDB(
    `INSERT INTO groups (id, name, created_by, invite_code, group_code, kind) VALUES ($1, 'Test group', $2, $3, $4, 'group')`,
    [id, createdBy, `inv${code}`, `g${code}`.slice(0, 10)]
  )
  createdGroups.push(id)
  return id
}

async function addMember(groupId: string, userId: string, status = 'approved') {
  await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'member', $3)`, [groupId, userId, status])
}

async function seedKid(parentId: string) {
  const id = crypto.randomUUID()
  const kid = await seedUser({ id, email: `child-${id}@ganamos.app`, name: 'Kid Example', username: `kid-${id.slice(0, 8)}`, balance: 0 })
  await seedConnectedAccount(parentId, kid.id)
  return kid
}

function post(posterId: string, extra: Record<string, unknown> = {}) {
  return getAuthenticatedClient(posterId).rpc('create_post_atomic', {
    p_post_id: crypto.randomUUID(),
    p_user_id: posterId,
    p_title: 'Rake the leaves',
    p_description: 'Rake the leaves',
    p_reward: 100,
    ...extra,
  } as any)
}

async function family() {
  const parent = await seedUser({ name: 'Parent Example', balance: 5000 })
  const kidA = await seedKid(parent.id)
  const kidB = await seedKid(parent.id)
  const otherParent = await seedUser({ name: 'Other Parent', balance: 0 })
  const otherKid = await seedKid(otherParent.id)
  const outsider = await seedUser({ name: 'Outsider Example', balance: 0 })
  return { parent, kidA, kidB, otherParent, otherKid, outsider }
}

describe('jobs sent to several people', () => {
  it('escrows once, records each assignee, and assigned_to is the first', async () => {
    const f = await family()
    const postId = crypto.randomUUID()
    const { error } = await post(f.parent.id, { p_post_id: postId, p_assignees: [f.kidA.id, f.kidB.id] })
    expect(error).toBeNull()
    const rows = await queryDB<{ user_id: string }>('SELECT user_id FROM post_assignees WHERE post_id = $1 ORDER BY created_at', [postId])
    expect(rows.map((r) => r.user_id)).toEqual([f.kidA.id, f.kidB.id])
    expect((await queryOne<{ assigned_to: string }>('SELECT assigned_to FROM posts WHERE id = $1', [postId]))!.assigned_to).toBe(f.kidA.id)
    expect((await queryOne<{ balance: number }>('SELECT balance FROM profiles WHERE id = $1', [f.parent.id]))!.balance).toBe(4900)
  })

  it('assignees and their parents see it and can fix it; nobody else can', async () => {
    const f = await family()
    const postId = crypto.randomUUID()
    expect((await post(f.parent.id, { p_post_id: postId, p_assignees: [f.kidA.id, f.kidB.id] })).error).toBeNull()

    for (const viewer of [f.kidB.id, f.parent.id]) {
      const { data } = await getAuthenticatedClient(viewer).from('posts').select('id').eq('id', postId)
      expect(data).toHaveLength(1)
      const { data: assignees } = await getAuthenticatedClient(viewer).from('post_assignees').select('user_id').eq('post_id', postId)
      expect(assignees).toHaveLength(2)
    }
    for (const viewer of [f.outsider.id, f.otherParent.id, f.otherKid.id]) {
      const { data } = await getAuthenticatedClient(viewer).from('posts').select('id').eq('id', postId)
      expect(data).toHaveLength(0)
      const { data: assignees } = await getAuthenticatedClient(viewer).from('post_assignees').select('user_id').eq('post_id', postId)
      expect(assignees).toHaveLength(0)
    }
    const { data: anon } = await getAnonClient().from('posts').select('id').eq('id', postId)
    expect(anon).toHaveLength(0)

    // A non-assignee's fix touches nothing
    await getAuthenticatedClient(f.outsider.id)
      .from('posts')
      .update({ under_review: true, submitted_fix_by_id: f.outsider.id } as any)
      .eq('id', postId)
    expect((await queryOne<{ under_review: boolean }>('SELECT under_review FROM posts WHERE id = $1', [postId]))!.under_review).toBe(false)

    // An assignee's fix goes through
    const { data: fixed, error } = await getAuthenticatedClient(f.kidB.id)
      .from('posts')
      .update({ under_review: true, submitted_fix_by_id: f.kidB.id } as any)
      .eq('id', postId)
      .select('id')
    expect(error).toBeNull()
    expect(fixed).toHaveLength(1)
  })

  it('stays private when assigned_to is cleared (e.g. on expiry)', async () => {
    const f = await family()
    const postId = crypto.randomUUID()
    expect((await post(f.parent.id, { p_post_id: postId, p_assignees: [f.kidA.id] })).error).toBeNull()
    await queryDB('UPDATE posts SET assigned_to = NULL WHERE id = $1', [postId])
    const { data } = await getAuthenticatedClient(f.outsider.id).from('posts').select('id').eq('id', postId)
    expect(data).toHaveLength(0)
  })

  it('refuses a kid from another family, the poster, more than 10, and a group with people', async () => {
    const f = await family()
    expect((await post(f.parent.id, { p_assignees: [f.otherKid.id] })).error?.code).toBe('42501')
    expect((await post(f.parent.id, { p_assigned_to: f.otherKid.id })).error?.code).toBe('42501')
    expect((await post(f.parent.id, { p_assignees: [f.parent.id] })).error?.code).toBe('22023')
    const adults = await Promise.all(Array.from({ length: 11 }, () => seedUser({ balance: 0 })))
    expect((await post(f.parent.id, { p_assignees: adults.map((a) => a.id) })).error?.code).toBe('22023')
    expect((await post(f.parent.id, { p_assignees: adults.slice(0, 10).map((a) => a.id) })).error).toBeNull()
    const groupId = await seedGroup(f.parent.id)
    await addMember(groupId, f.parent.id)
    expect((await post(f.parent.id, { p_group_id: groupId, p_assignees: [f.kidA.id] })).error?.code).toBe('22023')
  })

  it("allows a groupmate's kid, and refuses posting into a group you're not in", async () => {
    const f = await family()
    const groupId = await seedGroup(f.parent.id)
    await addMember(groupId, f.parent.id)
    await addMember(groupId, f.otherKid.id)
    expect((await post(f.parent.id, { p_assignees: [f.otherKid.id] })).error).toBeNull()

    const strangersGroup = await seedGroup(f.outsider.id)
    await addMember(strangersGroup, f.outsider.id)
    expect((await post(f.parent.id, { p_group_id: strangersGroup })).error?.code).toBe('42501')
    expect((await post(f.parent.id, { p_group_id: groupId })).error).toBeNull()
  })

  it("clients can't write post_assignees or repoint assigned_to", async () => {
    const f = await family()
    const postId = crypto.randomUUID()
    expect((await post(f.parent.id, { p_post_id: postId, p_assignees: [f.kidA.id] })).error).toBeNull()
    const { error: insertError } = await getAuthenticatedClient(f.outsider.id)
      .from('post_assignees')
      .insert({ post_id: postId, user_id: f.outsider.id } as any)
    expect(insertError).not.toBeNull()
    await getAuthenticatedClient(f.parent.id).from('posts').update({ assigned_to: f.otherKid.id } as any).eq('id', postId)
    expect((await queryOne<{ assigned_to: string }>('SELECT assigned_to FROM posts WHERE id = $1', [postId]))!.assigned_to).toBe(f.kidA.id)
  })

  it('assignable_user_ids gives the same answer as the RPC', async () => {
    const f = await family()
    const { data, error } = await getAuthenticatedClient(f.parent.id).rpc('assignable_user_ids', {
      p_user_id: f.parent.id,
      p_ids: [f.kidA.id, f.otherKid.id, f.outsider.id, f.parent.id],
    } as any)
    expect(error).toBeNull()
    expect([...(data as string[])].sort()).toEqual([f.kidA.id, f.outsider.id].sort())
    const { error: notMine } = await getAuthenticatedClient(f.outsider.id).rpc('assignable_user_ids', {
      p_user_id: f.parent.id,
      p_ids: [f.kidA.id],
    } as any)
    expect(notMine?.code).toBe('42501')
  })
})
