/**
 * @vitest-environment jsdom
 */
/**
 * components/profile-sheets/group-sheet.tsx: while an admin has the Members
 * tab open, requests to join show up by themselves (every PENDING_POLL_MS,
 * and on focus), only the pending query runs again, and it all stops when
 * the sheet closes. Review on a join-request toast reloads it in place.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, cleanup } from '@testing-library/react'

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ user: { id: 'brian' }, activeUserId: null, isConnectedAccount: false }),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/components/ui/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
vi.mock('@/components/send-sats-sheet', () => ({ openSendSats: vi.fn(), SATS_SENT_EVENT: 'sats-sent' }))

type Query = { table: string; filters: Record<string, unknown> }
const queries: Query[] = []
let role = 'admin'
let pendingRows: any[] = []

function builder(table: string) {
  const q: Query = { table, filters: {} }
  queries.push(q)
  const result = () => {
    if (table === 'groups') {
      return { data: { id: 'g1', name: 'MurHejna', description: null, invite_code: 'AbCdEf1234', group_code: 'K7QZ', created_by: 'brian', kind: 'group' }, error: null }
    }
    if (table === 'posts') return { data: [], error: null }
    if (q.filters.user_id === 'brian') return { data: { role, status: 'approved' }, error: null }
    if (q.filters.status === 'approved') {
      return { data: [{ id: 'm1', user_id: 'brian', role: 'admin', profile: { name: 'Brian Murray', username: 'brian', avatar_url: null } }], error: null }
    }
    if (q.filters.status === 'pending') return { data: pendingRows, error: null }
    return { data: null, error: null }
  }
  const b: any = {
    select: () => b,
    eq: (k: string, v: unknown) => ((q.filters[k] = v), b),
    is: () => b,
    order: () => b,
    limit: () => b,
    maybeSingle: async () => result(),
    then: (ok: any, bad: any) => Promise.resolve(result()).then(ok, bad),
  }
  return b
}
vi.mock('@/lib/supabase', () => ({ createBrowserSupabaseClient: () => ({ from: (t: string) => builder(t) }) }))

import { GroupSheet, PENDING_POLL_MS } from '@/components/profile-sheets/group-sheet'
import { OPEN_JOIN_REQUESTS_EVENT } from '@/lib/join-request-link'

const ben = { id: 'p1', user_id: 'ben', role: 'member', profile: { name: 'Ben Hejna', username: 'ben', avatar_url: null } }
const pendingQueries = () => queries.filter((q) => q.table === 'group_members' && q.filters.status === 'pending').length
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })

beforeEach(() => {
  vi.useFakeTimers()
  queries.length = 0
  role = 'admin'
  pendingRows = []
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as any
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('GroupSheet: requests to join stay current', () => {
  it('a request made while Members is open shows up within a poll', async () => {
    render(<GroupSheet open onOpenChange={vi.fn()} groupId="g1" />)
    await flush()
    expect(screen.queryByText('Wants to join')).toBeNull()

    pendingRows = [ben]
    const before = queries.length
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_POLL_MS) })
    expect(screen.getByText('Ben Hejna')).toBeTruthy()
    expect(screen.getByText('Wants to join')).toBeTruthy()
    // Only the pending query ran again
    expect(queries.slice(before).every((q) => q.table === 'group_members' && q.filters.status === 'pending')).toBe(true)
  })

  it('checks when the window comes back into focus', async () => {
    render(<GroupSheet open onOpenChange={vi.fn()} groupId="g1" />)
    await flush()
    pendingRows = [ben]
    await act(async () => { window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByText('Ben Hejna')).toBeTruthy()
  })

  it('stops when the sheet closes', async () => {
    const { rerender } = render(<GroupSheet open onOpenChange={vi.fn()} groupId="g1" />)
    await flush()
    rerender(<GroupSheet open={false} onOpenChange={vi.fn()} groupId="g1" />)
    await flush()
    const n = pendingQueries()
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_POLL_MS * 3) })
    expect(pendingQueries()).toBe(n)
  })

  it('a member who isn’t an admin never polls for requests', async () => {
    role = 'member'
    render(<GroupSheet open onOpenChange={vi.fn()} groupId="g1" />)
    await flush()
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_POLL_MS * 3) })
    expect(pendingQueries()).toBe(0)
  })

  it('Review on a toast for this group reloads it with the request', async () => {
    render(<GroupSheet open onOpenChange={vi.fn()} groupId="g1" />)
    await flush()
    pendingRows = [ben]
    await act(async () => {
      window.dispatchEvent(new CustomEvent(OPEN_JOIN_REQUESTS_EVENT, { detail: { groupId: 'g1', family: false } }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByText('Ben Hejna')).toBeTruthy()
  })
})
