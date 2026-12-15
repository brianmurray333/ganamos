/**
 * Integration: every parent in a family shares its kids
 * (20261215000000_family_parents_share_kids).
 *
 *  - a co-parent approved into a family is linked to its kids, and unlinked
 *    when they leave; a kid's original link is never touched
 *  - someone approved into a family as a plain member is NOT made a kid
 *    (only a linked child of another parent of the family is)
 *  - a co-parent may approve the other parent's job for their shared kid;
 *    paying yourself is still refused
 *  - ganamos_reviewable_posts lists only fixes the caller could approve
 *  - family transfers still work for a kid with two parents
 *
 * Run: npm run test:integration
 */
import { describe, it, expect, afterEach } from 'vitest'
import { seedUser, seedConnectedAccount, queryDB, queryOne } from './helpers'
import { getAuthenticatedClient, getServiceClient } from './helpers/db-client'
import { authorizePostReview, isSelfDealingReview } from '@/lib/post-review-auth'

const createdGroups: string[] = []
const createdPosts: string[] = []

afterEach(async () => {
  if (createdPosts.length) await queryDB('DELETE FROM posts WHERE id = ANY($1::uuid[])', [createdPosts.splice(0)])
  if (createdGroups.length) {
    const ids = createdGroups.splice(0)
    await queryDB('DELETE FROM group_members WHERE group_id = ANY($1::uuid[])', [ids])
    await queryDB('DELETE FROM groups WHERE id = ANY($1::uuid[])', [ids])
  }
})

async function seedFamily(createdBy: string) {
  const id = crypto.randomUUID()
  const code = id.replace(/-/g, '').slice(0, 10)
  await queryDB(
    `INSERT INTO groups (id, name, created_by, invite_code, group_code, kind) VALUES ($1, 'Test family', $2, $3, $4, 'family')`,
    [id, createdBy, `inv${code}`, `f${code}`]
  )
  createdGroups.push(id)
  return id
}

async function addMember(groupId: string, userId: string, role: 'admin' | 'member', status = 'approved') {
  await queryDB('INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, $3, $4)', [groupId, userId, role, status])
}

async function linked(parentId: string, kidId: string) {
  const row = await queryOne<{ n: string }>(
    'SELECT count(*)::text AS n FROM connected_accounts WHERE primary_user_id = $1 AND connected_user_id = $2',
    [parentId, kidId]
  )
  return row?.n === '1'
}

/** A family: parentA created kid, parentB joined as a co-parent */
async function seedHousehold() {
  const parentA = await seedUser()
  const parentB = await seedUser()
  const kid = await seedUser()
  await seedConnectedAccount(parentA.id, kid.id)
  const family = await seedFamily(parentA.id)
  await addMember(family, parentA.id, 'admin')
  await addMember(family, kid.id, 'member')
  await addMember(family, parentB.id, 'admin')
  return { parentA, parentB, kid, family }
}

describe('family parents share their kids', () => {
  it('links a co-parent to the kids, and unlinks them when they leave', async () => {
    const { parentA, parentB, kid, family } = await seedHousehold()
    expect(await linked(parentB.id, kid.id)).toBe(true)
    expect(await linked(parentA.id, kid.id)).toBe(true)

    await queryDB(`UPDATE group_members SET status = 'rejected' WHERE group_id = $1 AND user_id = $2`, [family, parentB.id])
    expect(await linked(parentB.id, kid.id)).toBe(false)
    // the kid's original parent keeps their link
    expect(await linked(parentA.id, kid.id)).toBe(true)
  })

  it('unlinks the co-parent from a kid who leaves the family', async () => {
    const { parentA, parentB, kid, family } = await seedHousehold()
    await queryDB('DELETE FROM group_members WHERE group_id = $1 AND user_id = $2', [family, kid.id])
    expect(await linked(parentB.id, kid.id)).toBe(false)
    expect(await linked(parentA.id, kid.id)).toBe(true)
  })

  it('never makes someone approved in as a plain member into a kid', async () => {
    const { parentA, parentB, family } = await seedHousehold()
    const stranger = await seedUser()
    await addMember(family, stranger.id, 'member')
    expect(await linked(parentA.id, stranger.id)).toBe(false)
    expect(await linked(parentB.id, stranger.id)).toBe(false)
  })

  it("lets a co-parent approve the other parent's job for their shared kid", async () => {
    const { parentA, parentB, kid, family } = await seedHousehold()
    const postId = crypto.randomUUID()
    await queryDB(
      `INSERT INTO posts (id, title, description, reward, fixed, user_id, group_id, under_review, submitted_fix_by_id, submitted_fix_at)
       VALUES ($1, 'Family job', 'Family job', 0, false, $2, $3, true, $4, now())`,
      [postId, parentA.id, family, kid.id]
    )
    createdPosts.push(postId)

    const service = getServiceClient() as any
    const access = await authorizePostReview(service, parentB.id, { user_id: parentA.id, group_id: family })
    expect(access).toMatchObject({ allowed: true, via: 'group_admin' })
    expect(await isSelfDealingReview(service, parentB.id, access, kid.id, parentA.id)).toBe(false)

    const listed = await getAuthenticatedClient(parentB.id).rpc('ganamos_reviewable_posts' as any, { p_post_ids: [postId] })
    expect(listed.error).toBeNull()
    expect(listed.data).toEqual([postId])

    const { error } = await getAuthenticatedClient(parentB.id).rpc('review_submitted_fix_atomic' as any, {
      p_post_id: postId, p_approve: true, p_rejection_reason: null,
    })
    expect(error).toBeNull()
    expect((await queryOne<{ fixed: boolean }>('SELECT fixed FROM posts WHERE id = $1', [postId]))?.fixed).toBe(true)
  })

  it('still refuses a co-parent paying themselves, and leaves it out of their review list', async () => {
    const { parentA, parentB, family } = await seedHousehold()
    const postId = crypto.randomUUID()
    await queryDB(
      `INSERT INTO posts (id, title, description, reward, fixed, user_id, group_id, under_review, submitted_fix_by_id, submitted_fix_at)
       VALUES ($1, 'Family job', 'Family job', 0, false, $2, $3, true, $4, now())`,
      [postId, parentA.id, family, parentB.id]
    )
    createdPosts.push(postId)

    const listed = await getAuthenticatedClient(parentB.id).rpc('ganamos_reviewable_posts' as any, { p_post_ids: [postId] })
    expect(listed.error).toBeNull()
    expect(listed.data).toEqual([])
    const { error } = await getAuthenticatedClient(parentB.id).rpc('review_submitted_fix_atomic' as any, {
      p_post_id: postId, p_approve: true, p_rejection_reason: null,
    })
    expect(error).not.toBeNull()
  })

  it('still refuses an admin paying their own kid on an unrelated owner\'s job', async () => {
    const admin = await seedUser()
    const adminKid = await seedUser()
    const owner = await seedUser()
    await seedConnectedAccount(admin.id, adminKid.id)
    const family = await seedFamily(owner.id)
    await addMember(family, owner.id, 'admin')
    await addMember(family, admin.id, 'admin')
    const postId = crypto.randomUUID()
    await queryDB(
      `INSERT INTO posts (id, title, description, reward, fixed, user_id, group_id, under_review, submitted_fix_by_id, submitted_fix_at)
       VALUES ($1, 'Job', 'Job', 0, false, $2, $3, true, $4, now())`,
      [postId, owner.id, family, adminKid.id]
    )
    createdPosts.push(postId)

    const service = getServiceClient() as any
    const access = await authorizePostReview(service, admin.id, { user_id: owner.id, group_id: family })
    expect(await isSelfDealingReview(service, admin.id, access, adminKid.id, owner.id)).toBe(true)
    const listed = await getAuthenticatedClient(admin.id).rpc('ganamos_reviewable_posts' as any, { p_post_ids: [postId] })
    expect(listed.data).toEqual([])
  })

  it('keeps family transfers working for a kid with two parents', async () => {
    const parentA = await seedUser()
    const parentB = await seedUser()
    const kid = await seedUser({ balance: 1000 })
    const sibling = await seedUser()
    await seedConnectedAccount(parentA.id, kid.id)
    await seedConnectedAccount(parentA.id, sibling.id)
    await seedConnectedAccount(parentB.id, kid.id)
    const { error } = await getAuthenticatedClient(kid.id).rpc('family_transfer_sats' as any, {
      p_from_user_id: kid.id, p_to_user_id: sibling.id, p_amount: 10, p_memo: 'test',
    })
    expect(error).toBeNull()
  })

  it('keeps ganamos_sync_family_links off-limits to user sessions', async () => {
    const { parentB, family } = await seedHousehold()
    const { error } = await getAuthenticatedClient(parentB.id).rpc('ganamos_sync_family_links' as any, { p_family: family })
    expect(error).not.toBeNull()
  })
})
