/**
 * POST /api/device/scanned (app/api/device/scanned/route.ts)
 *
 * The open pet setup marks a pet's code as "being set up" (the pet shows its
 * egg), refreshes it while open, and clears it ({ open: false }) on close.
 * Signed in only, a live 6-character code only, rate limited, and nothing
 * about the pet in the answer.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const state = vi.hoisted(() => ({ user: { id: 'parent-1' } as { id: string } | null, seen: true }))
const calls = vi.hoisted(() => ({ record: [] as string[], clear: [] as string[] }))

vi.mock('next/headers', () => ({ cookies: vi.fn(async () => ({ getAll: () => [] })) }))
vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: () => ({ auth: { getUser: async () => ({ data: { user: state.user } }) } }),
}))
vi.mock('@/lib/payouts', () => ({ createAdminClient: () => ({}) }))
vi.mock('@/lib/pet-sightings', () => ({
  wasPairingCodeSeenRecently: vi.fn(async () => state.seen),
  recordPairingCodeScanned: vi.fn(async (_a: unknown, code: string) => void calls.record.push(code)),
  clearPairingCodeScanned: vi.fn(async (_a: unknown, code: string) => void calls.clear.push(code)),
}))

import { POST } from '@/app/api/device/scanned/route'

let n = 0
const post = (body: unknown) =>
  POST(new Request('https://www.ganamos.earth/api/device/scanned', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => {
  // A fresh user per test: the rate limit is per user
  state.user = { id: `parent-${++n}` }
  state.seen = true
  calls.record = []
  calls.clear = []
})

describe('POST /api/device/scanned', () => {
  it('marks a live code (and refreshes it on each heartbeat)', async () => {
    expect(await (await post({ code: 'ab12cd' })).json()).toEqual({ ok: true })
    expect(await (await post({ code: 'AB12CD', open: true })).json()).toEqual({ ok: true })
    expect(calls.record).toEqual(['AB12CD', 'AB12CD'])
    expect(calls.clear).toEqual([])
  })

  it('clears it when setup closes', async () => {
    const res = await post({ code: 'AB12CD', open: false })
    expect(await res.json()).toEqual({ ok: true })
    expect(calls.clear).toEqual(['AB12CD'])
    expect(calls.record).toEqual([])
  })

  it('does nothing for a code no pet is showing, and says no more than ok: false', async () => {
    state.seen = false
    for (const open of [true, false]) {
      const res = await post({ code: 'AB12CD', open })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ ok: false })
    }
    expect(calls.record).toEqual([])
    expect(calls.clear).toEqual([])
  })

  it('needs a signed-in user', async () => {
    state.user = null
    expect((await post({ code: 'AB12CD', open: false })).status).toBe(401)
    expect(calls.clear).toEqual([])
  })

  it('takes only a 6-character code', async () => {
    for (const code of ['AB12C', 'AB12CDE', 'AB-12C', '', 42]) {
      expect((await post({ code, open: false })).status).toBe(400)
    }
    expect(calls.clear).toEqual([])
  })

  it('is rate limited per user (an open sheet stays well under it)', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 12; i++) statuses.push((await post({ code: 'AB12CD', open: i % 2 === 0 })).status)
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true)
    expect(statuses.slice(10)).toEqual([429, 429])
  })
})
