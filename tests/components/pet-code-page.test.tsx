/**
 * @vitest-environment jsdom
 *
 * /pet/CODE (the QR code on an unpaired pet): signed in, pet setup opens
 * right there with the code (no hop to /profile, where the code could be
 * lost). A parent viewing as a kid is switched back to themselves first,
 * and that kid comes along to be picked. Closing setup goes to the profile.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

const replace = vi.hoisted(() => vi.fn())
const prefetch = vi.hoisted(() => vi.fn())
const auth = vi.hoisted(() => ({ current: {} as any }))
const sheet = vi.hoisted(() => ({ props: null as any }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, prefetch }),
  useParams: () => ({ code: 'ab12cd' }),
}))
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth.current }))
vi.mock('@/components/pet-setup-sheet', () => ({
  PetSetupSheet: (props: any) => {
    sheet.props = props
    return props.open ? (
      <div role="dialog" aria-label="Pet setup">
        code={props.pairCode} for={props.forUserId ?? ''}
        <button onClick={() => props.onOpenChange(false)}>Close</button>
      </div>
    ) : null
  },
}))

import PetCodePage from '@/app/pet/[code]/page'

const KID = '11111111-2222-3333-4444-555555555555'

beforeEach(() => {
  replace.mockReset()
  prefetch.mockReset()
  sheet.props = null
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) })) as any
})

describe('/pet/CODE', () => {
  it('opens pet setup right here with the code, without going through /profile', async () => {
    auth.current = { user: { id: 'parent' }, sessionLoaded: true, accountResolved: true, activeUserId: null, resetToMainAccount: vi.fn() }
    render(<PetCodePage />)
    expect(await screen.findByRole('dialog', { name: 'Pet setup' })).toHaveTextContent('code=AB12CD')
    expect(replace).not.toHaveBeenCalled()
    expect(auth.current.resetToMainAccount).not.toHaveBeenCalled()
    // Nothing waited on first: the open setup tells the pet itself
    expect(global.fetch).not.toHaveBeenCalled()
    // Closing goes to the profile (loaded ahead)
    expect(prefetch).toHaveBeenCalledWith('/profile')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(replace).toHaveBeenCalledWith('/profile')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('switches a parent viewing as a kid back first, and starts on that kid', async () => {
    const order: string[] = []
    const resetToMainAccount = vi.fn(async () => { order.push('reset') })
    auth.current = { user: { id: 'parent' }, sessionLoaded: true, accountResolved: true, activeUserId: KID, resetToMainAccount }
    render(<PetCodePage />)
    expect(await screen.findByRole('dialog')).toHaveTextContent(`for=${KID}`)
    expect(order).toEqual(['reset'])
  })

  it('waits until a stored "viewing as" account is checked, showing a spinner, never a blank page', async () => {
    auth.current = { user: { id: 'parent' }, sessionLoaded: true, accountResolved: false, activeUserId: KID, resetToMainAccount: vi.fn() }
    const { container } = render(<PetCodePage />)
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
  })

  it('shows a spinner while the session loads', () => {
    auth.current = { user: null, sessionLoaded: false, accountResolved: false, activeUserId: null, resetToMainAccount: vi.fn() }
    const { container } = render(<PetCodePage />)
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('a bad code still opens setup, just without a code', async () => {
    vi.resetModules()
    vi.doMock('next/navigation', () => ({ useRouter: () => ({ replace, prefetch }), useParams: () => ({ code: 'ab1' }) }))
    const { default: Page } = await import('@/app/pet/[code]/page')
    auth.current = { user: { id: 'parent' }, sessionLoaded: true, accountResolved: true, activeUserId: null, resetToMainAccount: vi.fn() }
    render(<Page />)
    await screen.findByRole('dialog')
    expect(sheet.props.pairCode).toBeUndefined()
    vi.doUnmock('next/navigation')
  })

  it('signed out, offers Create account and "Have a Ganamos account? Sign in", both coming back here', () => {
    auth.current = { user: null, sessionLoaded: true, accountResolved: true, activeUserId: null, resetToMainAccount: vi.fn() }
    render(<PetCodePage />)
    const links = screen.getAllByRole('link')
    expect(links.map((a) => a.textContent)).toEqual(['Create account', 'Sign in'])
    expect(links[0]).toHaveAttribute('href', '/auth/register?redirect=%2Fpet%2FAB12CD')
    expect(links[1]).toHaveAttribute('href', '/auth/login?redirect=%2Fpet%2FAB12CD')
    expect(screen.getByText(/have a ganamos account\?/i)).toBeInTheDocument()
    expect(replace).not.toHaveBeenCalled()
  })
})
