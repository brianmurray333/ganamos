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
import { shopItemsForSale, isForSale, currentMonthlyItem, getShopItem, MONTHLY_ITEMS } from '@/lib/pet-shop/catalog'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const KID = 'kid-1'
const SECRET = 'a'.repeat(64)
let DEVICE = ''
let n = 0
let db: FakeSupabase
let buyCalls: any[]

const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`

function setup({ coins = 1000, status = 'paired', secret = SECRET } = {}) {
  DEVICE = uuid(1000 + ++n)
  buyCalls = []
  db = createFakeSupabase({
    devices: [{ id: DEVICE, user_id: KID, pet_name: 'Biscuit', status, game_secret_hash: hashGameSecret(secret) }],
    profiles: [{ id: KID, balance: 5000, pet_coins: coins }],
    pet_shop_purchases: [],
    pet_shop_donations: [],
    pet_outfits: [],
    transactions: [],
  }).install()
  db.rpcHandlers.pet_shop_buy = (a: any) => {
    buyCalls.push(a)
    const profile = db.tables.profiles.find((p: any) => p.id === a.p_user_id)!
    const repeat = db.tables.pet_shop_purchases.find((p: any) => p.user_id === a.p_user_id && p.client_purchase_id === a.p_client_purchase_id)
    if (repeat) return { data: { ok: true, repeat: true, coins: profile.pet_coins }, error: null }
    if (db.tables.pet_shop_purchases.some((p: any) => p.user_id === a.p_user_id && p.item_id === a.p_item_id))
      return { data: { ok: false, reason: 'owned', coins: profile.pet_coins }, error: null }
    if (profile.pet_coins < a.p_price) return { data: { ok: false, reason: 'insufficient', coins: profile.pet_coins }, error: null }
    profile.pet_coins -= a.p_price
    db.tables.pet_shop_purchases.push({ id: `p${buyCalls.length}`, user_id: a.p_user_id, item_id: a.p_item_id, client_purchase_id: a.p_client_purchase_id, price: a.p_price })
    db.tables.transactions.push({ user_id: a.p_user_id, type: 'internal', amount: -a.p_price, memo: a.p_memo })
    const outfit = db.tables.pet_outfits.find((o: any) => o.user_id === a.p_user_id)
    if (outfit) outfit.item_id = a.p_item_id
    else db.tables.pet_outfits.push({ user_id: a.p_user_id, item_id: a.p_item_id })
    return { data: { ok: true, repeat: false, coins: profile.pet_coins }, error: null }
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
  it('lists the catalog with owned, wearing and coins', async () => {
    setup()
    const { status, body } = await json(await GET(req('/api/device/shop')))
    expect(status).toBe(200)
    expect(body.items.map((i: any) => i.id)).toEqual(shopItemsForSale().map((i) => i.id))
    expect(body).toMatchObject({ owned: [], wearing: null, coins: 1000 })
  })

  it('charges the catalog price, never one from the request, and wears the item', async () => {
    setup()
    const { status, body } = await buy({ itemId: 'wizard', purchaseId: uuid(1), price: 1 })
    expect(status).toBe(200)
    expect(buyCalls[0]).toMatchObject({ p_item_id: 'wizard', p_price: 800, p_user_id: KID, p_device_id: DEVICE })
    expect(body).toMatchObject({ success: true, owned: ['wizard'], wearing: 'wizard', coins: 200 })
    expect(db.tables.pet_shop_donations).toEqual([])  // nothing is donated
    expect(db.tables.profiles[0].balance).toBe(5000)  // and no sats move
  })

  it('refuses an unknown item and a missing purchase id', async () => {
    setup()
    expect((await buy({ itemId: 'jetpack', purchaseId: uuid(1) })).status).toBe(404)
    expect((await buy({ itemId: 'wizard' })).status).toBe(400)
    expect(buyCalls).toHaveLength(0)
  })

  it('returns 402 without enough sats', async () => {
    setup({ coins: 100 })
    const { status, body } = await buy({ itemId: 'crown', purchaseId: uuid(1) })
    expect(status).toBe(402)
    expect(body.coins).toBe(100)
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
    expect(db.tables.profiles[0].pet_coins).toBe(700)
    expect(db.tables.profiles[0].balance).toBe(5000)  // sats never move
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

  it('refuses items no longer sold (retired, or a monthly item past its window) with 410', async () => {
    setup()
    expect((await buy({ itemId: 'tophat', purchaseId: uuid(1) })).status).toBe(410)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-06-15T12:00:00Z'))
    expect((await buy({ itemId: 'santa', purchaseId: uuid(2) })).status).toBe(410)  // Dec 2026 + 6 months
    expect((await buy({ itemId: 'newyear', purchaseId: uuid(3) })).status).toBe(200)  // Jan 2027, still in
    vi.useRealTimers()
    expect(buyCalls.map((c: any) => c.p_item_id)).toEqual(['newyear'])
  })

  it('returns the first result for a retried purchase of an item that has since left the shop', async () => {
    setup()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-05-31T23:00:00Z'))  // santa's last month
    expect((await buy({ itemId: 'santa', purchaseId: uuid(1) })).status).toBe(200)
    vi.setSystemTime(new Date('2027-06-01T01:00:00Z'))  // gone
    const again = await buy({ itemId: 'santa', purchaseId: uuid(1) })
    expect(again.status).toBe(200)
    expect(again.body).toMatchObject({ success: true, owned: ['santa'] })
    expect((await buy({ itemId: 'santa', purchaseId: uuid(2) })).status).toBe(410)  // a new purchase
    vi.useRealTimers()
    expect(buyCalls).toHaveLength(1)
  })

  it('keeps items bought before they left the shop wearable', async () => {
    setup()
    db.tables.pet_shop_purchases.push({ user_id: KID, item_id: 'tophat', client_purchase_id: uuid(9), price: 500 })
    expect((await wear({ itemId: 'tophat' })).body.wearing).toBe('tophat')
  })
})

describe('the ambassador rosette (granted for referrals, never sold)', () => {
  it('is in the catalog but never for sale, and not in the shop list', async () => {
    const item = getShopItem('ambassador')!
    expect(item).toMatchObject({ id: 'ambassador', exclusive: true, price: 0 })
    expect(isForSale(item)).toBe(false)
    for (const month of ['2026-12', '2027-06', '2030-01']) {
      expect(shopItemsForSale(new Date(`${month}-15T12:00:00Z`)).map((i) => i.id)).not.toContain('ambassador')
    }
    setup()
    const { body } = await json(await GET(req('/api/device/shop')))
    expect(body.items.map((i: any) => i.id)).not.toContain('ambassador')
  })

  it("can't be bought, whatever price or purchase id is sent", async () => {
    setup({ coins: 1_000_000 })
    for (const body of [
      { itemId: 'ambassador', purchaseId: uuid(1) },
      { itemId: 'ambassador', purchaseId: uuid(2), price: 0 },
      { itemId: 'ambassador', purchaseId: uuid(3), price: 99999 },
    ]) {
      const { status } = await buy(body)
      expect(status).toBe(403)
    }
    expect(buyCalls).toHaveLength(0)
    expect(db.tables.pet_shop_purchases).toHaveLength(0)
    expect(db.tables.profiles[0].pet_coins).toBe(1_000_000)
  })

  it('is wearable once granted, and is what the pet reports wearing', async () => {
    setup()
    expect((await wear({ itemId: 'ambassador' })).status).toBe(403) // not owned yet
    db.tables.pet_shop_purchases.push({ id: 'g1', user_id: KID, item_id: 'ambassador', client_purchase_id: uuid(9), price: 0 })
    const { status, body } = await wear({ itemId: 'ambassador' })
    expect(status).toBe(200)
    expect(body).toMatchObject({ wearing: 'ambassador' })
    expect(body.owned).toContain('ambassador')
  })
})

describe('shop catalog months', () => {
  it('sells a monthly item for 6 months from its month, newest first, then the five starters', () => {
    const at = (d: string) => new Date(d)
    expect(currentMonthlyItem(at('2026-12-21T00:00:00Z'))?.id).toBe('santa')
    expect(currentMonthlyItem(at('2027-02-01T00:00:00Z'))?.id).toBe('rose')
    expect(shopItemsForSale(at('2027-03-10T00:00:00Z')).map((i) => i.id)).toEqual(
      ['shamrock', 'rose', 'newyear', 'santa', 'party', 'bowtie', 'shades', 'wizard', 'crown'])
    expect(shopItemsForSale(at('2027-07-01T00:00:00Z')).filter((i) => i.month).map((i) => i.id)).toEqual(
      ['starglasses', 'sunhat', 'flowercrown', 'bunnyears', 'shamrock', 'rose'])
    expect(isForSale(getShopItem('santa')!, at('2026-11-30T00:00:00Z'))).toBe(false)  // not yet
    expect(MONTHLY_ITEMS.every((i) => i.price === 800)).toBe(true)
  })
})
