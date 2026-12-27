/**
 * Integration: fix submissions (atomic_claim_job, 20261227030000) against the
 * real database through PostgREST.
 *
 *  - a named fixer must be the caller or a kid the caller is the parent of
 *  - the fixer must be able to see the job; anonymous fixes: public jobs only
 *  - a parent on a job meant for their kid is told to switch to the kid
 *  - the fixer's name comes from their profile, not the request
 *
 * Run: npm run test:integration
 */
import { describe, it, expect } from 'vitest'
import { seedUser, seedConnectedAccount, queryDB, queryOne } from './helpers'
import { getAnonClient, getAuthenticatedClient } from './helpers/db-client'

async function seedPost(posterId: string, extra: { group_id?: string; assigned_to?: string } = {}) {
  const id = crypto.randomUUID()
  await queryDB(
    `INSERT INTO posts (id, user_id, title, description, reward, fixed, claimed, under_review, group_id, assigned_to)
     VALUES ($1, $2, 'Rake the leaves', 'Rake the leaves', 0, false, false, false, $3, $4)`,
    [id, posterId, extra.group_id ?? null, extra.assigned_to ?? null]
  )
  if (extra.assigned_to) {
    await queryDB('INSERT INTO post_assignees (post_id, user_id) VALUES ($1, $2)', [id, extra.assigned_to])
  }
  return id
}

const claim = (client: ReturnType<typeof getAnonClient>, jobId: string, fixerId: string | null, name = 'Someone Else') =>
  client.rpc('atomic_claim_job', {
    p_job_id: jobId,
    p_fixer_id: fixerId,
    p_fixer_name: name,
    p_fixer_avatar: null,
    p_fix_proof_text: 'done',
  } as any)

const underReview = async (id: string) =>
  (await queryOne<{ under_review: boolean }>('SELECT under_review FROM posts WHERE id = $1', [id]))!.under_review

describe('fix submissions', () => {
  it("can't be made in someone else's name", async () => {
    const poster = await seedUser({ name: 'Poster Example' })
    const fixer = await seedUser({ name: 'Fixer Example' })
    const other = await seedUser({ name: 'Other Example' })
    const job = await seedPost(poster.id)
    const { data } = await claim(getAuthenticatedClient(other.id), job, fixer.id)
    expect(data).toMatchObject({ success: false })
    const { data: anon } = await claim(getAnonClient(), job, fixer.id)
    expect(anon).toMatchObject({ success: false })
    expect(await underReview(job)).toBe(false)
  })

  it('a parent can submit for their kid', async () => {
    const poster = await seedUser({ name: 'Poster Example' })
    const parent = await seedUser({ name: 'Parent Example' })
    const kidId = crypto.randomUUID()
    const kid = await seedUser({ id: kidId, email: `child-${kidId}@ganamos.app`, name: 'Kid Example', username: `kid-${kidId.slice(0, 8)}` })
    await seedConnectedAccount(parent.id, kid.id)
    const job = await seedPost(poster.id, { assigned_to: kid.id })
    const { data } = await claim(getAuthenticatedClient(parent.id), job, kid.id)
    expect(data).toMatchObject({ success: true })
    const row = await queryOne<{ submitted_fix_by_id: string; submitted_fix_by_name: string }>(
      'SELECT submitted_fix_by_id, submitted_fix_by_name FROM posts WHERE id = $1', [job])
    expect(row).toEqual({ submitted_fix_by_id: kid.id, submitted_fix_by_name: 'Kid Example' })
  })

  it("can't be made on a job the fixer can't see, and anonymous fixes are for public jobs only", async () => {
    const poster = await seedUser({ name: 'Poster Example' })
    const assignee = await seedUser({ name: 'Assignee Example' })
    const stranger = await seedUser({ name: 'Stranger Example' })
    const job = await seedPost(poster.id, { assigned_to: assignee.id })
    expect((await claim(getAuthenticatedClient(stranger.id), job, stranger.id)).data).toMatchObject({ success: false })
    expect((await claim(getAnonClient(), job, null)).data).toMatchObject({ success: false })
    expect(await underReview(job)).toBe(false)

    const publicJob = await seedPost(poster.id)
    expect((await claim(getAnonClient(), publicJob, null, 'Anonymous')).data).toMatchObject({ success: true })
  })

  it("uses the fixer's profile name, not the one sent", async () => {
    const poster = await seedUser({ name: 'Poster Example' })
    const fixer = await seedUser({ name: 'Fixer Example' })
    const job = await seedPost(poster.id)
    expect((await claim(getAuthenticatedClient(fixer.id), job, fixer.id, 'Not My Name')).data).toMatchObject({ success: true })
    const row = await queryOne<{ submitted_fix_by_name: string }>('SELECT submitted_fix_by_name FROM posts WHERE id = $1', [job])
    expect(row!.submitted_fix_by_name).toBe('Fixer Example')
  })
  it("a parent submitting as themselves on their kid's job is told to switch to the kid", async () => {
    const poster = await seedUser({ name: 'Poster Example' })
    const parent = await seedUser({ name: 'Parent Example' })
    const kidId = crypto.randomUUID()
    const kid = await seedUser({ id: kidId, email: `child-${kidId}@ganamos.app`, name: 'Kid Example', username: `kid-${kidId.slice(0, 8)}` })
    await seedConnectedAccount(parent.id, kid.id)
    const job = await seedPost(poster.id, { assigned_to: kid.id })
    const { data } = await claim(getAuthenticatedClient(parent.id), job, parent.id)
    expect(data).toMatchObject({ success: false, reason: 'switch_to_kid' })
    expect(await underReview(job)).toBe(false)
  })
})
