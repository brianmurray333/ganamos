/**
 * @vitest-environment jsdom
 *
 * Pet setup opened from the QR code on the pet's screen (/pet/CODE): the
 * code is filled in, the parent says who the pet is for, and the pet pairs
 * to that account without anyone typing the code.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const auth = vi.hoisted(() => ({
  current: {
    user: { id: 'parent-1' },
    activeUserId: null as string | null,
    accountResolved: true,
    connectedAccounts: [] as any[],
    fetchConnectedAccounts: () => Promise.resolve(),
  },
}))
const push = vi.hoisted(() => vi.fn())
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth.current }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: vi.fn() }) }))
vi.mock('@/components/ui/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
vi.mock('@/app/actions/lightning-actions', () => ({ createDepositInvoice: vi.fn(), checkDepositStatus: vi.fn() }))
vi.mock('@/app/actions/post-actions', () => ({ checkPostSafetyCapsAction: vi.fn(), createPostWithRewardAction: vi.fn() }))

import { PetSetupSheet } from '@/components/pet-setup-sheet'

let calls: Array<{ url: string; body: any }>
function mockFetch(responses: Record<string, { status?: number; body: any }>) {
  calls = []
  global.fetch = vi.fn(async (url: any, init?: any) => {
    const u = String(url)
    calls.push({ url: u, body: init?.body ? JSON.parse(init.body) : null })
    const key = Object.keys(responses).find((k) => u.includes(k))
    const r = key ? responses[key] : { body: {} }
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.body } as any
  }) as any
}

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as any
  push.mockReset()
  auth.current.activeUserId = null
  auth.current.connectedAccounts = []
})

const clickButton = (name: RegExp | string) => fireEvent.click(screen.getByRole('button', { name }))

async function nameAndHatch(name: string) {
  clickButton('Continue') // choose: keep the cat
  fireEvent.change(await screen.findByLabelText('Pet name'), { target: { value: name } })
  clickButton(`Hatch ${name}`)
}

describe('PetSetupSheet from the pet QR code', () => {
  it('makes a new kid by first name and pairs the pet to them', async () => {
    mockFetch({
      '/api/child-account': { body: { profile: { id: 'kid-9', name: 'Brynn' } } },
      '/api/device/register': { body: { success: true, message: 'ok' } },
    })
    const onPaired = vi.fn()
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="ab12cd" onPaired={onPaired} />)

    expect(screen.getByText("Who's this pet for?")).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: /My kid/ }))
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText("Your kid's first name"), { target: { value: 'Brynn' } })
    clickButton('Continue')
    await nameAndHatch('Mochi')

    await screen.findByText(/Mochi is hatching on Brynn's pet!/)
    expect(calls.map((c) => c.url)).toEqual(['/api/child-account', '/api/device/register'])
    expect(calls[1].body).toMatchObject({ deviceCode: 'AB12CD', petName: 'Mochi', petType: 'cat', targetUserId: 'kid-9' })
    expect(onPaired).toHaveBeenCalled()

    clickButton(/Give Brynn a job/)
    expect(await screen.findByText('Their first job')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Make your bed' })).toBeInTheDocument()
  })

  it('pairs to a kid already in the family without making another', async () => {
    auth.current.connectedAccounts = [{ id: 'kid-2', name: 'Marlowe Murray', username: 'marlowe' }]
    mockFetch({ '/api/device/register': { body: { success: true } } })
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)

    fireEvent.click(screen.getByRole('radio', { name: /Marlowe/ }))
    clickButton('Continue')
    await nameAndHatch('Pip')

    await screen.findByText(/Pip is hatching on Marlowe's pet!/)
    expect(calls.map((c) => c.url)).toEqual(['/api/device/register'])
    expect(calls[0].body.targetUserId).toBe('kid-2')
  })

  it('"Me" pairs to the parent and closes', async () => {
    mockFetch({ '/api/device/register': { body: { success: true } } })
    const onOpenChange = vi.fn()
    render(<PetSetupSheet open onOpenChange={onOpenChange} pairCode="AB12CD" onPaired={vi.fn()} />)

    clickButton('Continue') // "Me" is picked to start with
    await nameAndHatch('Rex')

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(calls[0].body.targetUserId).toBe('parent-1')
  })

  it('viewing as a kid skips the question and pairs to that kid', async () => {
    auth.current.activeUserId = 'kid-3'
    mockFetch({ '/api/device/register': { body: { success: true } } })
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)

    expect(screen.queryByText("Who's this pet for?")).toBeNull()
    await nameAndHatch('Bo')
    await waitFor(() => expect(calls.length).toBe(1))
    expect(calls[0].body.targetUserId).toBe('kid-3')
  })
})
