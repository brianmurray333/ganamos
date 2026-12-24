/**
 * The feather on the pet (lib/feather.ts): the device config's `feather` and
 * `featherAward` fields (firmware contract), the X-Feather-Seen ack, and
 * POST /api/device/shop/feather.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/rate-limiter', () => ({
  checkRateLimit: vi.fn(() => ({ allowed: true, totalRequests: 1, resetTime: Date.now() + 60000 })),
  RATE_LIMITS: { DEVICE_CONFIG: { requests: 30, window: 60 } },
}))

import { GET as CONFIG } from '@/app/api/device/config/route'
import { POST as FEATHER } from '@/app/api/device/shop/feather/route'
import { POST as WEAR } from '@/app/api/device/shop/wear/route'
import { hashGameSecret } from '@/lib/game-rooms'
import { featherCount, grantFeatherAward, parseFeatherSeen } from '@/lib/feather'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const DEVICE = '11111111-2222-4333-8444-555555555555'
const KID = 'kid-1'
const SECRET = 'b'.repeat(64)
let db: FakeSupabase

function setup(tables: Record<string, any[]> = {}) {
  db = createFakeSupabase({
    devices: [
      { id: DEVICE, user_id: KID, status: 'paired', pet_name: 'Biscuit', pet_type: 'cat', pairing_code: 'LINK-x', coins: 0, game_secret_hash: hashGameSecret(SECRET) },
    ],
    profiles: [{ id: KID, name: 'Ava', balance: 1000, pet_coins: 10, updated_at: '2026-12-01T00:00:00Z', status: 'active' }],
    device_unpairs: [],
    pet_shop_purchases: [],
    pet_outfits: [],
    feather_awards: [],
    ...tables,
  }).install()
}

const config = async (headers: Record<string, string> = {}) => {
  const res = await CONFIG(new NextRequest(`http://localhost:3000/api/device/config?deviceId=${DEVICE}`, { headers }))
  return { status: res.status, body: await res.json() }
}
const toggle = async (body: unknown, secret: string | null = SECRET) => {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Device-Id': DEVICE }
  if (secret !== null) headers['X-Device-Secret'] = secret
  const res = await FEATHER(new NextRequest('http://localhost/api/device/shop/feather', { method: 'POST', headers, body: JSON.stringify(body) }))
  return { status: res.status, body: await res.json() }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  process.env.SUPABASE_SECRET_API_KEY = 'test-service-key'
})

const recent = () => new Date(Date.now() - 3600_000).toISOString()

describe('GET /api/device/config: feather', () => {
  it('always sends feather, both false without one, and no featherAward', async () => {
    setup()
    const { status, body } = await config()
    expect(status).toBe(200)
    expect(body.config.feather).toEqual({ owned: false, on: false })
    expect(body.config).not.toHaveProperty('featherAward')
  })

  it('sends an unseen award until the pet acks it with X-Feather-Seen', async () => {
    setup()
    await grantFeatherAward(db.adminClient as any, { userId: KID, weekStart: '2026-12-21', sats: 33000 })
    const first = await config()
    expect(first.body.config.feather).toEqual({ owned: true, on: true })
    expect(first.body.config.featherAward).toEqual({ week: '2026-12-21', sats: 33000 })
    // Not acked yet: sent again
    expect((await config()).body.config.featherAward).toEqual({ week: '2026-12-21', sats: 33000 })

    // The ack itself already gets a reply without the award
    const acked = await config({ 'X-Feather-Seen': '2026-12-21' })
    expect(acked.body.config).not.toHaveProperty('featherAward')
    expect(acked.body.config.feather).toEqual({ owned: true, on: true })
    expect((await config()).body.config).not.toHaveProperty('featherAward')
    expect(db.rows('feather_awards')[0].seen_at).toBeTruthy()
  })

  it('acks an older week without hiding a newer one; ignores a malformed ack', async () => {
    setup({
      pet_shop_purchases: [{ user_id: KID, item_id: 'feather', price: 0 }],
      feather_awards: [
        { user_id: KID, week_start: '2026-12-14', sats: 1000, created_at: recent(), seen_at: null },
        { user_id: KID, week_start: '2026-12-21', sats: 2000, created_at: recent(), seen_at: null },
      ],
    })
    expect((await config({ 'X-Feather-Seen': 'yesterday' })).body.config.featherAward).toEqual({ week: '2026-12-21', sats: 2000 })
    expect((await config({ 'X-Feather-Seen': '2026-12-14' })).body.config.featherAward).toEqual({ week: '2026-12-21', sats: 2000 })
    expect(db.rows('feather_awards').find((r) => r.week_start === '2026-12-14')!.seen_at).toBeTruthy()
    expect(parseFeatherSeen('2026-02-30')).toBeNull()
    expect(parseFeatherSeen(' 2026-12-21 ')).toBe('2026-12-21')
  })

  it('stops sending an unseen award after 7 days', async () => {
    setup({
      pet_shop_purchases: [{ user_id: KID, item_id: 'feather', price: 0 }],
      feather_awards: [{ user_id: KID, week_start: '2026-12-07', sats: 1000, created_at: new Date(Date.now() - 8 * 86400_000).toISOString(), seen_at: null }],
    })
    const { body } = await config()
    expect(body.config.feather).toEqual({ owned: true, on: true })
    expect(body.config).not.toHaveProperty('featherAward')
  })

  it('reports the feather off when the kid switched it off', async () => {
    setup({ pet_shop_purchases: [{ user_id: KID, item_id: 'feather', price: 0 }], pet_outfits: [{ user_id: KID, item_id: 'wizard', feather_on: false }] })
    expect((await config()).body.config.feather).toEqual({ owned: true, on: false })
  })
})

describe('POST /api/device/shop/feather', () => {
  it('needs the device secret', async () => {
    setup({ pet_shop_purchases: [{ user_id: KID, item_id: 'feather', price: 0 }] })
    expect((await toggle({ on: false }, null)).status).toBe(401)
    expect((await toggle({ on: false }, 'c'.repeat(64))).status).toBe(401)
    expect(db.rows('pet_outfits')).toHaveLength(0)
  })

  it('refuses a kid without a feather, and a body without a boolean', async () => {
    setup()
    const res = await toggle({ on: true })
    expect(res.status).toBe(403)
    expect(res.body.feather).toEqual({ owned: false, on: false })
    expect(db.rows('pet_outfits')).toHaveLength(0)
    expect((await toggle({ on: 'yes' })).status).toBe(400)
  })

  it('switches it off and on without touching the worn item', async () => {
    setup({ pet_shop_purchases: [{ user_id: KID, item_id: 'feather', price: 0 }], pet_outfits: [{ user_id: KID, item_id: 'wizard', feather_on: true }] })
    const off = await toggle({ on: false })
    expect(off).toEqual({ status: 200, body: { success: true, feather: { owned: true, on: false } } })
    expect(db.rows('pet_outfits')).toEqual([expect.objectContaining({ item_id: 'wizard', feather_on: false })])
    expect((await config()).body.config.feather).toEqual({ owned: true, on: false })
    await toggle({ on: true })
    expect(db.rows('pet_outfits')).toEqual([expect.objectContaining({ item_id: 'wizard', feather_on: true })])
  })

  it('creates the outfit row for a kid wearing nothing', async () => {
    setup({ pet_shop_purchases: [{ user_id: KID, item_id: 'feather', price: 0 }] })
    expect((await toggle({ on: false })).status).toBe(200)
    expect(db.rows('pet_outfits')).toEqual([expect.objectContaining({ user_id: KID, item_id: null, feather_on: false })])
  })

  it('is not worn through /wear (it goes on top of the item)', async () => {
    setup({ pet_shop_purchases: [{ user_id: KID, item_id: 'feather', price: 0 }] })
    const res = await WEAR(
      new NextRequest('http://localhost/api/device/shop/wear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Id': DEVICE, 'X-Device-Secret': SECRET },
        body: JSON.stringify({ itemId: 'feather' }),
      })
    )
    expect(res.status).toBe(400)
  })
})

describe('feather awards', () => {
  it('counts every week won, once per week', async () => {
    setup()
    const sb = db.adminClient as any
    expect(await grantFeatherAward(sb, { userId: KID, weekStart: '2026-12-14', sats: 100 })).toEqual({ awarded: true })
    expect(await grantFeatherAward(sb, { userId: KID, weekStart: '2026-12-14', sats: 100 })).toEqual({ awarded: false })
    expect(await grantFeatherAward(sb, { userId: KID, weekStart: '2026-12-21', sats: 200 })).toEqual({ awarded: true })
    expect(await featherCount(sb, KID)).toBe(2)
    expect(db.rows('pet_shop_purchases')).toHaveLength(1)
  })
})
