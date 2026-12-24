/**
 * @vitest-environment jsdom
 *
 * The Groups list keeps its member counts current while it's open.
 */
import React from 'react'
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/components/ui/toast', () => ({ toast: { error: vi.fn() } }))
const server = vi.hoisted(() => ({ members: 2, fail: false }))
vi.mock('@/lib/supabase', () => ({
  createBrowserSupabaseClient: () => ({
    from: () => {
      const f: Record<string, unknown> = {}
      const q: any = {
        select: () => q,
        in: () => q,
        eq: (k: string, v: unknown) => ((f[k] = v), q),
        then: (ok: any, no: any) =>
          Promise.resolve(
            f.user_id
              ? { data: [{ role: 'admin', status: 'approved', groups: { id: 'g1', name: 'Cedar Street', kind: 'group' } }], error: null }
              : server.fail
                ? { data: null, error: { message: 'offline' } }
                : { data: f.status === 'approved' ? Array.from({ length: server.members }, () => ({ group_id: 'g1' })) : [], error: null },
          ).then(ok, no),
      }
      return q
    },
  }),
}))

import { GroupsList, GROUPS_POLL_MS } from '@/components/groups-list'
import { toast } from '@/components/ui/toast'

beforeEach(() => { vi.useFakeTimers(); server.members = 2; server.fail = false })
afterEach(() => { vi.useRealTimers() })
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

it('picks up new members by itself and on refreshKey, and keeps the last count when offline', async () => {
  const { rerender } = render(<GroupsList userId="me" refreshKey={0} />)
  await wait(0)
  expect(screen.getByText(/2 members/)).toBeInTheDocument()

  server.members = 10
  await wait(GROUPS_POLL_MS)
  expect(screen.getByText(/10 members/)).toBeInTheDocument()

  server.members = 11
  rerender(<GroupsList userId="me" refreshKey={1} />)
  expect(screen.getByText('Cedar Street')).toBeInTheDocument() // no skeleton in between
  await wait(0)
  expect(screen.getByText(/11 members/)).toBeInTheDocument()

  server.fail = true
  await wait(GROUPS_POLL_MS)
  expect(screen.getByText(/11 members/)).toBeInTheDocument()
  expect(toast.error).not.toHaveBeenCalled()
})
