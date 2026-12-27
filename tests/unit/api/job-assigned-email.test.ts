/**
 * POST /api/email/job-assigned: only the signed-in poster (or their linked
 * parent, posting as them) can trigger it, only for one of the job's
 * assignees, and only right after posting.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { FakeDb } from '../../helpers/fake-supabase'

let db: FakeDb
const auth = vi.hoisted(() => ({ userId: null as string | null }))
vi.mock('@/lib/supabase', () => ({ createServerSupabaseClient: () => db.client() }))
vi.mock('next/headers', () => ({ cookies: vi.fn(() => ({})) }))
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createRouteHandlerClient: () => ({
    auth: { getUser: async () => ({ data: { user: auth.userId ? { id: auth.userId } : null }, error: null }) },
  }),
}))

import { POST } from '@/app/api/email/job-assigned/route'

const POSTER = 'aaaaaaaa-0000-4000-8000-000000000001'
const PARENT = 'aaaaaaaa-0000-4000-8000-000000000002'
const A = 'aaaaaaaa-0000-4000-8000-000000000003'
const B = 'aaaaaaaa-0000-4000-8000-000000000004'
const OTHER = 'aaaaaaaa-0000-4000-8000-000000000005'

const send = (body: Record<string, unknown>) =>
  POST(new Request('http://localhost/api/email/job-assigned', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => {
  delete process.env.RESEND_API_KEY // stop before sending: "not configured" means every check passed
  auth.userId = POSTER
  db = new FakeDb({
    posts: [
      { id: 'job', user_id: POSTER, assigned_to: A, title: 'Rake', description: 'Rake', reward: 100, created_at: new Date().toISOString(), deleted_at: null },
      { id: 'old', user_id: POSTER, assigned_to: A, title: 'Rake', description: 'Rake', reward: 100, created_at: '2026-01-01T00:00:00Z', deleted_at: null },
    ],
    post_assignees: [
      { post_id: 'job', user_id: A },
      { post_id: 'job', user_id: B },
    ],
    profiles: [
      { id: POSTER, email: 'poster@example.com', name: 'Poster', status: 'active' },
      { id: PARENT, email: 'parent@example.com', name: 'Parent', status: 'active' },
      { id: A, email: 'a@example.com', name: 'A', status: 'active' },
      { id: B, email: 'b@example.com', name: 'B', status: 'active' },
      { id: OTHER, email: 'o@example.com', name: 'O', status: 'active' },
    ],
    connected_accounts: [{ primary_user_id: PARENT, connected_user_id: POSTER }],
  })
})

describe('job-assigned email', () => {
  it('the poster can notify each assignee, including ones only in post_assignees', async () => {
    for (const id of [A, B]) {
      const res = await send({ postId: 'job', assignedToUserId: id, assignerUserId: POSTER })
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ success: true, message: 'Email service not configured' })
    }
  })

  it('a linked parent posting as the poster can too', async () => {
    auth.userId = PARENT
    expect((await send({ postId: 'job', assignedToUserId: B, assignerUserId: POSTER })).status).toBe(200)
  })

  it('refuses a signed-out caller', async () => {
    auth.userId = null
    expect((await send({ postId: 'job', assignedToUserId: A, assignerUserId: POSTER })).status).toBe(401)
  })

  it('refuses anyone but the poster, even claiming to be them', async () => {
    auth.userId = OTHER
    expect((await send({ postId: 'job', assignedToUserId: A, assignerUserId: POSTER })).status).toBe(403)
  })

  it('refuses a recipient who is not an assignee', async () => {
    expect((await send({ postId: 'job', assignedToUserId: OTHER, assignerUserId: POSTER })).status).toBe(400)
  })

  it('refuses a job that was not just posted', async () => {
    expect((await send({ postId: 'old', assignedToUserId: A, assignerUserId: POSTER })).status).toBe(400)
  })
})
