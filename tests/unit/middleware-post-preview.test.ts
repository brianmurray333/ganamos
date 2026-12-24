/**
 * The middleware hands a post share link's ?p= token to the post layout as a
 * request header (lib/post-share-link.ts), and never passes on one a client
 * sent itself.
 */
import { describe, it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createMiddlewareClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }),
}))

import { middleware } from '@/middleware'
import { PREVIEW_TOKEN_HEADER } from '@/lib/post-share-link'

const ID = '11111111-2222-4333-8444-555555555555'
const TOKEN = 'abcdefghijklmnopqrstuv'
const forwarded = (res: Response) => res.headers.get(`x-middleware-request-${PREVIEW_TOKEN_HEADER}`)

describe('post share-link token', () => {
  it('copies a well-formed ?p= into the request header', async () => {
    const res = await middleware(new NextRequest(`https://www.ganamos.earth/post/${ID}?p=${TOKEN}`, { headers: { host: 'www.ganamos.earth' } }))
    expect(forwarded(res)).toBe(TOKEN)
  })

  it('drops a client-sent header and malformed tokens', async () => {
    const spoofed = await middleware(new NextRequest(`https://www.ganamos.earth/post/${ID}`, {
      headers: { host: 'www.ganamos.earth', [PREVIEW_TOKEN_HEADER]: TOKEN },
    }))
    expect(forwarded(spoofed)).toBeNull()
    const bad = await middleware(new NextRequest(`https://www.ganamos.earth/post/${ID}?p=../../x`, { headers: { host: 'www.ganamos.earth' } }))
    expect(forwarded(bad)).toBeNull()
  })
})
