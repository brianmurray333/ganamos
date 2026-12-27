/**
 * A kid account's post is never sent to Nostr or the Sphinx community; an
 * adult's public post still is. The publish routes decide from the stored
 * post (lib/public-broadcast.ts), whatever the request body says.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { FakeDb } from '../helpers/fake-supabase'

let db: FakeDb
vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: () => db.client(),
}))

import { POST as NOSTR_POST } from '@/app/api/nostr/publish-post/route'
import { POST as SPHINX_POST } from '@/app/api/sphinx/publish-post/route'
import * as nostrLib from '@/lib/nostr'
import * as sphinxLib from '@/lib/sphinx'
import { checkPostBroadcastable } from '@/lib/public-broadcast'

const ADULT = 'aaaaaaaa-0000-4000-8000-000000000001'
const KID = 'aaaaaaaa-0000-4000-8000-000000000002'

const post = (id: string, over: Record<string, any> = {}) => ({
  id,
  user_id: ADULT,
  group_id: null,
  assigned_to: null,
  deleted_at: null,
  ...over,
})

const body = (postId: string) => ({
  title: 'Pick up litter',
  description: 'Pick up litter in the park',
  location: 'Park',
  city: 'Town',
  reward: 1000,
  postId,
})

const req = (path: string, postId: string) =>
  new Request(`http://localhost:3457/api/${path}/publish-post`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body(postId)),
  })

describe('publishing posts outside Ganamos', () => {
  let toNostr: any
  let toSphinx: any

  beforeEach(() => {
    db = new FakeDb({
      profiles: [
        { id: ADULT, email: 'parent@example.com' },
        { id: KID, email: 'child-123@ganamos.app' },
      ],
      posts: [
        post('adult-public'),
        post('kid-public', { user_id: KID }),
        post('kid-public-upper', { user_id: KID }),
        post('adult-group', { group_id: 'g1' }),
        post('adult-assigned', { assigned_to: KID }),
        // Sent to people, its assigned_to since cleared (e.g. on expiry)
        post('adult-sent'),
        post('adult-deleted', { deleted_at: '2026-01-01T00:00:00Z' }),
        post('anonymous', { user_id: null }),
        post('orphan', { user_id: 'aaaaaaaa-0000-4000-8000-00000000dead' }),
      ],
      post_assignees: [{ post_id: 'adult-sent', user_id: KID }],
    })
    toNostr = vi.spyOn(nostrLib, 'postToNostr').mockResolvedValue({ success: true, eventId: 'e1', relaysPublished: 1 } as any)
    toSphinx = vi.spyOn(sphinxLib, 'postToSphinx').mockResolvedValue({ success: true } as any)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("publishes an adult's public post to Nostr and Sphinx", async () => {
    const n = await NOSTR_POST(req('nostr', 'adult-public'))
    const s = await SPHINX_POST(req('sphinx', 'adult-public'))
    expect(n.status).toBe(200)
    expect(s.status).toBe(200)
    expect(toNostr).toHaveBeenCalledTimes(1)
    expect(toSphinx).toHaveBeenCalledTimes(1)
  })

  it("never publishes a kid account's post", async () => {
    const n = await NOSTR_POST(req('nostr', 'kid-public'))
    const s = await SPHINX_POST(req('sphinx', 'kid-public'))
    expect(n.status).toBe(403)
    expect(s.status).toBe(403)
    expect((await n.json()).success).toBe(false)
    expect(toNostr).not.toHaveBeenCalled()
    expect(toSphinx).not.toHaveBeenCalled()
  })

  it('matches the kid email case-insensitively', async () => {
    db.row('profiles', KID)!.email = ' Child-123@GANAMOS.APP '
    await NOSTR_POST(req('nostr', 'kid-public-upper'))
    await SPHINX_POST(req('sphinx', 'kid-public-upper'))
    expect(toNostr).not.toHaveBeenCalled()
    expect(toSphinx).not.toHaveBeenCalled()
  })

  it.each(['adult-group', 'adult-assigned', 'adult-sent'])('never publishes a non-public post (%s)', async (id) => {
    expect((await NOSTR_POST(req('nostr', id))).status).toBe(403)
    expect((await SPHINX_POST(req('sphinx', id))).status).toBe(403)
    expect(toNostr).not.toHaveBeenCalled()
    expect(toSphinx).not.toHaveBeenCalled()
  })

  it.each(['adult-deleted', 'no-such-post'])('refuses a deleted or unknown post (%s)', async (id) => {
    expect((await NOSTR_POST(req('nostr', id))).status).toBe(404)
    expect((await SPHINX_POST(req('sphinx', id))).status).toBe(404)
    expect(toNostr).not.toHaveBeenCalled()
    expect(toSphinx).not.toHaveBeenCalled()
  })

  it('still publishes an anonymous public post', async () => {
    expect((await NOSTR_POST(req('nostr', 'anonymous'))).status).toBe(200)
    expect((await SPHINX_POST(req('sphinx', 'anonymous'))).status).toBe(200)
    expect(toNostr).toHaveBeenCalledTimes(1)
    expect(toSphinx).toHaveBeenCalledTimes(1)
  })

  it("fails closed when the poster's profile can't be read", async () => {
    expect(await checkPostBroadcastable('orphan', db.client())).toMatchObject({ allowed: false, reason: 'lookup_failed' })
    const broken = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'boom' } }) }) }) }) }
    expect(await checkPostBroadcastable('adult-public', broken as any)).toMatchObject({ allowed: false, reason: 'lookup_failed' })
    expect(await checkPostBroadcastable(undefined, db.client())).toMatchObject({ allowed: false, reason: 'not_found' })
  })
})
