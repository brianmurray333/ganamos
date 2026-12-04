/**
 * Integration: a fix's submitter can withdraw it while it awaits review
 * (20261204010000_withdraw_submitted_fix), against the real local database.
 *
 * Money safety: withdrawal and approval lock the same post row, so once a fix
 * is approved (or a payout is in flight) it can't be withdrawn, and once
 * withdrawn it can't be approved.
 *
 * Run: npm run test:integration
 */
import { describe, it, expect, afterEach } from 'vitest'
import { seedUser, seedConnectedAccount, queryDB, queryOne } from './helpers'
import { getAuthenticatedClient, getAnonClient } from './helpers/db-client'

const createdPosts: string[] = []

afterEach(async () => {
  if (createdPosts.length) {
    await queryDB('DELETE FROM posts WHERE id = ANY($1::uuid[])', [createdPosts.splice(0)])
  }
})

/** A zero-reward post with a fix awaiting review (no funding needed) */
async function seedPendingPost(ownerId: string, fixerId: string, paymentLock: string | null = null) {
  const id = crypto.randomUUID()
  // (payout fields are pinned on UPDATE, so a lock is set at insert)
  await queryDB(
    `INSERT INTO posts (id, title, description, reward, fixed, user_id, group_id,
       under_review, submitted_fix_by_id, submitted_fix_by_name, submitted_fix_at, submitted_fix_note,
       anonymous_reward_payment_lock)
     VALUES ($1, 'Withdraw test', 'Withdraw test', 0, false, $2, NULL, true, $3, 'Fixer', now(), 'Done', $4)`,
    [id, ownerId, fixerId, paymentLock]
  )
  createdPosts.push(id)
  return id
}

async function state(id: string) {
  return queryOne<{ under_review: boolean; submitted_fix_by_id: string | null; fixed: boolean }>(
    'SELECT under_review, submitted_fix_by_id, fixed FROM posts WHERE id = $1',
    [id]
  )
}

function withdraw(userId: string, postId: string, actingFor: string | null = null) {
  return getAuthenticatedClient(userId).rpc('withdraw_submitted_fix' as any, {
    p_post_id: postId,
    p_acting_for: actingFor,
  })
}

describe('withdraw_submitted_fix', () => {
  it('lets the submitter withdraw and reopens the post', async () => {
    const owner = await seedUser()
    const fixer = await seedUser()
    const postId = await seedPendingPost(owner.id, fixer.id)

    const { error } = await withdraw(fixer.id, postId)

    expect(error).toBeNull()
    expect(await state(postId)).toMatchObject({ under_review: false, submitted_fix_by_id: null, fixed: false })
  })

  it('refuses anyone else: the owner, a stranger, or no session', async () => {
    const owner = await seedUser()
    const fixer = await seedUser()
    const stranger = await seedUser()
    const postId = await seedPendingPost(owner.id, fixer.id)

    expect((await withdraw(owner.id, postId)).error).not.toBeNull()
    expect((await withdraw(stranger.id, postId)).error).not.toBeNull()
    const anon = await getAnonClient().rpc('withdraw_submitted_fix' as any, { p_post_id: postId, p_acting_for: null })
    expect(anon.error).not.toBeNull()
    expect(await state(postId)).toMatchObject({ under_review: true, submitted_fix_by_id: fixer.id })
  })

  it("lets a parent withdraw their child's submission only while switched to that child", async () => {
    const owner = await seedUser()
    const parent = await seedUser()
    const child = await seedUser()
    await seedConnectedAccount(parent.id, child.id)
    const postId = await seedPendingPost(owner.id, child.id)

    expect((await withdraw(parent.id, postId)).error).not.toBeNull()
    expect((await state(postId))?.under_review).toBe(true)

    expect((await withdraw(parent.id, postId, child.id)).error).toBeNull()
    expect((await state(postId))?.under_review).toBe(false)
  })

  it('refuses acting for an account that is not your child', async () => {
    const owner = await seedUser()
    const fixer = await seedUser()
    const stranger = await seedUser()
    const postId = await seedPendingPost(owner.id, fixer.id)

    expect((await withdraw(stranger.id, postId, fixer.id)).error).not.toBeNull()
    expect((await state(postId))?.under_review).toBe(true)
  })

  it('cannot withdraw once the fix is approved', async () => {
    const owner = await seedUser()
    const fixer = await seedUser()
    const postId = await seedPendingPost(owner.id, fixer.id)

    const approve = await getAuthenticatedClient(owner.id).rpc('review_submitted_fix_atomic' as any, {
      p_post_id: postId, p_approve: true, p_rejection_reason: null,
    })
    expect(approve.error).toBeNull()

    expect((await withdraw(fixer.id, postId)).error).not.toBeNull()
    expect(await state(postId)).toMatchObject({ fixed: true })
  })

  it('cannot be approved once withdrawn', async () => {
    const owner = await seedUser()
    const fixer = await seedUser()
    const postId = await seedPendingPost(owner.id, fixer.id)

    expect((await withdraw(fixer.id, postId)).error).toBeNull()
    const approve = await getAuthenticatedClient(owner.id).rpc('review_submitted_fix_atomic' as any, {
      p_post_id: postId, p_approve: true, p_rejection_reason: null,
    })
    expect(approve.error).not.toBeNull()
    expect(await state(postId)).toMatchObject({ fixed: false, under_review: false })
  })

  it('cannot withdraw while a Lightning payout holds the payment lock', async () => {
    const owner = await seedUser()
    const fixer = await seedUser()
    const postId = await seedPendingPost(owner.id, fixer.id, 'test-lock')
    expect((await queryOne<{ l: string | null }>('SELECT anonymous_reward_payment_lock AS l FROM posts WHERE id = $1', [postId]))?.l).toBe('test-lock')

    expect((await withdraw(fixer.id, postId)).error).not.toBeNull()
    expect((await state(postId))?.under_review).toBe(true)
  })
})
