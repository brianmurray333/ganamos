/**
 * GET /api/device/config (app/api/device/config/route.ts): the owner's profile
 *
 * A pet resets its pairing after three 404s in a row (410 at once; anything
 * else it just retries). So "User profile not found" (404) must mean the
 * profile really isn't there. A passing database error reading it is a 500,
 * or a working pet would unpair itself during a blip.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/rate-limiter', () => ({
  checkRateLimit: vi.fn(() => ({ allowed: true, totalRequests: 1, resetTime: Date.now() + 60000 })),
  RATE_LIMITS: { DEVICE_CONFIG: { requests: 30, window: 60 } },
}))

import { GET } from '@/app/api/device/config/route'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const DEVICE = '11111111-2222-4333-8444-555555555555'
const KID = 'kid-1'
let db: FakeSupabase

function setup({ profile = true } = {}) {
  db = createFakeSupabase({
    devices: [{ id: DEVICE, user_id: KID, status: 'paired', pet_name: 'Skippy', pet_type: 'rabbit', pairing_code: 'LINK-x', coins: 0 }],
    profiles: profile ? [{ id: KID, name: 'Ava', balance: 1000, pet_coins: 10, updated_at: '2026-12-01T00:00:00Z', status: 'active' }] : [],
    device_unpairs: [],
  }).install()
}

const config = async () => {
  const res = await GET(new NextRequest(`http://localhost:3000/api/device/config?deviceId=${DEVICE}`, { method: 'GET' }))
  return { status: res.status, body: await res.json() }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  process.env.SUPABASE_SECRET_API_KEY = 'test-service-key'
})

describe("GET /api/device/config: the owner's profile", () => {
  it('404s when the profile really is gone', async () => {
    setup({ profile: false })
    const { status, body } = await config()
    expect(status).toBe(404)
    expect(body.error).toBe('User profile not found')
  })

  it('500s (not 404) when reading the profile fails, so the pet retries instead of unpairing', async () => {
    setup()
    db.failOp = (op) =>
      op.table === 'profiles' && op.op === 'select' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null
    const { status, body } = await config()
    expect(status).toBe(500)
    expect(body.success).toBe(false)
    expect(body.error).not.toBe('User profile not found')
  })

  it('500s when the device lookup itself fails, too', async () => {
    setup()
    db.failOp = (op) => (op.table === 'devices' && op.op === 'select' ? { code: '08006', message: 'connection failure' } : null)
    expect((await config()).status).toBe(500)
  })

  it('answers normally when the profile is there', async () => {
    setup()
    const { status, body } = await config()
    expect(status).toBe(200)
    expect(body.success).toBe(true)
  })
})
