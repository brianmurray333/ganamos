/**
 * @vitest-environment jsdom
 *
 * The "Send to" dialog: the quick row has your kids, then the family's other
 * parents (public fields only), and picking a search result goes straight on
 * to the amount, like a quick avatar does.
 */
import React from 'react'
import { it, expect, vi, beforeEach } from 'vitest'
import { render, screen, act, fireEvent } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), back: vi.fn() }) }))
vi.mock('next/image', () => ({ default: (p: any) => <img alt={p.alt} /> }))
vi.mock('jsqr', () => ({ default: vi.fn() }))
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
const db = vi.hoisted(() => ({
  publicProfiles: [] as any[],
  searchResults: [] as any[],
  selects: [] as string[],
}))
vi.mock('@/lib/supabase', () => {
  const client = {
    rpc: vi.fn(),
    from: () => ({
      select: (cols: string) => {
        db.selects.push(cols)
        const q: any = {
          in: async (_c: string, ids: string[]) => ({ data: db.publicProfiles.filter((p) => ids.includes(p.id)), error: null }),
          ilike: () => q,
          eq: () => q,
          limit: async () => ({ data: db.searchResults, error: null }),
          single: async () => ({ data: null, error: { message: 'none' } }),
        }
        return q
      },
    }),
  }
  return { createBrowserSupabaseClient: () => client }
})
const auth = vi.hoisted(() => ({ value: {} as any }))
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth.value }))

import { SendSatsFlow } from '@/components/send-sats-flow'
import { PUBLIC_PROFILE_COLUMNS } from '@/lib/my-profiles'

let roles: any[] = []
beforeEach(() => {
  window.scrollTo = vi.fn() as any
  db.publicProfiles = [{ id: 'cp', name: 'Pat Parent', username: 'pat', avatar_url: null }]
  db.searchResults = []
  db.selects = []
  roles = [
    { id: 'me', role: 'parent' },
    { id: 'cp', role: 'parent' },
    { id: 'k1', role: 'kid' },
  ]
  auth.value = {
    user: { id: 'me' },
    profile: { id: 'me', name: 'Me Myself', balance: 10000 },
    connectedAccounts: [{ id: 'k1', name: 'Kid One', username: 'kid1', avatar_url: null, balance: 5 }],
    mainAccountProfile: { id: 'me', name: 'Me Myself', username: 'me' },
    activeUserId: null,
    isConnectedAccount: false,
    accountResolved: true,
    loading: false,
    refreshProfile: vi.fn(),
  }
  global.fetch = vi.fn(async (url: any) => ({
    ok: true,
    json: async () =>
      String(url).includes('/api/family') ? { family: { members: roles } } : { success: true, price: 50000 },
  })) as any
})
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
const quickRow = () => screen.getAllByTitle(/^Send to /).map((b) => b.getAttribute('title'))

it('quick row: kids first, then co-parents, from public fields only', async () => {
  render(<SendSatsFlow variant="sheet" onClose={vi.fn()} onSent={vi.fn()} />)
  await settle()
  fireEvent.click(screen.getByLabelText('Choose who to send to'))
  await settle()
  expect(quickRow()).toEqual(['Send to Kid One', 'Send to Pat Parent'])
  expect(db.selects).toEqual([PUBLIC_PROFILE_COLUMNS])
  expect((global.fetch as any).mock.calls.map((c: any[]) => String(c[0]))).toContain('/api/family?only=roles')
})

it('quick row viewing as a kid is unchanged: the parent, then the accounts, no lookup', async () => {
  auth.value = { ...auth.value, activeUserId: 'k1', isConnectedAccount: true, profile: { id: 'k1', name: 'Kid One', balance: 5 } }
  auth.value.connectedAccounts = [{ id: 'k2', name: 'Sib Ling', username: 'sib', avatar_url: null }]
  render(<SendSatsFlow variant="sheet" onClose={vi.fn()} onSent={vi.fn()} />)
  await settle()
  fireEvent.click(screen.getByLabelText('Choose who to send to'))
  await settle()
  expect(quickRow()).toEqual(['Send to Me Myself', 'Send to Sib Ling'])
  expect(db.selects).toEqual([])
})

it('a co-parent who is also linked shows once', async () => {
  auth.value.connectedAccounts = [...auth.value.connectedAccounts, { id: 'cp', name: 'Pat Parent', username: 'pat', avatar_url: null }]
  render(<SendSatsFlow variant="sheet" onClose={vi.fn()} onSent={vi.fn()} />)
  await settle()
  fireEvent.click(screen.getByLabelText('Choose who to send to'))
  await settle()
  expect(quickRow()).toEqual(['Send to Kid One', 'Send to Pat Parent'])
})

async function search(text: string) {
  vi.useFakeTimers()
  try {
    fireEvent.change(screen.getByPlaceholderText('Lightning invoice or @username'), { target: { value: text } })
    await act(async () => { await vi.advanceTimersByTimeAsync(350) })
  } finally {
    vi.useRealTimers()
  }
  await settle()
}

it('tapping a search result goes straight to the amount', async () => {
  db.searchResults = [{ id: 'u1', name: 'Sam Someone', username: 'samsome', avatar_url: null }]
  render(<SendSatsFlow variant="sheet" onClose={vi.fn()} onSent={vi.fn()} />)
  await settle()
  fireEvent.click(screen.getByLabelText('Choose who to send to'))
  await search('sam')
  fireEvent.click(screen.getByText('@samsome'))
  await settle()
  // The dialog closed; the recipient is set
  expect(screen.queryByPlaceholderText('Lightning invoice or @username')).toBeNull()
  expect(screen.getByText('@samsome')).toBeInTheDocument()
})

it('Enter in the box picks the only result and goes on', async () => {
  db.searchResults = [{ id: 'u1', name: 'Sam Someone', username: 'samsome', avatar_url: null }]
  render(<SendSatsFlow variant="sheet" onClose={vi.fn()} onSent={vi.fn()} />)
  await settle()
  fireEvent.click(screen.getByLabelText('Choose who to send to'))
  await search('sam')
  fireEvent.keyDown(screen.getByPlaceholderText('Lightning invoice or @username'), { key: 'Enter' })
  await settle()
  expect(screen.queryByPlaceholderText('Lightning invoice or @username')).toBeNull()
  expect(screen.getByText('@samsome')).toBeInTheDocument()
})

it('Continue stays for a username typed in full', async () => {
  db.searchResults = [
    { id: 'u1', name: 'Sam Someone', username: 'samsome', avatar_url: null },
    { id: 'u2', name: 'Sam Other', username: 'samsomebody', avatar_url: null },
  ]
  render(<SendSatsFlow variant="sheet" onClose={vi.fn()} onSent={vi.fn()} />)
  await settle()
  fireEvent.click(screen.getByLabelText('Choose who to send to'))
  await search('@samsome')
  const cont = screen.getByRole('button', { name: 'Continue' })
  expect(cont).not.toBeDisabled()
  fireEvent.click(cont)
  await settle()
  expect(screen.queryByPlaceholderText('Lightning invoice or @username')).toBeNull()
  expect(screen.getByText('@samsome')).toBeInTheDocument()
})

it('Enter never picks a result left over from an earlier query', async () => {
  db.searchResults = [{ id: 'u1', name: 'Sam Someone', username: 'samsome', avatar_url: null }]
  render(<SendSatsFlow variant="sheet" onClose={vi.fn()} onSent={vi.fn()} />)
  await settle()
  fireEvent.click(screen.getByLabelText('Choose who to send to'))
  await search('sam')
  // Replace the query and press Enter before the new search has run
  const box = screen.getByPlaceholderText('Lightning invoice or @username')
  fireEvent.change(box, { target: { value: 'pat' } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await settle()
  // Still choosing: nobody was picked
  expect(screen.getByPlaceholderText('Lightning invoice or @username')).toBeInTheDocument()
})

it('co-parents load again if the dialog closed before the first lookup finished', async () => {
  let release: (v: any) => void = () => {}
  let first = true
  global.fetch = vi.fn((url: any) => {
    if (String(url).includes('/api/family') && first) {
      first = false
      // Never answers before the dialog closes
      return new Promise((r) => { release = r })
    }
    return Promise.resolve({
      ok: true,
      json: async () => (String(url).includes('/api/family') ? { family: { members: roles } } : { success: true, price: 50000 }),
    })
  }) as any
  render(<SendSatsFlow variant="sheet" onClose={vi.fn()} onSent={vi.fn()} />)
  await settle()
  fireEvent.click(screen.getByLabelText('Choose who to send to'))
  await settle()
  fireEvent.click(screen.getAllByLabelText('Close').at(-1)!)
  await settle()
  release({ ok: true, json: async () => ({ family: { members: roles } }) })
  await settle()
  fireEvent.click(screen.getByLabelText('Choose who to send to'))
  await settle()
  expect(quickRow()).toEqual(['Send to Kid One', 'Send to Pat Parent'])
})
