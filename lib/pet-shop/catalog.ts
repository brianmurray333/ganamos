/**
 * The Satoshi Pet shop (the pet's Shop menu).
 *
 * Hats and accessories sold in the pet's Shop menu for pet coins, like food
 * (no bitcoin moves). Prices come only from this list; the pet sends an item
 * id and never a price. Keep the ids and prices in step with the firmware,
 * which draws each item and shows the price before asking.
 *
 * Four lists:
 *  - STARTER_ITEMS, always in the shop. Trim or extend by editing it.
 *  - WEEKLY_ITEMS, a new one every week. Each has a release date (a Monday,
 *    UTC) and is in the shop (and buyable) for WEEKLY_WINDOW_WEEKS weeks from
 *    it, then leaves it. So about six of them are on sale at a time, next to
 *    the starters. Holiday items sit on their holiday's week.
 *  - RETIRED_ITEMS, no longer sold (they may come back as weekly items).
 *  - EXCLUSIVE_ITEMS, never sold: only granted (the ambassador rosette, for
 *    referring a friend, see supabase/migrations/20261224010000_referrals.sql;
 *    the feather, for the week's top earner).
 * Whatever a kid bought or was given stays owned and wearable, whichever list
 * it's in.
 */

/**
 * Where an item sits, for grouping and display only (the firmware places each
 * item from its own drawing and ignores this). "mouth": moustache, bubble gum;
 * "back": angel wings.
 */
export type ShopItemKind = "hat" | "glasses" | "neck" | "ear" | "mouth" | "back"

export type ShopItem = {
  id: string
  name: string
  price: number
  kind: ShopItemKind
  /** Weekly items: the Monday (UTC, YYYY-MM-DD) it comes into the shop */
  release?: string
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
/**
 * "feather": a feather in the cap for the kid in a family who earned the most
 * that week, granted by the weekly top-earner job (worn or not, like any item).
 */
export const FEATHER_ITEM_ID = "feather"
export const EXCLUSIVE_ITEMS: readonly ShopItem[] = [
  { id: AMBASSADOR_ITEM_ID, name: "Ambassador rosette", price: 0, kind: "neck", exclusive: true },
  { id: FEATHER_ITEM_ID, name: "Feather", price: 0, kind: "hat", exclusive: true },
]

/** What a weekly item costs, unless it names its own price */
export const WEEKLY_PRICE = 800
/** How many weeks a weekly item stays in the shop from its release */
export const WEEKLY_WINDOW_WEEKS = 6

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_MS = 7 * DAY_MS

/**
 * One new item every Monday, in order, with no gaps. Holiday items are on
 * the week that holds the holiday; the rest alternate where they sit (head,
 * eyes, neck...) for variety. Every item here must also be drawn by the
 * firmware, which skips ids it can't draw.
 *
 * TODO: "banana" (Banana peel) is held back until its drawing is settled;
 * add it to the end of the list (the next Monday) once it is.
 */
export const WEEKLY_ITEMS: readonly ShopItem[] = ([
  { id: "santa", name: "Santa hat", kind: "hat", release: "2026-12-21" },  // Christmas
  { id: "newyear", name: "New Year hat", kind: "hat", release: "2026-12-28" },  // New Year's Day
  { id: "headphones", name: "Headphones", kind: "glasses", release: "2027-01-04" },
  { id: "icecream", name: "Ice cream", kind: "hat", release: "2027-01-11", price: 2000 },
  { id: "monocle", name: "Monocle", kind: "glasses", release: "2027-01-18" },
  { id: "viking", name: "Viking helmet", kind: "hat", release: "2027-01-25" },
  { id: "necktie", name: "Tie", kind: "neck", release: "2027-02-01" },
  { id: "rose", name: "Rose", kind: "ear", release: "2027-02-08" },  // Valentine's Day
  { id: "pirate", name: "Pirate hat", kind: "hat", release: "2027-02-15" },
  { id: "cucumber", name: "Cucumbers", kind: "glasses", release: "2027-02-22" },
  { id: "buckethat", name: "Bucket hat", kind: "hat", release: "2027-03-01" },
  { id: "moustache", name: "Moustache", kind: "mouth", release: "2027-03-08" },
  { id: "shamrock", name: "Shamrock hat", kind: "hat", release: "2027-03-15" },  // St Patrick's Day
  { id: "bunnyears", name: "Bunny ears", kind: "hat", release: "2027-03-22" },  // Easter
  { id: "aviators", name: "Aviators", kind: "glasses", release: "2027-03-29" },
  { id: "propeller", name: "Propeller cap", kind: "hat", release: "2027-04-05" },
  { id: "btc", name: "Bitcoin necklace", kind: "neck", release: "2027-04-12" },
  { id: "unicorn", name: "Unicorn horn", kind: "hat", release: "2027-04-19" },
  { id: "cateye", name: "Cat-eye glasses", kind: "glasses", release: "2027-04-26" },
  { id: "flowercrown", name: "Flower crown", kind: "hat", release: "2027-05-03" },
  { id: "hairbow", name: "Bow", kind: "ear", release: "2027-05-10" },
  { id: "gradcap", name: "Grad cap", kind: "hat", release: "2027-05-17" },
  { id: "eyepatch", name: "Eye patch", kind: "glasses", release: "2027-05-24" },
  { id: "bubble", name: "Bubble gum", kind: "mouth", release: "2027-05-31" },
  { id: "sunhat", name: "Sun hat", kind: "hat", release: "2027-06-07" },
  { id: "lei", name: "Flower lei", kind: "neck", release: "2027-06-14" },
  { id: "scuba", name: "Scuba mask", kind: "glasses", release: "2027-06-21" },
  { id: "sharkfin", name: "Shark fin", kind: "hat", release: "2027-06-28" },
  { id: "starglasses", name: "Star glasses", kind: "glasses", release: "2027-07-05" },
  { id: "halo", name: "Halo", kind: "hat", release: "2027-07-12" },
  { id: "wings", name: "Angel wings", kind: "back", release: "2027-07-19" },
  { id: "sombrero", name: "Sombrero", kind: "hat", release: "2027-07-26" },
  { id: "snorkel", name: "Snorkel mask", kind: "glasses", release: "2027-08-02" },
  { id: "frog", name: "Frog hat", kind: "hat", release: "2027-08-09" },
  { id: "glasses3d", name: "3D glasses", kind: "glasses", release: "2027-08-16" },
  { id: "fez", name: "Fez", kind: "hat", release: "2027-08-23" },
  { id: "medal", name: "Gold medal", kind: "neck", release: "2027-08-30" },
  { id: "schoolcap", name: "School cap", kind: "hat", release: "2027-09-06" },
  { id: "nerd", name: "Nerd glasses", kind: "glasses", release: "2027-09-13" },
  { id: "chef", name: "Chef hat", kind: "hat", release: "2027-09-20" },
  { id: "astronaut", name: "Astronaut helmet", kind: "glasses", release: "2027-09-27" },
  { id: "ranger", name: "Ranger hat", kind: "hat", release: "2027-10-04" },
  { id: "heromask", name: "Hero mask", kind: "glasses", release: "2027-10-11" },
  { id: "skullcap", name: "Skull cap", kind: "hat", release: "2027-10-18" },
  { id: "witch", name: "Witch hat", kind: "hat", release: "2027-10-25" },  // Halloween
  { id: "vr", name: "VR headset", kind: "glasses", release: "2027-11-01" },
  { id: "hardhat", name: "Hard hat", kind: "hat", release: "2027-11-08" },
  { id: "beret", name: "Beret", kind: "hat", release: "2027-11-15" },
  { id: "leafscarf", name: "Leaf scarf", kind: "neck", release: "2027-11-22" },  // Thanksgiving
  { id: "firehelmet", name: "Fire helmet", kind: "hat", release: "2027-11-29" },
  { id: "earmuffs", name: "Earmuffs", kind: "glasses", release: "2027-12-06" },
  { id: "tiara", name: "Tiara", kind: "hat", release: "2027-12-13" },
  { id: "antlers", name: "Antlers", kind: "hat", release: "2027-12-20" },
  { id: "knight", name: "Knight helmet", kind: "glasses", release: "2027-12-27" },
  { id: "cupcake", name: "Cupcake", kind: "hat", release: "2028-01-03" },
  { id: "bee", name: "Bee antennae", kind: "hat", release: "2028-01-10" },
  { id: "ninja", name: "Ninja band", kind: "glasses", release: "2028-01-17" },
  { id: "pizza", name: "Pizza slice", kind: "hat", release: "2028-01-24" },
  { id: "rainbow", name: "Rainbow band", kind: "hat", release: "2028-01-31" },
  { id: "goggles", name: "Pilot goggles", kind: "glasses", release: "2028-02-07" },
  { id: "dino", name: "Dino spikes", kind: "hat", release: "2028-02-14" },
] as (Omit<ShopItem, "price"> & { price?: number })[]).map((i) => ({ ...i, price: i.price ?? WEEKLY_PRICE }))

/** Every item there has ever been (for what's owned and worn) */
export const SHOP_ITEMS: readonly ShopItem[] = [...STARTER_ITEMS, ...WEEKLY_ITEMS, ...RETIRED_ITEMS, ...EXCLUSIVE_ITEMS]

/** A release date's start, in ms (midnight UTC) */
const releaseMs = (release: string) => Date.parse(`${release}T00:00:00Z`)

/** The weekly item released this week (Monday to Sunday, UTC), if any */
export function currentWeeklyItem(now: Date = new Date()): ShopItem | null {
  const t = now.getTime()
  return WEEKLY_ITEMS.find((i) => t >= releaseMs(i.release!) && t < releaseMs(i.release!) + WEEK_MS) ?? null
}

/** @deprecated The shop is weekly now: currentWeeklyItem */
export const currentMonthlyItem = currentWeeklyItem

/** Is this item for sale now? Starters always; a weekly item for WEEKLY_WINDOW_WEEKS weeks from its release; retired and exclusive never */
export function isForSale(item: ShopItem, now: Date = new Date()): boolean {
  if (item.retired || item.exclusive || item.price <= 0) return false
  if (!item.release) return true
  const age = now.getTime() - releaseMs(item.release)
  return age >= 0 && age < WEEKLY_WINDOW_WEEKS * WEEK_MS
}

/** What the shop sells now: weekly items in their window (newest first), then the starters */
export function shopItemsForSale(now: Date = new Date()): ShopItem[] {
  const weekly = WEEKLY_ITEMS.filter((i) => isForSale(i, now)).sort((a, b) => releaseMs(b.release!) - releaseMs(a.release!))
  return [...weekly, ...STARTER_ITEMS]
}

/** The catalog item for an id from a device (any item ever sold), or null when it isn't one. */
export function getShopItem(id: unknown): ShopItem | null {
  if (typeof id !== "string") return null
  return SHOP_ITEMS.find((item) => item.id === id) ?? null
}
