/**
 * "Button on the right" (right-handed case), a per-pet setting.
 *
 * POST /api/device/update saves it with the same authorization as the pet's
 * name and type: the owner, or a parent or co-parent linked to the owner
 * through connected_accounts (co-parents get a link of their own, see
 * 20261215000000_family_parents_share_kids.sql), always checked against the
 * verified session user. Only a real boolean is accepted.
 *
 * GET /api/device/config sends it to the pet as buttonRight.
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
const PARENT = 'parent-1'
const COPARENT = 'coparent-1'
const STRANGER = 'stranger-1'
const STRANGER_KID = 'stranger-kid-1'

function setup(as: string) {
  const fake = createFakeSupabase({
    profiles: [
      { id: KID, name: 'Kid', balance: 1000, pet_coins: 10, updated_at: '2026-12-01T00:00:00Z', status: 'active' },
      { id: PARENT, name: 'Parent', balance: 0, status: 'active' },
      { id: COPARENT, name: 'Coparent', balance: 0, status: 'active' },
      { id: STRANGER, name: 'Stranger', balance: 0, status: 'active' },
      { id: STRANGER_KID, name: 'Other kid', balance: 0, status: 'active' },
    ],
    connected_accounts: [
      { id: 'c1', primary_user_id: PARENT, connected_user_id: KID },
      { id: 'c2', primary_user_id: COPARENT, connected_user_id: KID, via_family: 'fam-1' },
      { id: 'c3', primary_user_id: STRANGER, connected_user_id: STRANGER_KID },
    ],
    devices: [
      { id: DEVICE, user_id: KID, status: 'paired', pet_name: 'Rex', pet_type: 'dog', pairing_code: 'LINK-x', coins: 0, button_right: false },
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

describe('POST /api/device/update: buttonRight', () => {
  it('the owner kid can turn it on and off', async () => {
    const fake = setup(KID)
    expect((await save({ buttonRight: true })).status).toBe(200)
    expect(fake.row('devices', DEVICE)!.button_right).toBe(true)
    expect((await save({ buttonRight: false })).status).toBe(200)
    expect(fake.row('devices', DEVICE)!.button_right).toBe(false)
  })

  it("the kid's parent can set it", async () => {
    const fake = setup(PARENT)
    expect((await save({ buttonRight: true, activeUserId: KID })).status).toBe(200)
    expect(fake.row('devices', DEVICE)!.button_right).toBe(true)
  })

  it('a co-parent can set it', async () => {
    const fake = setup(COPARENT)
    expect((await save({ buttonRight: true, activeUserId: KID })).status).toBe(200)
    expect(fake.row('devices', DEVICE)!.button_right).toBe(true)
  })

  it('an unrelated user cannot, by naming the kid', async () => {
    const fake = setup(STRANGER)
    const res = await save({ buttonRight: true, activeUserId: KID })
    expect(res.status).toBe(403)
    expect(fake.row('devices', DEVICE)!.button_right).toBe(false)
  })

  it("an unrelated user cannot, by naming themselves or their own kid with someone else's pet", async () => {
    const fake = setup(STRANGER)
    for (const activeUserId of [undefined, STRANGER, STRANGER_KID]) {
      const res = await save({ buttonRight: true, activeUserId })
      expect(res.status).not.toBe(200)
    }
    expect(fake.row('devices', DEVICE)!.button_right).toBe(false)
    expect(fake.row('devices', DEVICE)!.pet_name).toBe('Rex')
  })

  it('refuses anything but a real boolean, and changes nothing', async () => {
    const fake = setup(KID)
    for (const buttonRight of ['true', 1, 0, null, {}, [], 'yes']) {
      const res = await save({ buttonRight, petName: 'Changed' })
      expect(res.status).toBe(400)
      expect((await res.json()).error).toBe('Invalid buttonRight')
    }
    expect(fake.row('devices', DEVICE)!.button_right).toBe(false)
    expect(fake.row('devices', DEVICE)!.pet_name).toBe('Rex')
  })

  it('left out, it keeps the saved value (older app clients)', async () => {
    const fake = setup(KID)
    fake.row('devices', DEVICE)!.button_right = true
    expect((await save({ petName: 'Max' })).status).toBe(200)
    expect(fake.row('devices', DEVICE)!.button_right).toBe(true)
    expect(fake.row('devices', DEVICE)!.pet_name).toBe('Max')
  })
})

describe('GET /api/device/config: buttonRight', () => {
  const config = async () => {
    const res = await deviceConfig(new NextRequest(`http://localhost:3000/api/device/config?deviceId=${DEVICE}`, { method: 'GET' }))
    return { status: res.status, body: await res.json() }
  }

  it('is false by default', async () => {
    setup(KID)
    const { status, body } = await config()
    expect(status).toBe(200)
    expect(body.config.buttonRight).toBe(false)
  })

  it('is true once set', async () => {
    const fake = setup(KID)
    fake.row('devices', DEVICE)!.button_right = true
    expect((await config()).body.config.buttonRight).toBe(true)
  })

  it('is a boolean even for a row without the column yet', async () => {
    const fake = setup(KID)
    delete fake.row('devices', DEVICE)!.button_right
    expect((await config()).body.config.buttonRight).toBe(false)
  })
})
