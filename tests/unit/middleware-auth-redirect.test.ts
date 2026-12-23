/**
 * Field report: after scanning a pet's QR code, a parent landed on a bare
 * /profile with no pet setup. If the middleware's session check missed (an
 * expired token mid-refresh), /profile?sheet=pet-setup&code=… was sent to
 * sign-in with only "/profile" to come back to, so the sheet was lost.
 * The deep link's query now survives the trip.
 */
import { describe, it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createMiddlewareClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }),
}))

import { middleware } from '@/middleware'
import { safeRedirectPath } from '@/lib/safe-redirect'

const req = (url: string) => new NextRequest(url, { headers: { host: new URL(url).host } })

describe('middleware: signed-out deep links keep their query', () => {
  it('sends /profile?sheet=pet-setup&code=… to sign-in and back with the sheet', async () => {
    const res = await middleware(req('https://www.ganamos.earth/profile?sheet=pet-setup&code=AB12CD'))
    const location = new URL(res.headers.get('location')!)
    expect(location.pathname).toBe('/auth/login')
    const back = location.searchParams.get('redirect')
    expect(back).toBe('/profile?sheet=pet-setup&code=AB12CD')
    // and sign-in follows it, query included
    expect(safeRedirectPath(back)).toBe('/profile?sheet=pet-setup&code=AB12CD')
  })

  it('a plain protected path is unchanged', async () => {
    const res = await middleware(req('https://www.ganamos.earth/wallet'))
    expect(new URL(res.headers.get('location')!).searchParams.get('redirect')).toBe('/wallet')
  })

  it('leaves /pet/CODE alone: no session check, no redirect on www', async () => {
    const res = await middleware(req('https://www.ganamos.earth/pet/AB12CD'))
    expect(res.headers.get('location')).toBeNull()
  })

  it('still moves the bare domain to www (one hop; the pet QR could use www to skip it)', async () => {
    const res = await middleware(req('https://ganamos.earth/pet/AB12CD'))
    expect(res.status).toBe(301)
    expect(res.headers.get('location')).toBe('https://www.ganamos.earth/pet/AB12CD')
  })
})
