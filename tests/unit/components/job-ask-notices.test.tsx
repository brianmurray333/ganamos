/**
 * @vitest-environment jsdom
 */
/**
 * components/job-ask-notices.tsx: "<Kid> wants more jobs" toasts for a
 * parent, polled from /api/job-asks. Each ask toasts once and is marked seen.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'

const push = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, prefetch: vi.fn() }) }))

const auth = vi.hoisted(() => ({ current: { user: { id: 'mom' } as any, isConnectedAccount: false, accountResolved: true } as any }))
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth.current }))

const toast = vi.hoisted(() => vi.fn())
vi.mock('@/components/ui/toast', () => ({ toast }))

import { JobAskNotices, JOB_ASK_POLL_MS, jobAskTitle } from '@/components/job-ask-notices'

let asks: any[]
let posts: any[]
const defaultFetch = async (_url: string, init?: RequestInit) => {
  if (init?.method === 'POST') {
    posts.push(JSON.parse(String(init.body)))
    const ids = new Set(JSON.parse(String(init.body)).askIds)
    asks = asks.filter((a) => !ids.has(a.id)) // the server now treats them as seen
    return new Response(JSON.stringify({ success: true }), { status: 200 })
  }
  return new Response(JSON.stringify({ asks }), { status: 200 })
}
const fetchMock = vi.fn(defaultFetch)

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  fetchMock.mockImplementation(defaultFetch)
  toast.mockClear()
  push.mockClear()
  auth.current = { user: { id: 'mom' }, isConnectedAccount: false, accountResolved: true }
  posts = []
  asks = [
    { id: 'a2', childId: 'kid-1', childName: 'Brynn Murray', createdAt: '2026-12-23T10:00:00Z' },
    { id: 'a1', childId: 'kid-1', childName: 'Brynn Murray', createdAt: '2026-12-23T09:00:00Z' },
    { id: 'b1', childId: 'kid-2', childName: 'Marlowe', createdAt: '2026-12-23T08:00:00Z' },
  ]
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('JobAskNotices', () => {
  it('on open: one short toast per kid, with Post a job for that kid, then marks them seen', async () => {
    render(<JobAskNotices />)
    await flush()
    expect(toast).toHaveBeenCalledTimes(2)
    expect(toast.mock.calls.map((c) => c[0])).toEqual(['Brynn wants more jobs', 'Marlowe wants more jobs'])
    const opts = toast.mock.calls[0][1]
    expect(opts.action.label).toBe('Post a job')
    opts.action.onClick()
    expect(push).toHaveBeenCalledWith('/post/new?for=kid-1')
    expect(posts).toEqual([{ askIds: ['a2', 'a1', 'b1'] }])
  })

  it('doesn’t repeat an ask on later checks, but shows a new one within a poll', async () => {
    render(<JobAskNotices />)
    await flush()
    toast.mockClear()
    await act(async () => { await vi.advanceTimersByTimeAsync(JOB_ASK_POLL_MS) })
    expect(toast).not.toHaveBeenCalled()

    asks.push({ id: 'a3', childId: 'kid-1', childName: 'Brynn Murray', createdAt: '2026-12-23T11:00:00Z' })
    await act(async () => { await vi.advanceTimersByTimeAsync(JOB_ASK_POLL_MS) })
    expect(toast).toHaveBeenCalledTimes(1)
    expect(toast.mock.calls[0][0]).toBe('Brynn wants more jobs')
  })

  it('in-memory dedupe even if marking seen failed', async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST' ? new Response('{}', { status: 500 }) : new Response(JSON.stringify({ asks }), { status: 200 })
    )
    render(<JobAskNotices />)
    await flush()
    toast.mockClear()
    await act(async () => { window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(0) })
    expect(toast).not.toHaveBeenCalled()
  })

  it('checks again when the app comes back to the foreground', async () => {
    asks = []
    render(<JobAskNotices />)
    await flush()
    const gets = () => fetchMock.mock.calls.filter((c) => !c[1]?.method).length
    expect(gets()).toBe(1)
    asks = [{ id: 'c1', childId: 'kid-3', childName: '', createdAt: '2026-12-23T11:00:00Z' }]
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(0) })
    expect(gets()).toBe(2)
    expect(toast.mock.calls[0][0]).toBe('Your kid wants more jobs')
  })

  it('does nothing when signed out or while viewing as a kid', async () => {
    auth.current = { user: null, isConnectedAccount: false, accountResolved: true }
    const { unmount } = render(<JobAskNotices />)
    await flush()
    unmount()
    auth.current = { user: { id: 'mom' }, isConnectedAccount: true, accountResolved: true }
    render(<JobAskNotices />)
    await act(async () => { await vi.advanceTimersByTimeAsync(JOB_ASK_POLL_MS * 2) })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
  })

  it('ignores a failed check', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('{}', { status: 500 }))
    render(<JobAskNotices />)
    await flush()
    expect(toast).not.toHaveBeenCalled()
  })
})

describe('jobAskTitle', () => {
  it('uses the first name, short', () => {
    expect(jobAskTitle('  Brynn  Murray ')).toBe('Brynn wants more jobs')
    expect(jobAskTitle('')).toBe('Your kid wants more jobs')
  })

})

describe('JobAskNotices: account switches and big backlogs', () => {
  it('waits until the saved viewing-as account is restored before checking', async () => {
    auth.current = { user: { id: 'mom' }, isConnectedAccount: false, accountResolved: false }
    const { rerender } = render(<JobAskNotices />)
    await flush()
    expect(fetchMock).not.toHaveBeenCalled()
    // It turns out she was viewing as a kid: still nothing
    auth.current = { user: { id: 'mom' }, isConnectedAccount: true, accountResolved: true }
    rerender(<JobAskNotices />)
    await flush()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
  })

  it('a check under way when she switches to viewing as a kid shows and marks nothing', async () => {
    let release!: () => void
    fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => {
      release = () => r(new Response(JSON.stringify({ asks }), { status: 200 }))
    }))
    const { rerender } = render(<JobAskNotices />)
    await flush()
    auth.current = { user: { id: 'mom' }, isConnectedAccount: true, accountResolved: true }
    rerender(<JobAskNotices />)
    release()
    await flush()
    expect(toast).not.toHaveBeenCalled()
    expect(posts).toHaveLength(0)
  })

  it('marks every shown ask seen, 20 at a time', async () => {
    asks = Array.from({ length: 45 }, (_, i) => ({
      id: `x${i}`, childId: 'kid-1', childName: 'Brynn', createdAt: '2026-12-23T10:00:00Z',
    }))
    render(<JobAskNotices />)
    await flush()
    expect(toast).toHaveBeenCalledTimes(1)
    expect(posts.map((p) => p.askIds.length)).toEqual([20, 20, 5])
    expect(new Set(posts.flatMap((p) => p.askIds)).size).toBe(45)
  })
})
