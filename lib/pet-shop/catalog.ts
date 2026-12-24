/**
 * The Satoshi Pet shop (the pet's Shop menu).
 *
 * Hats and accessories sold in the pet's Shop menu for pet coins, like food
 * (no bitcoin moves). Prices come only from this list; the pet sends an item
 * id and never a price. Keep the ids and prices in step with the firmware,
 * which draws each item and shows the price before asking.
 *
 * Three lists:
 *  - STARTER_ITEMS, always in the shop. Trim or extend by editing it.
 *  - MONTHLY_ITEMS, one a month. Each is in the shop (and buyable) for
 *    MONTHLY_WINDOW months from its month, then leaves it. Months are
 *    calendar months in UTC.
 *  - RETIRED_ITEMS, no longer sold (they may come back as monthly items).
 *  - EXCLUSIVE_ITEMS, never sold: only granted (the ambassador rosette, for
 *    referring a friend; see supabase/migrations/20261224010000_referrals.sql).
 * Whatever a kid bought stays owned and wearable, whichever list it's in.
 */

export type ShopItemKind = "hat" | "glasses" | "neck" | "ear"

export type ShopItem = {
  id: string
  name: string
  price: number
  kind: ShopItemKind
  month?: string
  retired?: boolean
  /** Never sold: only granted by the server (price 0) */
  exclusive?: boolean
}

export const STARTER_ITEMS: readonly ShopItem[] = [
  { id: "party", name: "Party hat", price: 300, kind: "hat" },
  { id: "bowtie", name: "Bow tie", price: 350, kind: "neck" },
  { id: "shades", name: "Sunglasses", price: 600, kind: "glasses" },
  { id: "wizard", name: "Wizard hat", price: 800, kind: "hat" },
  { id: "crown", name: "Crown", price: 2000, kind: "hat" },
]

export const RETIRED_ITEMS: readonly ShopItem[] = ([
  { id: "tophat", name: "Top hat", price: 500, kind: "hat" },
  { id: "beanie", name: "Beanie", price: 400, kind: "hat" },
  { id: "cowboy", name: "Cowboy hat", price: 700, kind: "hat" },
  { id: "heartglasses", name: "Heart glasses", price: 600, kind: "glasses" },
  { id: "scarf", name: "Scarf", price: 450, kind: "neck" },
] as ShopItem[]).map((i) => ({ ...i, retired: true }))

/**
 * Granted, never sold. "ambassador": a medal for a kid whose referral link
 * sold a Satoshi Pet; the pet draws the kid's referral count on it (device
 * config `referralCount`). The id is also fixed in the database (a
 * pet_shop_purchases row for it must have price 0, and the shop refuses
 * price 0), so it can't be bought.
 */
export const AMBASSADOR_ITEM_ID = "ambassador"
export const EXCLUSIVE_ITEMS: readonly ShopItem[] = [
  { id: AMBASSADOR_ITEM_ID, name: "Ambassador rosette", price: 0, kind: "neck", exclusive: true },
]

export const MONTHLY_PRICE = 800
export const MONTHLY_WINDOW = 6

export const MONTHLY_ITEMS: readonly ShopItem[] = ([
  { id: "santa", name: "Santa hat", kind: "hat", month: "2026-12" },
  { id: "newyear", name: "New Year hat", kind: "hat", month: "2027-01" },
  { id: "rose", name: "Rose", kind: "ear", month: "2027-02" },
  { id: "shamrock", name: "Shamrock hat", kind: "hat", month: "2027-03" },
  { id: "bunnyears", name: "Bunny ears", kind: "hat", month: "2027-04" },
  { id: "flowercrown", name: "Flower crown", kind: "hat", month: "2027-05" },
  { id: "sunhat", name: "Sun hat", kind: "hat", month: "2027-06" },
  { id: "starglasses", name: "Star glasses", kind: "glasses", month: "2027-07" },
  { id: "snorkel", name: "Snorkel mask", kind: "glasses", month: "2027-08" },
  { id: "schoolcap", name: "School cap", kind: "hat", month: "2027-09" },
  { id: "witch", name: "Witch hat", kind: "hat", month: "2027-10" },
  { id: "leafscarf", name: "Leaf scarf", kind: "neck", month: "2027-11" },
] as Omit<ShopItem, "price">[]).map((i) => ({ ...i, price: MONTHLY_PRICE }))

/** Every item there has ever been (for what's owned and worn) */
export const SHOP_ITEMS: readonly ShopItem[] = [...STARTER_ITEMS, ...MONTHLY_ITEMS, ...RETIRED_ITEMS, ...EXCLUSIVE_ITEMS]

const monthIndex = (ym: string) => {
  const [y, m] = ym.split("-").map(Number)
  return y * 12 + (m - 1)
}
const nowMonth = (now: Date) => now.getUTCFullYear() * 12 + now.getUTCMonth()

/** The monthly item for the current month, if any */
export function currentMonthlyItem(now: Date = new Date()): ShopItem | null {
  return MONTHLY_ITEMS.find((i) => monthIndex(i.month!) === nowMonth(now)) ?? null
}

/** Is this item for sale now? Starters always; a monthly item for MONTHLY_WINDOW months from its month; retired and exclusive never */
export function isForSale(item: ShopItem, now: Date = new Date()): boolean {
  if (item.retired || item.exclusive || item.price <= 0) return false
  if (!item.month) return true
  const age = nowMonth(now) - monthIndex(item.month)
  return age >= 0 && age < MONTHLY_WINDOW
}

/** What the shop sells now: monthly items in their window (newest first), then the starters */
export function shopItemsForSale(now: Date = new Date()): ShopItem[] {
  const monthly = MONTHLY_ITEMS.filter((i) => isForSale(i, now)).sort((a, b) => monthIndex(b.month!) - monthIndex(a.month!))
  return [...monthly, ...STARTER_ITEMS]
}

/** The catalog item for an id from a device (any item ever sold), or null when it isn't one. */
export function getShopItem(id: unknown): ShopItem | null {
  if (typeof id !== "string") return null
  return SHOP_ITEMS.find((item) => item.id === id) ?? null
}
