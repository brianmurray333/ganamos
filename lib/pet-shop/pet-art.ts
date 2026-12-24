/**
 * A pet wearing its shop item, drawn the way the pet draws it (firmware
 * shop.cpp: measureAnchors, artPosition, drawPetWearing), as SVG paths for
 * the website. Server-side: the frame and item data stay off the browser;
 * only the finished paths are sent.
 *
 * The item art comes from the firmware (lib/pet-shop/item-art.json, made by
 * scripts/gen-shop-item-art.mjs). An item the art doesn't have yet (e.g. a
 * new one, or the ambassador rosette until its art exists) is left off, as on
 * a pet whose firmware can't draw it.
 */
import PET_FRAMES from "@/lib/pet-stickers/pet-frames.json"
import { petKindFromType, type PetKind } from "@/lib/pet-stickers"
import ITEM_ART from "./item-art.json"

type FrameSet = { w: number; h: number; f: string[] }
type ItemArt = { w: number; h: number; wear: "head" | "eyes" | "neck"; dx: number; dy: number; on: string; mask: string }

const FRAMES = PET_FRAMES as unknown as Record<PetKind, Record<"default", FrameSet>>
const ITEMS = ITEM_ART as unknown as Record<string, ItemArt>

/** The pet's happy (idle) animation frames, all the same size, as SVG path data in pixel units */
export interface PetArt {
  w: number
  h: number
  frames: string[]
}

function bitmap(hex: string, w: number, h: number): Uint8Array {
  const rb = (w + 7) >> 3
  const bytes = Buffer.from(hex, "hex")
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) out[y * w + x] = (bytes[y * rb + (x >> 3)] >> (x & 7)) & 1
  return out
}

function anchors(f: Uint8Array, w: number, h: number, kind: PetKind) {
  let minx = w, maxx = 0, maxy = 0
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (f[y * w + x]) {
        minx = Math.min(minx, x)
        maxx = Math.max(maxx, x)
        maxy = Math.max(maxy, y)
      }
  const cx = (minx + maxx + 1) >> 1
  let top = h
  for (let y = 0; y < h && top === h; y++)
    for (let x = cx - 3; x <= cx + 3; x++)
      if (x >= 0 && x < w && f[y * w + x]) {
        top = y
        break
      }
  const eyeAt =
    kind === "owl" ? 0.3 : kind === "bunny" ? 0.55 : kind === "dog" ? 0.36 : kind === "fox" || kind === "bear" || kind === "squirrel" ? 0.42 : 0.4
  return {
    cx,
    top,
    eye: top + Math.round((maxy - top) * eyeAt),
    neck: kind === "owl" ? top + Math.round((maxy - top) * 0.55) : maxy,
  }
}

/** The SVG path of a pet (and its item, if the art has it), cropped to what's drawn */
export function petWearingArt(petType: unknown, itemId: string | null | undefined): PetArt {
  const kind = petKindFromType(petType)
  const set = FRAMES[kind].default
  const { w, h } = set
  const f0 = bitmap(set.f[0], w, h)
  const a = anchors(f0, w, h, kind)
  const art = itemId ? ITEMS[itemId] : undefined

  // Room above the head for a hat (drawPetWearing)
  const above = art && art.wear === "head" ? Math.max(0, art.h - 4 - a.top) : 0
  const below = art && art.wear === "neck" ? Math.max(0, a.neck + art.dy + art.h - h) : 0
  const BW = Math.max(64, w + 8)
  const BH = h + above + below
  const px = (BW - w) >> 1
  const py = above

  // Every frame of the happy (idle) cycle, as the pet plays it
  const grids = set.f.map((_: unknown, fi: number) => {
    const g = new Uint8Array(BW * BH)
    const f = bitmap(set.f[fi], w, h)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (f[y * w + x]) g[(py + y) * BW + px + x] = 1
    if (art) {
      const x0 = px + a.cx - (art.w >> 1) + art.dx
      const y0 =
        art.wear === "head" ? py + a.top - art.h + 4 : art.wear === "eyes" ? py + a.eye - 5 + art.dy : py + a.neck + art.dy
      const mask = bitmap(art.mask, art.w, art.h)
      const on = bitmap(art.on, art.w, art.h)
      for (const [bits, v] of [[mask, 0], [on, 1]] as const)
        for (let j = 0; j < art.h; j++)
          for (let i = 0; i < art.w; i++) {
            const X = x0 + i, Y = y0 + j
            if (bits[j * art.w + i] && X >= 0 && X < BW && Y >= 0 && Y < BH) g[Y * BW + X] = v
          }
    }
    return g
  })

  // One box for both frames, so they line up
  let x0 = BW, x1 = -1, y0 = BH, y1 = -1
  for (const g of grids)
    for (let y = 0; y < BH; y++)
      for (let x = 0; x < BW; x++)
        if (g[y * BW + x]) {
          x0 = Math.min(x0, x); x1 = Math.max(x1, x)
          y0 = Math.min(y0, y); y1 = Math.max(y1, y)
        }
  if (x1 < 0) return { w: 1, h: 1, frames: [""] }

  const path = (g: Uint8Array) => {
    let s = ""
    for (let y = y0; y <= y1; y++) {
      let x = x0
      while (x <= x1) {
        if (!g[y * BW + x]) {
          x++
          continue
        }
        const st = x
        while (x <= x1 && g[y * BW + x]) x++
        s += `M${st - x0} ${y - y0}h${x - st}v1h-${x - st}z`
      }
    }
    return s
  }
  return { w: x1 - x0 + 1, h: y1 - y0 + 1, frames: grids.map(path) }
}

/** Whether the site can draw this item on a pet */
export function hasItemArt(itemId: string | null | undefined): boolean {
  return !!itemId && !!ITEMS[itemId]
}
