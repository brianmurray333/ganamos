import { describe, it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createMiddlewareClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }),
}))

import { middleware } from '@/middleware'

const req = (url: string) => new NextRequest(url, { headers: { host: new URL(url).host } })

describe('middleware on satoshipet.com', () => {
  it('lets the page reach its leaderboard and price APIs', async () => {
    for (const path of ['/api/leaderboard?game=flappy&best=1', '/api/bitcoin-price']) {
      const res = await middleware(req(`https://satoshipet.com${path}`))
      expect(res.headers.get('location')).toBeNull()
      expect(res.headers.get('x-middleware-rewrite')).toBeNull()
    }
  })

  it('still sends other paths (including other APIs) to the landing page', async () => {
    for (const path of ['/wallet', '/api/game/rooms']) {
      const res = await middleware(req(`https://satoshipet.com${path}`))
      expect(res.status).toBe(307)
      expect(new URL(res.headers.get('location')!).pathname).toBe('/')
    }
  })

  it('serves the landing page at the root', async () => {
    const res = await middleware(req('https://satoshipet.com/'))
    expect(res.headers.get('x-middleware-rewrite')).toContain('/satoshi-pet')
  })

  it('serves the leaderboard page at /leaderboard', async () => {
    const res = await middleware(req('https://satoshipet.com/leaderboard'))
    expect(res.headers.get('location')).toBeNull()
    expect(res.headers.get('x-middleware-rewrite')).toContain('/satoshi-pet/leaderboard')
  })

  it('serves the setup guide at /setup', async () => {
    const res = await middleware(req('https://satoshipet.com/setup'))
    expect(res.headers.get('location')).toBeNull()
    expect(res.headers.get('x-middleware-rewrite')).toContain('/satoshi-pet/setup')
  })

  it('sends /leaderboard on other hosts to the page under /satoshi-pet', async () => {
    const res = await middleware(req('https://preview.vercel.app/leaderboard'))
    expect(res.status).toBe(307)
    expect(new URL(res.headers.get('location')!).pathname).toBe('/satoshi-pet/leaderboard')
  })

  it('serves a referral link at /<username> (lower-cased) and lets the page reach the referral leaderboard', async () => {
    for (const [path, user] of [['/kiddo', 'kiddo'], ['/KidDo', 'kiddo'], ['/kid_do-2/', 'kid_do-2']]) {
      const res = await middleware(req(`https://satoshipet.com${path}`))
      expect(res.headers.get('location')).toBeNull()
      expect(res.headers.get('x-middleware-rewrite')).toContain(`/satoshi-pet/r/${user}`)
    }
    const api = await middleware(req('https://satoshipet.com/api/referrals/leaderboard'))
    expect(api.headers.get('x-middleware-rewrite')).toBeNull()
    expect(api.headers.get('location')).toBeNull()
  })

  it('never reads reserved paths or deeper paths as usernames', async () => {
    for (const path of ['/wallet', '/admin', '/api', '/order', '/pet', '/ambassador', '/returns', '/refund', '/kiddo/extra', '/a.b']) {
      const res = await middleware(req(`https://satoshipet.com${path}`))
      expect(res.headers.get('x-middleware-rewrite') ?? '').not.toContain('/satoshi-pet/r/')
    }
  })

  it('serves the policy pages on the store domain, with the store layout', async () => {
    for (const path of ['/shipping', '/contact', '/privacy', '/terms']) {
      const res = await middleware(req(`https://satoshipet.com${path}`))
      expect(res.headers.get('location')).toBeNull()
      expect(new URL(res.headers.get('x-middleware-rewrite')!).pathname).toBe(`/satoshi-pet${path}`)
    }
  })

  it('serves the policy pages as-is on www.ganamos.earth', async () => {
    for (const path of ['/shipping', '/contact', '/privacy', '/terms']) {
      const res = await middleware(req(`https://www.ganamos.earth${path}`))
      expect(res.headers.get('location')).toBeNull()
      expect(res.headers.get('x-middleware-rewrite')).toBeNull()
    }
  })

  it('sends ganamos.earth policy pages to www (same path)', async () => {
    const res = await middleware(req('https://ganamos.earth/shipping'))
    expect(res.status).toBe(301)
    expect(new URL(res.headers.get('location')!).toString()).toBe('https://www.ganamos.earth/shipping')
  })

  it('sends old /refunds links to the returns section of the shipping page, on both domains', async () => {
    for (const host of ['satoshipet.com', 'www.ganamos.earth']) {
      const res = await middleware(req(`https://${host}/refunds`))
      expect(res.status).toBe(307)
      expect(res.headers.get('location')).toBe(`https://${host}/shipping#returns`)
    }
  })
})
