/**
 * Share links for private posts (lib/post-share-link.ts) and the link
 * preview they unlock (app/post/[id]/layout.tsx): a private post's bare URL
 * gets the generic card; with the token, the title and reward only.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const h = vi.hoisted(() => ({ headers: new Map<string, string>() }))
vi.mock('next/headers', () => ({ headers: () => ({ get: (k: string) => h.headers.get(k.toLowerCase()) ?? null }) }))
const previews = vi.hoisted(() => ({ public: null as any, shared: null as any }))
vi.mock('@/lib/post-preview', () => ({
  PREVIEW_BOT_UA: /facebookexternalhit|applebot|twitterbot/i,
  getPublicPostPreview: vi.fn(async () => previews.public),
  getSharedPostPreview: vi.fn(async () => previews.shared),
}))

import { postPreviewToken, verifyPostPreviewToken, postShareUrl, PREVIEW_TOKEN_HEADER } from '@/lib/post-share-link'
import { getSharedPostPreview } from '@/lib/post-preview'
import { generateMetadata } from '@/app/post/[id]/layout'

const POST = '11111111-2222-4333-8444-555555555555'
const OTHER = '11111111-2222-4333-8444-666666666666'

beforeEach(() => {
  process.env.POST_PREVIEW_SECRET = 'test-preview-secret'
  h.headers = new Map([['user-agent', 'facebookexternalhit/1.1']])
  previews.public = null
  previews.shared = { title: 'Clean your room', reward: 5000, fixed: false, underReview: false, place: null, imageUrl: null, fixedImageUrl: null }
})
afterEach(() => { delete process.env.POST_PREVIEW_SECRET })

describe('share tokens', () => {
  it('are per post, 22 url-safe chars, and verify only for that post', async () => {
    const t = (await postPreviewToken(POST))!
    expect(t).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(await verifyPostPreviewToken(POST, t)).toBe(true)
    expect(await verifyPostPreviewToken(OTHER, t)).toBe(false)
    expect(await verifyPostPreviewToken(POST, t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A'))).toBe(false)
    expect(await verifyPostPreviewToken(POST, null)).toBe(false)
  })

  it('depend on the server secret', async () => {
    const t = (await postPreviewToken(POST))!
    process.env.POST_PREVIEW_SECRET = 'another-secret'
    expect(await verifyPostPreviewToken(POST, t)).toBe(false)
  })

  it('the share URL is the canonical www post URL with the token', async () => {
    expect(await postShareUrl(POST)).toBe(`https://www.ganamos.earth/post/${POST}?p=${await postPreviewToken(POST)}`)
  })
})

describe('link preview metadata', () => {
  it('a private (family / assigned) post without a token: the generic card, no lookup of its details', async () => {
    const m = await generateMetadata({ params: { id: POST } })
    expect(m.openGraph?.title).toBe('Fix issues. Earn bitcoin.')
    expect(JSON.stringify(m)).not.toContain('Clean your room')
    expect(vi.mocked(getSharedPostPreview)).not.toHaveBeenCalled()
    expect((m.openGraph as any).images[0].url).toBe(`http://localhost:3457/api/og/post/${POST}`)
  })

  it('a forged or other-post token: still generic', async () => {
    h.headers.set(PREVIEW_TOKEN_HEADER, (await postPreviewToken(OTHER))!)
    const m = await generateMetadata({ params: { id: POST } })
    expect(m.openGraph?.title).toBe('Fix issues. Earn bitcoin.')
    expect(vi.mocked(getSharedPostPreview)).not.toHaveBeenCalled()
  })

  it('with a valid token: the title and reward only, and the image carries the token', async () => {
    const token = (await postPreviewToken(POST))!
    h.headers.set(PREVIEW_TOKEN_HEADER, token)
    const m = await generateMetadata({ params: { id: POST } })
    expect(m.openGraph?.title).toBe('Clean your room')
    expect(m.openGraph?.description).toBe('A job on Ganamos for 5,000 sats.')
    expect((m.openGraph as any).images[0].url).toBe(`http://localhost:3457/api/og/post/${POST}?p=${token}`)
    // canonical stays the bare post URL
    expect((m.openGraph as any).url).toBe(`http://localhost:3457/post/${POST}`)
  })
})
