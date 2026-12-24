/**
 * @vitest-environment jsdom
 *
 * The Family card keeps up with changes the other parent makes on their phone.
 */
import React from 'react'
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('next/image', () => ({ default: () => null }))
vi.mock('@/components/favorite-person-sheet', () => ({ FavoritePersonSheet: () => null }))
vi.mock('@/components/send-sats-sheet', () => ({ openSendSats: vi.fn() }))
vi.mock('@/lib/supabase', () => {
  const client = { from: () => ({ select: () => ({ eq: async () => ({ data: [], error: null }) }) }) }
  return { createBrowserSupabaseClient: () => client }
})
const auth = vi.hoisted(() => ({ value: {} as any }))
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth.value }))

import { FamilySection, FAMILY_REFRESH_MS } from '@/components/family-section'

const person = (id: string, name: string) => ({ id, name, username: id, avatar_url: null, balance: 0 })
const calls: string[] = []
const user = { id: 'parent' }
let ok = true
let kidView: any[] = []

beforeEach(() => {
  vi.useFakeTimers()
  calls.length = 0
  ok = true
  auth.value = { user, activeUserId: null, isConnectedAccount: false, connectedAccounts: [person('k1', 'Kid')], fetchConnectedAccounts: vi.fn(async () => { calls.push('accounts') }) }
  global.fetch = vi.fn(async (url: any) => {
    calls.push(String(url))
    return { ok, json: async () => ({ family: { members: kidView } }) }
  }) as any
})
afterEach(() => { vi.useRealTimers() })
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const ROUND = ['/api/family?only=roles', 'accounts']

it('loads the family, then the accounts it links; again every minute and on coming back, once', async () => {
  render(<FamilySection onAddAccount={vi.fn()} />)
  await wait(0)
  expect(calls).toEqual(ROUND)
  await wait(FAMILY_REFRESH_MS)
  expect(calls).toEqual([...ROUND, ...ROUND])
  await wait(5_000)
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
  })
  await wait(0)
  expect(calls).toEqual([...ROUND, ...ROUND, ...ROUND])
})

it('viewing as a kid: updates in place, and a failed check keeps what is showing', async () => {
  auth.value = { ...auth.value, activeUserId: 'k1', isConnectedAccount: true }
  kidView = [{ id: 'k2', name: 'Old', role: 'kid', balance: 1 }]
  render(<FamilySection onAddAccount={vi.fn()} />)
  await wait(0)
  expect(screen.getByText('Old')).toBeInTheDocument()
  kidView = [{ id: 'k2', name: 'New', role: 'kid', balance: 1 }]
  await wait(FAMILY_REFRESH_MS)
  expect(screen.getByText('New')).toBeInTheDocument()
  ok = false
  await wait(FAMILY_REFRESH_MS)
  expect(screen.getByText('New')).toBeInTheDocument()
})
