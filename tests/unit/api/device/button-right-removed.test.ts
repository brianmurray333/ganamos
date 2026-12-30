/**
 * "Button on the right" (right-handed case) was removed.
 *
 * POST /api/device/update ignores a buttonRight an older app still sends (no
 * 400, nothing stored), and GET /api/device/config always sends
 * buttonRight: false, so a pet on firmware 0.1.35-0.1.36 that was flipped
 * (it keeps the flip until told otherwise) turns its screen back.
 */
import { vi, beforeEach, describe, it, expect } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('next/headers', () => ({
  cookies: vi.fn(() => ({ getAll: () => [], get: vi.fn(), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(() => Promise.resolve(new Headers())),
}))
vi.mock('@supabase/auth-helpers-nextjs', () => ({ createRouteHandlerClient: vi.fn() }))
vi.mock('@/lib/rate-limiter', () => ({
  checkRateLimit: vi.fn(() => ({ allowed: true, totalRequests: 1, resetTime: Date.now() + 60000 })),
  RATE_LIMITS: { DEVICE_CONFIG: { requests: 30, window: 60 } },
}))

import { createRouteHandlerClient } from '@supabase/auth-helpers-nextjs'
import { createFakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'
import { POST as updateDevice } from '@/app/api/device/update/route'
import { GET as deviceConfig } from '@/app/api/device/config/route'

const DEVICE = '11111111-2222-4333-8444-555555555555'
const KID = 'kid-1'

function setup(as: string) {
  const fake = createFakeSupabase({
    profiles: [
      { id: KID, name: 'Kid', balance: 1000, pet_coins: 10, updated_at: '2026-12-01T00:00:00Z', status: 'active' },
    ],
    devices: [
      { id: DEVICE, user_id: KID, status: 'paired', pet_name: 'Rex', pet_type: 'dog', pairing_code: 'LINK-x', coins: 0 },
    ],
    device_unpairs: [],
  }).install()
  fake.user = { id: as, email: `${as}@example.com` }
  vi.mocked(createRouteHandlerClient).mockReturnValue(fake.sessionClient)
  return fake
}

const save = (body: Record<string, unknown>) =>
  updateDevice(
    new Request('http://x/api/device/update', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: DEVICE, petName: 'Rex', petType: 'dog', ...body }),
    }) as any,
  )

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  process.env.SUPABASE_SECRET_API_KEY = 'test-service-key'
})

describe('POST /api/device/update: buttonRight is ignored', () => {
  it('a boolean from an older app saves the rest and stores nothing', async () => {
    const fake = setup(KID)
    expect((await save({ buttonRight: true, petName: 'Max' })).status).toBe(200)
    const row = fake.row('devices', DEVICE)!
    expect(row.pet_name).toBe('Max')
    expect(row).not.toHaveProperty('button_right')
  })

  it('any other value is not refused either', async () => {
    const fake = setup(KID)
    for (const buttonRight of ['true', 1, null, {}, []]) {
      expect((await save({ buttonRight, petName: 'Pip' })).status).toBe(200)
    }
    expect(fake.row('devices', DEVICE)!).not.toHaveProperty('button_right')
  })
})

describe('GET /api/device/config: buttonRight', () => {
  const config = async () => {
    const res = await deviceConfig(new NextRequest(`http://localhost:3000/api/device/config?deviceId=${DEVICE}`, { method: 'GET' }))
    return { status: res.status, body: await res.json() }
  }

  it('is always false, so a flipped pet on 0.1.35-0.1.36 un-flips', async () => {
    setup(KID)
    const { status, body } = await config()
    expect(status).toBe(200)
    expect(body.config.buttonRight).toBe(false)
  })

  it('is false even for a row still holding the old setting (before the column is dropped)', async () => {
    const fake = setup(KID)
    fake.row('devices', DEVICE)!.button_right = true
    expect((await config()).body.config.buttonRight).toBe(false)
  })
})
