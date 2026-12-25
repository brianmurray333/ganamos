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
import {
  shopItemsForSale, isForSale, currentWeeklyItem, currentMonthlyItem, getShopItem, SHOP_ITEMS, STARTER_ITEMS, WEEKLY_ITEMS,
  WEEKLY_PRICE, WEEKLY_WINDOW_WEEKS, EXCLUSIVE_ITEMS,
} from '@/lib/pet-shop/catalog'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const KID = 'kid-1'
const SECRET = 'a'.repeat(64)
let DEVICE = ''
let n = 0
let db: FakeSupabase
let buyCalls: any[]

const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`

function setup({ coins = 1000, status = 'paired', secret = SECRET, kid = 'active' } = {}) {
  DEVICE = uuid(1000 + ++n)
  buyCalls = []
  db = createFakeSupabase({
    devices: [{ id: DEVICE, user_id: KID, pet_name: 'Biscuit', status, game_secret_hash: hashGameSecret(secret) }],
    profiles: [{ id: KID, balance: 5000, pet_coins: coins, status: kid }],
    pet_shop_purchases: [],
    pet_shop_donations: [],
    pet_outfits: [],
    transactions: [],
  }).install()
  db.rpcHandlers.pet_shop_buy = (a: any) => {
    buyCalls.push(a)
    const profile = db.tables.profiles.find((p: any) => p.id === a.p_user_id)!
    // Only an active account spends coins (20261225000000_coin_rules.sql)
    if ((profile.status ?? 'active') !== 'active') return { data: { ok: false, reason: 'account_inactive' }, error: null }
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

  it('refuses a suspended account (403) and takes no coins', async () => {
    setup({ kid: 'suspended' })
    const { status, body } = await buy({ itemId: 'wizard', purchaseId: uuid(1) })
    expect(status).toBe(403)
    expect(body.success).toBe(false)
    expect(db.tables.profiles[0].pet_coins).toBe(1000)
    expect(db.tables.pet_shop_purchases).toEqual([])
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

  it('refuses items no longer sold (retired, or a weekly item past its window) with 410', async () => {
    setup({ coins: 5000 })
    expect((await buy({ itemId: 'tophat', purchaseId: uuid(1) })).status).toBe(410)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-02-03T12:00:00Z'))
    expect((await buy({ itemId: 'santa', purchaseId: uuid(2) })).status).toBe(410)  // Dec 21 + 6 weeks
    expect((await buy({ itemId: 'newyear', purchaseId: uuid(3) })).status).toBe(200)  // Dec 28, its last week
    expect((await buy({ itemId: 'rose', purchaseId: uuid(4) })).status).toBe(410)  // not out until Feb 8
    vi.useRealTimers()
    expect(buyCalls.map((c: any) => c.p_item_id)).toEqual(['newyear'])
  })

  it('returns the first result for a retried purchase of an item that has since left the shop', async () => {
    setup()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-01-31T23:00:00Z'))  // santa's last day (Sunday, UTC)
    expect((await buy({ itemId: 'santa', purchaseId: uuid(1) })).status).toBe(200)
    vi.setSystemTime(new Date('2027-02-01T01:00:00Z'))  // gone
    const again = await buy({ itemId: 'santa', purchaseId: uuid(1) })
    expect(again.status).toBe(200)
    expect(again.body).toMatchObject({ success: true, owned: ['santa'] })
    expect((await buy({ itemId: 'santa', purchaseId: uuid(2) })).status).toBe(410)  // a new purchase
    vi.useRealTimers()
    expect(buyCalls).toHaveLength(1)
  })

  it('charges 2000 for the ice cream and 800 for other weekly items', async () => {
    setup({ coins: 3000 })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-01-12T12:00:00Z'))
    expect((await buy({ itemId: 'icecream', purchaseId: uuid(1), price: 800 })).status).toBe(200)
    expect((await buy({ itemId: 'headphones', purchaseId: uuid(2) })).status).toBe(200)
    vi.useRealTimers()
    expect(buyCalls.map((c: any) => [c.p_item_id, c.p_price])).toEqual([['icecream', 2000], ['headphones', 800]])
    expect(db.tables.profiles[0].pet_coins).toBe(200)
  })

  it('lists the weekly items with their release date and names this week\'s item', async () => {
    setup()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-01-20T12:00:00Z'))
    const { body } = await json(await GET(req('/api/device/shop')))
    vi.useRealTimers()
    expect(body.newItem).toBe('monocle')
    expect(body.items[0]).toEqual({ id: 'monocle', name: 'Monocle', price: 800, kind: 'glasses', release: '2027-01-18' })
    expect(body.items.find((i: any) => i.id === 'icecream')).toMatchObject({ price: 2000, release: '2027-01-11' })
    expect(body.items.find((i: any) => i.id === 'party')).toEqual({ id: 'party', name: 'Party hat', price: 300, kind: 'hat' })
  })

  it('keeps items bought before they left the shop wearable', async () => {
    setup()
    db.tables.pet_shop_purchases.push({ user_id: KID, item_id: 'tophat', client_purchase_id: uuid(9), price: 500 })
    expect((await wear({ itemId: 'tophat' })).body.wearing).toBe('tophat')
  })
})

describe.each(['ambassador', 'feather'])('the %s (granted, never sold)', (id) => {
  it('is in the catalog but never for sale, and not in the shop list', async () => {
    const item = getShopItem(id)!
    expect(item).toMatchObject({ id, exclusive: true, price: 0 })
    expect(isForSale(item)).toBe(false)
    for (const day of ['2026-12-24', '2027-06-15', '2028-02-20', '2030-01-15']) {
      expect(shopItemsForSale(new Date(`${day}T12:00:00Z`)).map((i) => i.id)).not.toContain(id)
    }
    setup()
    const { body } = await json(await GET(req('/api/device/shop')))
    expect(body.items.map((i: any) => i.id)).not.toContain(id)
  })

  it("can't be bought, whatever price or purchase id is sent", async () => {
    setup({ coins: 1_000_000 })
    for (const body of [
      { itemId: id, purchaseId: uuid(1) },
      { itemId: id, purchaseId: uuid(2), price: 0 },
      { itemId: id, purchaseId: uuid(3), price: 99999 },
    ]) {
      const { status } = await buy(body)
      expect(status).toBe(403)
    }
    expect(buyCalls).toHaveLength(0)
    expect(db.tables.pet_shop_purchases).toHaveLength(0)
    expect(db.tables.profiles[0].pet_coins).toBe(1_000_000)
  })

  it(id === 'feather'
    ? 'is never worn as the item: it is an overlay, switched on and off by /shop/feather'
    : 'is wearable once granted, and is what the pet reports wearing', async () => {
    setup()
    db.tables.pet_shop_purchases.push({ id: 'g1', user_id: KID, item_id: id, client_purchase_id: uuid(9), price: 0 })
    const { status, body } = await wear({ itemId: id })
    if (id === 'feather') {
      expect(status).toBe(400)
      return
    }
    expect(status).toBe(200)
    expect(body).toMatchObject({ wearing: id })
    expect(body.owned).toContain(id)
  })

  it('cannot be worn before it is granted', async () => {
    setup()
    expect((await wear({ itemId: id })).status).toBeGreaterThanOrEqual(400)
  })
})

describe('the weekly shop calendar', () => {
  const at = (d: string) => new Date(d)
  const DAY = 24 * 60 * 60 * 1000
  const releaseOf = (id: string) => WEEKLY_ITEMS.find((i) => i.id === id)!.release!
  const weekly = (d: string) => shopItemsForSale(at(d)).filter((i) => i.release).map((i) => i.id)
  const starters = STARTER_ITEMS.map((i) => i.id)

  it('releases one item every Monday, with no gaps or repeats, from this week to the end of the list', () => {
    expect(WEEKLY_ITEMS.length).toBeGreaterThan(50)
    expect(WEEKLY_ITEMS[0]).toMatchObject({ id: 'santa', release: '2026-12-21' })
    WEEKLY_ITEMS.forEach((item, i) => {
      expect(item.release).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(new Date(`${item.release}T00:00:00Z`).getUTCDay()).toBe(1)  // a Monday
      if (i > 0) expect(Date.parse(item.release!) - Date.parse(WEEKLY_ITEMS[i - 1].release!)).toBe(7 * DAY)
    })
    expect(new Set(WEEKLY_ITEMS.map((i) => i.release)).size).toBe(WEEKLY_ITEMS.length)
    expect(new Set(SHOP_ITEMS.map((i) => i.id)).size).toBe(SHOP_ITEMS.length)  // no id twice, in any list
    // Every week from now to the last release has its item
    const last = Date.parse(WEEKLY_ITEMS[WEEKLY_ITEMS.length - 1].release!)
    for (let t = Date.parse('2026-12-24T12:00:00Z'); t < last + 7 * DAY; t += 7 * DAY) {
      expect(currentWeeklyItem(new Date(t))).not.toBeNull()
    }
    expect(currentWeeklyItem(new Date(last + 7 * DAY))).toBeNull()
  })

  it('puts the holiday items on their holiday\'s week', () => {
    const holidays: [string, string][] = [
      ['santa', '2026-12-25'],      // Christmas
      ['newyear', '2027-01-01'],    // New Year's Day
      ['rose', '2027-02-14'],       // Valentine's Day
      ['shamrock', '2027-03-17'],   // St Patrick's Day
      ['bunnyears', '2027-03-28'],  // Easter 2027
      ['witch', '2027-10-31'],      // Halloween
      ['leafscarf', '2027-11-25'],  // Thanksgiving (US)
    ]
    for (const [id, day] of holidays) {
      expect(currentWeeklyItem(at(`${day}T12:00:00Z`))?.id).toBe(id)
    }
    for (const [id, month] of [['flowercrown', '2027-05'], ['sunhat', '2027-06'], ['starglasses', '2027-07'], ['snorkel', '2027-08'], ['schoolcap', '2027-09']]) {
      expect(releaseOf(id).slice(0, 7)).toBe(month)
      expect(Number(releaseOf(id).slice(8))).toBeLessThanOrEqual(7)  // the month's first Monday
    }
  })

  it('opens with the favourites and has every new design, but not the banana yet', () => {
    expect(WEEKLY_ITEMS.slice(2, 6).map((i) => i.id).sort()).toEqual(['headphones', 'icecream', 'monocle', 'viking'])
    const ids = SHOP_ITEMS.map((i) => i.id)
    for (const id of ['hairbow', 'ranger', 'necktie', 'cucumber', 'moustache', 'bubble', 'wings', 'btc', 'glasses3d', 'dino']) {
      expect(ids).toContain(id)
    }
    expect(ids).not.toContain('banana')
    expect(getShopItem('banana')).toBeNull()
    expect(getShopItem('hairbow')?.kind).toBe('ear')
    expect(getShopItem('moustache')?.kind).toBe('mouth')
    expect(getShopItem('bubble')?.kind).toBe('mouth')
    expect(getShopItem('wings')?.kind).toBe('back')
  })

  it('sells a weekly item for 6 weeks from its Monday, newest first, then the five starters', () => {
    expect(WEEKLY_WINDOW_WEEKS).toBe(6)
    expect(currentWeeklyItem(at('2026-12-24T12:00:00Z'))?.id).toBe('santa')
    expect(currentWeeklyItem(at('2026-12-27T23:59:59Z'))?.id).toBe('santa')
    expect(currentWeeklyItem(at('2026-12-28T00:00:00Z'))?.id).toBe('newyear')
    expect(currentMonthlyItem).toBe(currentWeeklyItem)  // the old name still works
    // Today: santa is already on sale (released Monday Dec 21)
    expect(shopItemsForSale(at('2026-12-24T12:00:00Z')).map((i) => i.id)).toEqual(['santa', ...starters])
    expect(isForSale(getShopItem('newyear')!, at('2026-12-27T23:59:59Z'))).toBe(false)  // not yet
    expect(weekly('2027-01-20T12:00:00Z')).toEqual(['monocle', 'icecream', 'headphones', 'newyear', 'santa'])
    // A full window: six weekly items
    expect(weekly('2027-03-17T12:00:00Z')).toEqual(['shamrock', 'moustache', 'buckethat', 'cucumber', 'pirate', 'rose'])
    expect(shopItemsForSale(at('2027-03-17T12:00:00Z')).slice(6).map((i) => i.id)).toEqual(starters)
    expect(weekly('2027-10-31T12:00:00Z')).toEqual(['witch', 'skullcap', 'heromask', 'ranger', 'astronaut', 'chef'])
    // An item's last moment, then gone
    expect(isForSale(getShopItem('santa')!, at('2027-01-31T23:59:59Z'))).toBe(true)
    expect(isForSale(getShopItem('santa')!, at('2027-02-01T00:00:00Z'))).toBe(false)
    // Every week from now on, until the list runs out, has six on sale
    for (let t = Date.parse('2027-01-25T12:00:00Z'); t < Date.parse('2028-02-21T00:00:00Z'); t += 7 * DAY) {
      expect(weekly(new Date(t).toISOString())).toHaveLength(6)
    }
    // After the last release the shop winds down to the starters
    expect(weekly('2028-03-27T12:00:00Z')).toEqual([])
  })

  it('prices weekly items at 800, the ice cream at 2000', () => {
    expect(WEEKLY_PRICE).toBe(800)
    expect(getShopItem('icecream')?.price).toBe(2000)
    expect(WEEKLY_ITEMS.filter((i) => i.price !== 800).map((i) => i.id)).toEqual(['icecream'])
    expect(EXCLUSIVE_ITEMS.map((i) => i.id)).toEqual(['ambassador', 'feather'])
  })
})
