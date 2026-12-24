/**
 * @vitest-environment jsdom
 */
/**
 * components/join-request-notices.tsx: "<Name> wants to join <group>" toasts
 * for group admins, polled from /api/group-join-requests. Each request
 * toasts once and is marked seen; Review opens the group's requests.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'

const push = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, prefetch: vi.fn() }) }))

const auth = vi.hoisted(() => ({ current: { user: { id: 'brian' } as any, isConnectedAccount: false, accountResolved: true } as any }))
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth.current }))

const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn() }))
vi.mock('@/components/ui/toast', () => ({ toast }))

import { JoinRequestNotices, JOIN_REQUEST_POLL_MS, joinRequestTitle } from '@/components/join-request-notices'
import { GROUP_MEMBERS_CHANGED_EVENT, OPEN_JOIN_REQUESTS_EVENT } from '@/lib/join-request-link'

let requests: any[]
let posts: any[]
const defaultFetch = async (_url: string, init?: RequestInit) => {
  if (init?.method === 'POST') {
    const body = JSON.parse(String(init.body))
    posts.push(body)
    const ids = new Set(body.ids)
    requests = requests.filter((r) => !ids.has(r.id)) // the server now treats them as seen
    return new Response(JSON.stringify({ success: true }), { status: 200 })
  }
  return new Response(JSON.stringify({ requests }), { status: 200 })
}
const fetchMock = vi.fn(defaultFetch)
const gets = () => fetchMock.mock.calls.filter((c) => !c[1]?.method).length

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
const req = (id: string, groupId: string, groupName: string, requesterName: string, family = false) => ({
  id, groupId, groupName, requesterName, family, createdAt: '2026-12-23T10:00:00Z',
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  fetchMock.mockImplementation(defaultFetch)
  toast.mockClear()
  toast.success.mockClear()
  push.mockClear()
  auth.current = { user: { id: 'brian' }, isConnectedAccount: false, accountResolved: true }
  posts = []
  requests = [req('r1', 'g1', 'MurHejna', 'Ben Hejna')]
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('JoinRequestNotices', () => {
  it('on open: “Ben wants to join MurHejna” with Review, then marks it seen', async () => {
    render(<JoinRequestNotices />)
    await flush()
    expect(toast).toHaveBeenCalledTimes(1)
    expect(toast.mock.calls[0][0]).toBe('Ben wants to join MurHejna')
    const opts = toast.mock.calls[0][1]
    expect(opts.id).toBe('join-request-g1')
    expect(opts.action.label).toBe('Review')
    expect(posts).toEqual([{ ids: ['r1'] }])
  })

  it('Review elsewhere goes to the group’s sheet on the profile', async () => {
    render(<JoinRequestNotices />)
    await flush()
    toast.mock.calls[0][1].action.onClick()
    expect(push).toHaveBeenCalledWith('/profile?group=g1')
  })

  it('Review for a family opens the Family sheet', async () => {
    requests = [req('r2', 'fam', 'Murray family', 'Pat Lee', true)]
    render(<JoinRequestNotices />)
    await flush()
    toast.mock.calls[0][1].action.onClick()
    expect(push).toHaveBeenCalledWith('/profile?sheet=family')
  })

  it('Review on the profile opens the sheet in place', async () => {
    window.history.replaceState(null, '', '/profile')
    const seen: any[] = []
    const on = (e: Event) => seen.push((e as CustomEvent).detail)
    window.addEventListener(OPEN_JOIN_REQUESTS_EVENT, on)
    render(<JoinRequestNotices />)
    await flush()
    toast.mock.calls[0][1].action.onClick()
    window.removeEventListener(OPEN_JOIN_REQUESTS_EVENT, on)
    expect(push).not.toHaveBeenCalled()
    expect(seen).toEqual([{ groupId: 'g1', family: false }])
  })

  it('one toast per group; a new request shows within a poll, a seen one never again', async () => {
    requests = [req('r1', 'g1', 'MurHejna', 'Ben Hejna'), req('r0', 'g1', 'MurHejna', 'Al Two'), req('r3', 'g2', 'Club', 'Cy')]
    render(<JoinRequestNotices />)
    await flush()
    expect(toast.mock.calls.map((c) => c[0])).toEqual(['Ben and 1 more want to join MurHejna', 'Cy wants to join Club'])
    toast.mockClear()
    await act(async () => { await vi.advanceTimersByTimeAsync(JOIN_REQUEST_POLL_MS) })
    expect(toast).not.toHaveBeenCalled()

    requests.push(req('r4', 'g1', 'MurHejna', 'Dee Four'))
    await act(async () => { await vi.advanceTimersByTimeAsync(JOIN_REQUEST_POLL_MS) })
    expect(toast.mock.calls.map((c) => c[0])).toEqual(['Dee wants to join MurHejna'])
  })

  it('doesn’t repeat a request in this session even if marking it seen failed', async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST' ? new Response('{}', { status: 500 }) : new Response(JSON.stringify({ requests }), { status: 200 }),
    )
    render(<JoinRequestNotices />)
    await flush()
    toast.mockClear()
    await act(async () => { window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(0) })
    expect(toast).not.toHaveBeenCalled()
  })

  it('checks again when the app comes back to the foreground', async () => {
    requests = []
    render(<JoinRequestNotices />)
    await flush()
    expect(gets()).toBe(1)
    requests = [req('r5', 'g1', 'MurHejna', 'Ben Hejna')]
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(0) })
    expect(gets()).toBe(2)
    expect(toast).toHaveBeenCalledTimes(1)
  })

  it('does nothing when signed out, before the account is resolved, or while viewing as a kid', async () => {
    auth.current = { user: null, isConnectedAccount: false, accountResolved: true }
    const a = render(<JoinRequestNotices />)
    await flush()
    a.unmount()
    auth.current = { user: { id: 'brian' }, isConnectedAccount: false, accountResolved: false }
    const b = render(<JoinRequestNotices />)
    await flush()
    b.unmount()
    auth.current = { user: { id: 'brian' }, isConnectedAccount: true, accountResolved: true }
    render(<JoinRequestNotices />)
    await act(async () => { await vi.advanceTimersByTimeAsync(JOIN_REQUEST_POLL_MS * 2) })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
  })

  it('a check under way when he switches to viewing as a kid shows and marks nothing', async () => {
    let release!: () => void
    fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => {
      release = () => r(new Response(JSON.stringify({ requests }), { status: 200 }))
    }))
    const { rerender } = render(<JoinRequestNotices />)
    await flush()
    auth.current = { user: { id: 'brian' }, isConnectedAccount: true, accountResolved: true }
    rerender(<JoinRequestNotices />)
    release()
    await flush()
    expect(toast).not.toHaveBeenCalled()
    expect(posts).toHaveLength(0)
  })

  it('ignores a failed check', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('{}', { status: 500 }))
    render(<JoinRequestNotices />)
    await flush()
    expect(toast).not.toHaveBeenCalled()
  })

  it('marks a big backlog seen 20 at a time', async () => {
    requests = Array.from({ length: 45 }, (_, i) => req(`x${i}`, 'g1', 'MurHejna', 'Ben'))
    render(<JoinRequestNotices />)
    await flush()
    expect(toast).toHaveBeenCalledTimes(1)
    expect(posts.map((p) => p.ids.length)).toEqual([20, 20, 5])
  })
})

describe('someone joined', () => {
  it('one toast per group with View, marked seen, and open lists are told', async () => {
    const changed = vi.fn()
    window.addEventListener(GROUP_MEMBERS_CHANGED_EVENT, changed)
    const j = (id: string, memberName: string) => ({ id, groupId: 'g1', groupName: 'Cedar Street', family: false, memberName })
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? defaultFetch(url, init)
        : new Response(JSON.stringify({ requests: [], joined: [j('j1', 'Alex Doe'), j('j2', 'Jo')] }), { status: 200 }),
    )
    render(<JoinRequestNotices />)
    await flush()
    window.removeEventListener(GROUP_MEMBERS_CHANGED_EVENT, changed)
    expect(toast.success.mock.calls.map((c) => c[0])).toEqual(['Alex and 1 more joined Cedar Street'])
    toast.success.mock.calls[0][1].action.onClick()
    expect(push).toHaveBeenCalledWith('/profile?group=g1')
    expect(posts).toEqual([{ ids: ['j1', 'j2'] }])
    expect(changed).toHaveBeenCalledTimes(1)
  })
})

describe('joinRequestTitle', () => {
  it('first name and group, short', () => {
    expect(joinRequestTitle('  Ben  Hejna ', 'MurHejna')).toBe('Ben wants to join MurHejna')
    expect(joinRequestTitle('', '')).toBe('Someone wants to join your group')
    expect(joinRequestTitle('Ben', 'MurHejna', 2)).toBe('Ben and 2 more want to join MurHejna')
  })
})
