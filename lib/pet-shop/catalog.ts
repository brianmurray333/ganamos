/**
 * The Satoshi Pet shop (the pet's Shop menu).
 *
 * Hats and accessories sold in the pet's Shop menu for pet coins, like food
 * (no bitcoin moves). Prices come only from this list; the pet sends an item
 * id and never a price. Keep the ids and prices in step with the firmware,
 * which draws each item and shows the price before asking.
 */

export type ShopItemKind = "hat" | "glasses" | "neck"

export type ShopItem = { id: string; name: string; price: number; kind: ShopItemKind }

export const SHOP_ITEMS: readonly ShopItem[] = [
  { id: "party", name: "Party hat", price: 300, kind: "hat" },
  { id: "bowtie", name: "Bow tie", price: 350, kind: "neck" },
  { id: "beanie", name: "Beanie", price: 400, kind: "hat" },
  { id: "scarf", name: "Scarf", price: 450, kind: "neck" },
  { id: "tophat", name: "Top hat", price: 500, kind: "hat" },
  { id: "shades", name: "Sunglasses", price: 600, kind: "glasses" },
  { id: "heartglasses", name: "Heart glasses", price: 600, kind: "glasses" },
  { id: "cowboy", name: "Cowboy hat", price: 700, kind: "hat" },
  { id: "wizard", name: "Wizard hat", price: 800, kind: "hat" },
  { id: "crown", name: "Crown", price: 2000, kind: "hat" },
] as const

/** The catalog item for an id from a device, or null when it isn't one. */
export function getShopItem(id: unknown): ShopItem | null {
  if (typeof id !== "string") return null
  return SHOP_ITEMS.find((item) => item.id === id) ?? null
}
