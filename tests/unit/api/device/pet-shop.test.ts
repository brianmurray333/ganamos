/**
 * The pet shop's device routes (app/api/device/shop/*). The database
 * function pet_shop_buy is emulated here with the same rules as the SQL in
 * supabase/migrations/20261221000000_pet_shop.sql.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from '@/app/api/device/shop/route'
import { POST as BUY } from '@/app/api/device/shop/buy/route'
import { POST as WEAR } from '@/app/api/device/shop/wear/route'
import { hashGameSecret } from '@/lib/game-rooms'
import { SHOP_ITEMS } from '@/lib/pet-shop/catalog'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const KID = 'kid-1'
const SECRET = 'a'.repeat(64)
let DEVICE = ''
let n = 0
let db: FakeSupabase
let buyCalls: any[]

const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`

function setup({ balance = 1000, status = 'paired', secret = SECRET } = {}) {
  DEVICE = uuid(1000 + ++n)
  buyCalls = []
  db = createFakeSupabase({
    devices: [{ id: DEVICE, user_id: KID, pet_name: 'Biscuit', status, game_secret_hash: hashGameSecret(secret) }],
    profiles: [{ id: KID, balance, pet_coins: 0 }],
    pet_shop_purchases: [],
    pet_shop_donations: [],
    pet_outfits: [],
    transactions: [],
  }).install()
  db.rpcHandlers.pet_shop_buy = (a: any) => {
    buyCalls.push(a)
    const profile = db.tables.profiles.find((p: any) => p.id === a.p_user_id)!
    const repeat = db.tables.pet_shop_purchases.find((p: any) => p.user_id === a.p_user_id && p.client_purchase_id === a.p_client_purchase_id)
    if (repeat) return { data: { ok: true, repeat: true, balance: profile.balance }, error: null }
    if (db.tables.pet_shop_purchases.some((p: any) => p.user_id === a.p_user_id && p.item_id === a.p_item_id))
      return { data: { ok: false, reason: 'owned', balance: profile.balance }, error: null }
    if (profile.balance < a.p_price) return { data: { ok: false, reason: 'insufficient', balance: profile.balance }, error: null }
    profile.balance -= a.p_price
    db.tables.pet_shop_purchases.push({ id: `p${buyCalls.length}`, user_id: a.p_user_id, item_id: a.p_item_id, client_purchase_id: a.p_client_purchase_id, price: a.p_price })
    db.tables.pet_shop_donations.push({ user_id: a.p_user_id, amount: a.p_price, status: 'owed' })
    db.tables.transactions.push({ user_id: a.p_user_id, type: 'internal', amount: -a.p_price, memo: a.p_memo })
    const outfit = db.tables.pet_outfits.find((o: any) => o.user_id === a.p_user_id)
    if (outfit) outfit.item_id = a.p_item_id
    else db.tables.pet_outfits.push({ user_id: a.p_user_id, item_id: a.p_item_id })
    return { data: { ok: true, repeat: false, balance: profile.balance }, error: null }
  }
}

const req = (url: string, body?: unknown, secret = SECRET) =>
  new NextRequest(`http://localhost${url}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Device-Id': DEVICE, 'X-Device-Secret': secret },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const json = async (res: Response) => ({ status: res.status, body: await res.json() })
const buy = (body: unknown, secret?: string) => BUY(req('/api/device/shop/buy', body, secret)).then(json)
const wear = (body: unknown) => WEAR(req('/api/device/shop/wear', body)).then(json)

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('pet shop device routes', () => {
  it('lists the catalog with owned, wearing and balance', async () => {
    setup()
    const { status, body } = await json(await GET(req('/api/device/shop')))
    expect(status).toBe(200)
    expect(body.items.map((i: any) => i.id)).toEqual(SHOP_ITEMS.map((i) => i.id))
    expect(body).toMatchObject({ owned: [], wearing: null, balance: 1000 })
  })

  it('charges the catalog price, never one from the request, and wears the item', async () => {
    setup()
    const { status, body } = await buy({ itemId: 'tophat', purchaseId: uuid(1), price: 1 })
    expect(status).toBe(200)
    expect(buyCalls[0]).toMatchObject({ p_item_id: 'tophat', p_price: 500, p_user_id: KID, p_device_id: DEVICE })
    expect(buyCalls[0].p_memo).toBe('Top hat · 500 sats to bitcoin developers')
    expect(body).toMatchObject({ success: true, owned: ['tophat'], wearing: 'tophat', balance: 500 })
    expect(db.tables.pet_shop_donations).toEqual([expect.objectContaining({ amount: 500, status: 'owed' })])
  })

  it('refuses an unknown item and a missing purchase id', async () => {
    setup()
    expect((await buy({ itemId: 'jetpack', purchaseId: uuid(1) })).status).toBe(404)
    expect((await buy({ itemId: 'tophat' })).status).toBe(400)
    expect(buyCalls).toHaveLength(0)
  })

  it('returns 402 without enough sats', async () => {
    setup({ balance: 100 })
    const { status, body } = await buy({ itemId: 'crown', purchaseId: uuid(1) })
    expect(status).toBe(402)
    expect(body.balance).toBe(100)
    expect(db.tables.pet_shop_purchases).toHaveLength(0)
  })

  it('returns 409 for an item already owned', async () => {
    setup()
    await buy({ itemId: 'party', purchaseId: uuid(1) })
    expect((await buy({ itemId: 'party', purchaseId: uuid(2) })).status).toBe(409)
  })

  it('a retried purchase id charges once', async () => {
    setup()
    await buy({ itemId: 'party', purchaseId: uuid(1) })
    const again = await buy({ itemId: 'party', purchaseId: uuid(1) })
    expect(again.status).toBe(200)
    expect(db.tables.profiles[0].balance).toBe(700)
    expect(db.tables.pet_shop_donations).toHaveLength(1)
  })

  it('rejects a wrong secret and an unpaired pet', async () => {
    setup()
    expect((await buy({ itemId: 'party', purchaseId: uuid(1) }, 'b'.repeat(64))).status).toBe(401)
    setup({ status: 'unpaired' })
    expect((await buy({ itemId: 'party', purchaseId: uuid(1) })).status).toBe(401)
    expect(buyCalls).toHaveLength(0)
  })

  it('wears only owned items, and takes them off with null', async () => {
    setup()
    expect((await wear({ itemId: 'crown' })).status).toBe(403)
    await buy({ itemId: 'party', purchaseId: uuid(1) })
    await buy({ itemId: 'bowtie', purchaseId: uuid(2) })
    expect((await wear({ itemId: 'party' })).body.wearing).toBe('party')
    expect((await wear({ itemId: null })).body.wearing).toBeNull()
    expect((await wear({ itemId: 'jetpack' })).status).toBe(404)
  })
})
