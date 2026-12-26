/**
 * Integration: the poster of a job given to a kid outside their family and
 * groups can still see that kid and approve their fix done on a pet, end to
 * end through closeIssueAction (20261226030000_kid_profile_visibility).
 * A different stranger still can't see the kid, or name them as a fixer.
 *
 * Run: npm run test:integration
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

let sessionUserId = ''

vi.mock('next/headers', () => ({
  cookies: vi.fn(() => ({ getAll: () => [], get: vi.fn(), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(() => Promise.resolve(new Headers())),
}))
vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation(() => ({ emails: { send: vi.fn(async () => ({ id: 'mock-email-id' })) } })),
}))
// The session client is the signed-in user's (RLS applies); without a cookie
// store it's the service role, as in lib/supabase.ts
vi.mock('@/lib/supabase', async () => {
  const { createMockRouteHandlerClient } = await import('./helpers/db-client')
  const serviceClient = (key?: string) =>
    createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321', key || process.env.SUPABASE_SECRET_API_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  return {
    createServerSupabaseClient: (opts?: { cookieStore?: unknown; supabaseKey?: string }) =>
      opts?.cookieStore ? createMockRouteHandlerClient(sessionUserId) : serviceClient(opts?.supabaseKey),
    createBrowserSupabaseClient: () => createMockRouteHandlerClient(sessionUserId),
    getSupabaseClient: () => createMockRouteHandlerClient(sessionUserId),
  }
})

import { seedUser, seedConnectedAccount, queryDB, queryOne } from './helpers'
import { getAuthenticatedClient } from './helpers/db-client'
import { closeIssueAction } from '@/app/actions/post-actions'

const createdPosts: string[] = []

afterEach(async () => {
  if (createdPosts.length) {
    const ids = createdPosts.splice(0)
    await queryDB('DELETE FROM activities WHERE related_id = ANY($1::uuid[])', [ids])
    await queryDB('DELETE FROM posts WHERE id = ANY($1::uuid[])', [ids])
  }
})

async function seedKid(parentId: string) {
  const id = crypto.randomUUID()
  const kid = await seedUser({ id, email: `child-${id}@ganamos.app`, name: 'Hired Kid', username: `kid-${id.slice(0, 8)}` })
  await seedConnectedAccount(parentId, kid.id)
  return kid
}

/** A job (no reward to fund) assigned to the kid, with their fix done on a pet awaiting review */
async function seedAssignedJobWithDeviceFix(posterId: string, kidId: string, extra: Partial<{ deleted: boolean }> = {}) {
  const id = crypto.randomUUID()
  await queryDB(
    `INSERT INTO posts (id, title, description, image_url, location, reward, fixed, user_id, assigned_to,
       under_review, submitted_fix_by_id, submitted_fix_by_name, submitted_fix_at, submitted_fix_note, deleted_at)
     VALUES ($1, 'Rake leaves', 'Rake leaves', '', 'Yard', 0, false, $2, $3::uuid,
       true, $3::text, 'Hired K.', now(), 'Submitted via device', $4)`,
    [id, posterId, kidId, extra.deleted ? new Date().toISOString() : null]
  )
  createdPosts.push(id)
  return id
}

async function canSee(viewerId: string, kidId: string) {
  const { data, error } = await getAuthenticatedClient(viewerId).from('profiles').select('id').eq('id', kidId)
  expect(error).toBeNull()
  return (data || []).length === 1
}

describe('a kid hired outside the family and groups', () => {
  it('the poster can see the kid and approve their device fix; another stranger still cannot see them', async () => {
    const kidParent = await seedUser()
    const kid = await seedKid(kidParent.id)
    const poster = await seedUser()
    const stranger = await seedUser()
    expect(await canSee(poster.id, kid.id)).toBe(false)

    const postId = await seedAssignedJobWithDeviceFix(poster.id, kid.id)
    expect(await canSee(poster.id, kid.id)).toBe(true)
    expect(await canSee(stranger.id, kid.id)).toBe(false)

    // the review screen loads the fixer from submitted_fix_by_id
    const { data: fixer } = await getAuthenticatedClient(poster.id)
      .from('profiles')
      .select('id, username')
      .eq('id', kid.id)
      .single()
    expect(fixer!.username).toBe(kid.username)

    // approve: closeIssueAction as the poster
    sessionUserId = poster.id
    const result = await closeIssueAction(postId, poster.id, kid.username)
    expect(result).toMatchObject({ success: true })
    const row = await queryOne<{ fixed: boolean; fixed_by: string; under_review: boolean }>(
      'SELECT fixed, fixed_by, under_review FROM posts WHERE id = $1',
      [postId]
    )
    expect(row).toMatchObject({ fixed: true, fixed_by: kid.id, under_review: false })

    // still the poster's to see after (fixed_by), still not the stranger's
    expect(await canSee(poster.id, kid.id)).toBe(true)
    expect(await canSee(stranger.id, kid.id)).toBe(false)
  })

  it("a stranger can't name a kid they can't see as the fixer of their own job", async () => {
    const kidParent = await seedUser()
    const kid = await seedKid(kidParent.id)
    const poster = await seedUser()
    const postId = crypto.randomUUID()
    await queryDB(
      `INSERT INTO posts (id, title, description, image_url, location, reward, fixed, user_id)
       VALUES ($1, 'Job', 'Job', '', 'Here', 0, false, $2)`,
      [postId, poster.id]
    )
    createdPosts.push(postId)

    sessionUserId = poster.id
    const result = await closeIssueAction(postId, poster.id, kid.username)
    expect(result).toEqual({ success: false, error: `User "${kid.username}" not found` })
    const row = await queryOne<{ fixed: boolean }>('SELECT fixed FROM posts WHERE id = $1', [postId])
    expect(row!.fixed).toBe(false)
  })

  it('a deleted job no longer shows the kid to its poster', async () => {
    const kidParent = await seedUser()
    const kid = await seedKid(kidParent.id)
    const poster = await seedUser()
    await seedAssignedJobWithDeviceFix(poster.id, kid.id, { deleted: true })
    expect(await canSee(poster.id, kid.id)).toBe(false)
  })

  it("an adult fixer is still found by username, as before", async () => {
    const fixerAdult = await seedUser()
    const poster = await seedUser()
    const postId = crypto.randomUUID()
    await queryDB(
      `INSERT INTO posts (id, title, description, image_url, location, reward, fixed, user_id)
       VALUES ($1, 'Job', 'Job', '', 'Here', 0, false, $2)`,
      [postId, poster.id]
    )
    createdPosts.push(postId)
    sessionUserId = poster.id
    const result = await closeIssueAction(postId, poster.id, fixerAdult.username)
    expect(result).toMatchObject({ success: true })
  })
})
