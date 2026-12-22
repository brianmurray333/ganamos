/**
 * @vitest-environment jsdom
 *
 * /pet/CODE (the QR code on an unpaired pet): signed in, it opens pet setup
 * on the profile. A parent viewing as a kid is switched back to themselves
 * first, and that kid comes along to be picked.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

const replace = vi.hoisted(() => vi.fn())
const auth = vi.hoisted(() => ({ current: {} as any }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  useParams: () => ({ code: 'ab12cd' }),
}))
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth.current }))

import PetCodePage from '@/app/pet/[code]/page'

const KID = '11111111-2222-3333-4444-555555555555'

let posted: Array<{ url: string; body: any }> = []
beforeEach(() => {
  replace.mockReset()
  posted = []
  global.fetch = vi.fn(async (url: any, init?: any) => {
    posted.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null })
    return { ok: true, json: async () => ({ ok: true }) } as any
  }) as any
})

describe('/pet/CODE', () => {
  it('opens pet setup with the code', async () => {
    auth.current = { user: { id: 'parent' }, sessionLoaded: true, accountResolved: true, activeUserId: null, resetToMainAccount: vi.fn() }
    render(<PetCodePage />)
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/profile?sheet=pet-setup&code=AB12CD'))
    expect(auth.current.resetToMainAccount).not.toHaveBeenCalled()
    // The pet is told setup started, so it shows the egg
    expect(posted).toEqual([{ url: '/api/device/scanned', body: { code: 'AB12CD' } }])
  })

  it('switches a parent viewing as a kid back first, and brings the kid along', async () => {
    const order: string[] = []
    const resetToMainAccount = vi.fn(async () => { order.push('reset') })
    replace.mockImplementation(() => order.push('replace'))
    auth.current = { user: { id: 'parent' }, sessionLoaded: true, accountResolved: true, activeUserId: KID, resetToMainAccount }
    render(<PetCodePage />)
    await waitFor(() => expect(replace).toHaveBeenCalledWith(`/profile?sheet=pet-setup&code=AB12CD&for=${KID}`))
    expect(order).toEqual(['reset', 'replace'])
  })

  it('waits until a stored "viewing as" account is checked', async () => {
    auth.current = { user: { id: 'parent' }, sessionLoaded: true, accountResolved: false, activeUserId: KID, resetToMainAccount: vi.fn() }
    render(<PetCodePage />)
    await new Promise((r) => setTimeout(r, 20))
    expect(replace).not.toHaveBeenCalled()
  })

  it('signed out, leads with Sign in (so families don\'t make a second account) and comes back here', () => {
    auth.current = { user: null, sessionLoaded: true, accountResolved: true, activeUserId: null, resetToMainAccount: vi.fn() }
    render(<PetCodePage />)
    const links = screen.getAllByRole('link')
    expect(links.map((a) => a.textContent)).toEqual(['Sign in', 'Create account'])
    expect(links[0]).toHaveAttribute('href', '/auth/login?redirect=%2Fpet%2FAB12CD')
    expect(links[1]).toHaveAttribute('href', '/auth/register?redirect=%2Fpet%2FAB12CD')
    expect(screen.getByText(/sign in here with the same account/i)).toBeInTheDocument()
    expect(replace).not.toHaveBeenCalled()
  })
})
