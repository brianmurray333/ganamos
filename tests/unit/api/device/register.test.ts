/**
 * POST /api/device/register (app/api/device/register/route.ts)
 *
 * A code only pairs if a pet is showing it (an unpaired pet asked
 * /api/device/config about it in the last ~90 s, recorded in pet_sightings),
 * or if it already belongs to this account's pet (re-pair). Replacing an
 * account's existing pet needs `replace: true`; without it the route answers
 * 409 HAS_PET so the app can ask first.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const routeClient = vi.hoisted(() => ({ current: null as any }))
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createRouteHandlerClient: vi.fn(() => routeClient.current),
}))
vi.mock('next/headers', () => ({ cookies: vi.fn(() => ({ getAll: () => [] })) }))

import { POST } from '@/app/api/device/register/route'
import { hashPairingCode, CODE_SIGHTING_WINDOW_SECONDS } from '@/lib/pet-sightings'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const KEY = 'test-service-key'
const PARENT = 'parent-1'
const CHILD = 'child-1'
const STRANGER = 'stranger-1'

let db: FakeSupabase

function setup({
  user = PARENT as string | null,
  devices = [] as any[],
  seen = [] as string[],
  seenAt = new Date().toISOString(),
} = {}) {
  db = createFakeSupabase({
    devices,
    connected_accounts: [{ id: 'conn-1', primary_user_id: PARENT, connected_user_id: CHILD }],
    profiles: [{ id: CHILD, status: 'active' }],
    pet_sightings: seen.map((code) => ({ ip_hash: hashPairingCode(code, KEY), last_seen: seenAt })),
  }).install()
  db.user = user ? { id: user } : null
  routeClient.current = db.sessionClient
}

const register = async (body: Record<string, unknown>) => {
  const res = await POST(
    new Request('http://localhost:3000/api/device/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ petName: 'Mochi', petType: 'cat', ...body }),
    }) as any,
  )
  return { status: res.status, body: await res.json() }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  process.env.SUPABASE_SECRET_API_KEY = KEY
})

describe('POST /api/device/register', () => {
  it('requires a session', async () => {
    setup({ user: null })
    expect((await register({ deviceCode: 'ABC123' })).status).toBe(401)
  })

  it('trusts only a verified user, not a session cookie the server cannot confirm', async () => {
    // getSession() would believe a cookie naming this account; getUser()
    // checks the token with the auth server and finds no valid user.
    setup({ user: null, seen: ['ABC123'] })
    db.sessionClient.auth.getSession = vi.fn(async () => ({
      data: { session: { user: { id: PARENT }, access_token: 'forged' } },
      error: null,
    }))
    expect((await register({ deviceCode: 'ABC123' })).status).toBe(401)
    expect(db.tables.devices).toHaveLength(0)
  })

  it('refuses a code no pet is showing, with a friendly message', async () => {
    setup()
    const { status, body } = await register({ deviceCode: 'ABC123' })
    expect(status).toBe(400)
    expect(body.code).toBe('CODE_NOT_SEEN')
    expect(body.error).toBe("No pet is showing that code. Check Mochi's screen and try again.")
    expect(db.tables.devices).toHaveLength(0)
  })

  it('refuses a code last seen outside the window', async () => {
    const old = new Date(Date.now() - (CODE_SIGHTING_WINDOW_SECONDS + 10) * 1000).toISOString()
    setup({ seen: ['ABC123'], seenAt: old })
    expect((await register({ deviceCode: 'ABC123' })).status).toBe(400)
  })

  it('pairs a code a pet is showing, upper-casing what was typed', async () => {
    setup({ seen: ['ABC123'] })
    const { status, body } = await register({ deviceCode: 'abc123' })
    expect(status).toBe(200)
    expect(body.success).toBe(true)
    expect(db.tables.devices).toHaveLength(1)
    expect(db.tables.devices[0]).toMatchObject({ user_id: PARENT, pairing_code: 'ABC123', pet_name: 'Mochi', status: 'paired' })
  })

  it("re-pairs this account's own pet without a sighting", async () => {
    setup({ devices: [{ id: 'dev-1', user_id: PARENT, pairing_code: 'ABC123', pet_name: 'Old', pet_type: 'dog', status: 'disconnected' }] })
    const { status, body } = await register({ deviceCode: 'abc123' })
    expect(status).toBe(200)
    expect(body.deviceId).toBe('dev-1')
    expect(db.tables.devices[0]).toMatchObject({ pet_name: 'Mochi', status: 'paired' })
  })

  it('asks before replacing the pet an account already has', async () => {
    setup({
      seen: ['NEW123'],
      devices: [{ id: 'dev-1', user_id: PARENT, pairing_code: 'OLD123', pet_name: 'Biscuit', pet_type: 'dog', status: 'paired' }],
    })
    const { status, body } = await register({ deviceCode: 'NEW123' })
    expect(status).toBe(409)
    expect(body).toMatchObject({ code: 'HAS_PET', existingPetName: 'Biscuit' })
    expect(db.tables.devices).toEqual([expect.objectContaining({ id: 'dev-1', pairing_code: 'OLD123' })])
  })

  it("says when the existing pet last checked in and what it is, so the app can offer to set it up again", async () => {
    const lastSeen = '2026-12-03T18:00:00.000Z'
    setup({
      seen: ['NEW123'],
      devices: [{ id: 'dev-1', user_id: CHILD, pairing_code: 'OLD123', pet_name: 'Skippy', pet_type: 'rabbit', status: 'paired', last_seen_at: lastSeen }],
    })
    const { status, body } = await register({ deviceCode: 'NEW123', targetUserId: CHILD })
    expect(status).toBe(409)
    expect(body).toMatchObject({ code: 'HAS_PET', existingPetName: 'Skippy', existingPetType: 'rabbit', existingLastSeenAt: lastSeen })
  })

  it("never tells a stranger about another family's pet", async () => {
    setup({
      user: STRANGER,
      seen: ['NEW123'],
      devices: [{ id: 'dev-1', user_id: CHILD, pairing_code: 'OLD123', pet_name: 'Skippy', pet_type: 'rabbit', status: 'paired', last_seen_at: new Date().toISOString() }],
    })
    const { status, body } = await register({ deviceCode: 'NEW123', targetUserId: CHILD })
    expect(status).toBe(403)
    expect(JSON.stringify(body)).not.toContain('Skippy')
  })

  it('replaces it when confirmed: the old row goes, so the old pet gets a 404 by id', async () => {
    setup({
      seen: ['NEW123'],
      devices: [{ id: 'dev-1', user_id: PARENT, pairing_code: 'OLD123', pet_name: 'Biscuit', pet_type: 'dog', status: 'paired' }],
    })
    const { status, body } = await register({ deviceCode: 'NEW123', replace: true })
    expect(status).toBe(200)
    expect(body.deviceId).not.toBe('dev-1')
    expect(db.tables.devices).toHaveLength(1)
    expect(db.tables.devices[0]).toMatchObject({ user_id: PARENT, pairing_code: 'NEW123', pet_name: 'Mochi' })
  })

  it('does not ask for a sighting before checking the account may be paired to', async () => {
    setup({ seen: ['ABC123'] })
    expect((await register({ deviceCode: 'ABC123', targetUserId: STRANGER })).status).toBe(403)
    expect(db.tables.devices).toHaveLength(0)
  })

  it("pairs to a connected child's account", async () => {
    setup({ seen: ['ABC123'] })
    const { status } = await register({ deviceCode: 'ABC123', targetUserId: CHILD })
    expect(status).toBe(200)
    expect(db.tables.devices[0]).toMatchObject({ user_id: CHILD })
  })
})
