// Copies the pet shop's item art from the Satoshi Pet firmware into
// lib/pet-shop/item-art.json, so the website draws a pet's worn item exactly
// as the pet does (lib/pet-shop/pet-art.ts).
//
//   node scripts/gen-shop-item-art.mjs <path to satoshipet-firmware>
//
// Reads satoshi_pet_heltec/shop_items.h and shop_monthly.h: each item's
// size, where it's worn (head / eyes / neck), its nudge, and its "on" and
// "mask" XBM bitmaps (rows of (w+7)/8 bytes, least significant bit leftmost).
import { readFileSync, writeFileSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const fw = process.argv[2]
if (!fw) {
  console.error("usage: node scripts/gen-shop-item-art.mjs <satoshipet-firmware dir>")
  process.exit(1)
}
const dir = join(fw, "satoshi_pet_heltec")
const src = ["shop_items.h", "shop_monthly.h"].map((f) => readFileSync(join(dir, f), "utf8")).join("\n")

const arrays = {}
for (const m of src.matchAll(/static const uint8_t (\w+)\[\] PROGMEM = \{([^}]*)\}/g)) {
  arrays[m[1]] = m[2].split(",").map((s) => parseInt(s.trim(), 16)).filter((n) => !Number.isNaN(n))
}
const hex = (name) => Buffer.from(arrays[name]).toString("hex")

const WEAR = { WEAR_HEAD: "head", WEAR_EYES: "eyes", WEAR_NECK: "neck" }
const items = {}
for (const m of src.matchAll(/\{"(\w+)", "[^"]*", (\d+), (\d+), (WEAR_\w+), (-?\d+), (-?\d+), (\w+), (\w+)\}/g)) {
  const [, id, w, h, wear, dx, dy, on, mask] = m
  items[id] = { w: +w, h: +h, wear: WEAR[wear], dx: +dx, dy: +dy, on: hex(on), mask: hex(mask) }
}
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "lib", "pet-shop", "item-art.json")
writeFileSync(out, JSON.stringify(items) + "\n")
console.log(`${Object.keys(items).length} items -> ${out}`)
