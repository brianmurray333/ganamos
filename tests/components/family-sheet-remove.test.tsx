/**
 * @vitest-environment jsdom
 *
 * Removing someone from the family sheet: what the confirmation promises
 * comes from the server's removal preview, not from the role shown. A kid
 * whose family role was moved to "parent" still has a kid's account, and
 * removing them deletes it, so the sheet must say so.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ user: { id: 'me' }, activeUserId: null, fetchConnectedAccounts: vi.fn() }),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/components/ui/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
vi.mock('@/components/send-sats-sheet', () => ({ openSendSats: vi.fn(), SATS_SENT_EVENT: 'sats-sent' }))

import { FamilySheet } from '@/components/profile-sheets/family-sheet'

const member = (id: string, name: string, role: 'parent' | 'kid', extra: Record<string, unknown> = {}) => ({
  id, name, username: id, avatarUrl: null, role, isYou: false, isCreator: false, balance: 0, jobs: 0, sats: 0, ...extra,
})

function mockServer(previews: Record<string, { status: number; body: any }>) {
  global.fetch = vi.fn(async (url: any) => {
    const u = String(url)
    if (u.startsWith('/api/family/remove-kid')) {
      const id = new URL(u, 'http://x').searchParams.get('kidId')!
      const p = previews[id]
      return { ok: p.status < 400, status: p.status, json: async () => p.body } as any
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        family: {
          id: 'fam', isAdmin: true, inviteCode: null, pending: [], activity: [],
          gameTime: { limitMinutes: null, day: null, kids: {} },
          members: [member('me', 'Pat Lee', 'parent', { isYou: true, isCreator: true }), member('toots', 'Toots', 'parent'), member('sam', 'Sam Lee', 'parent')],
        },
      }),
    } as any
  }) as any
}

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as any
})

async function openRemove(name: string) {
  fireEvent.click(await screen.findByText(name))
  fireEvent.click(await screen.findByRole('button', { name: 'Remove from family' }))
}

describe('FamilySheet: removing someone', () => {
  it('a kid shown among the parents still gets the account-deletion confirmation', async () => {
    mockServer({
      toots: { status: 200, body: { success: true, preview: { kind: 'managed', kidName: 'Toots', balance: 2400, openJobs: 0, petName: null, blocker: null } } },
    })
    render(<FamilySheet open onOpenChange={vi.fn()} onAddKid={vi.fn()} />)
    await openRemove('Toots')

    expect(await screen.findByText('Removing Toots deletes their account.')).toBeInTheDocument()
    expect(screen.getByText("Toots's 2,400 sats will go to you.")).toBeInTheDocument()
    expect(screen.queryByText(/You can add them again/)).toBeNull()
    expect(screen.getByRole('button', { name: "Delete Toots's account" })).toBeEnabled()
  })

  it('an adult just leaves the family', async () => {
    mockServer({ sam: { status: 403, body: { success: false, error: 'Only a parent of this kid can remove them' } } })
    render(<FamilySheet open onOpenChange={vi.fn()} onAddKid={vi.fn()} />)
    await openRemove('Sam Lee')

    expect(await screen.findByText('Sam leaves the family. You can add them again with the family link.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove Sam' })).toBeEnabled()
  })

  it("can't be confirmed while a withdrawal of theirs is in flight", async () => {
    mockServer({
      toots: { status: 200, body: { success: true, preview: { kind: 'managed', kidName: 'Toots', balance: 10, openJobs: 0, petName: null, blocker: 'payout_in_flight' } } },
    })
    render(<FamilySheet open onOpenChange={vi.fn()} onAddKid={vi.fn()} />)
    await openRemove('Toots')

    await waitFor(() => expect(screen.getByText(/withdrawal that hasn't finished/)).toBeInTheDocument())
    expect(screen.getByRole('button', { name: "Delete Toots's account" })).toBeDisabled()
  })
})
