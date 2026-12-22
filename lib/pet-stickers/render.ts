/**
 * Draws pet stickers on a 128x64 1-bit screen, the same scenes the Satoshi
 * Pet shows (firmware stickers.cpp), and encodes them as an animated GIF for
 * the "Ask for more jobs" email.
 */

import { PIXEL_FONTS, COIN_FRAMES, HEART, type Sprite } from "@/app/satoshi-pet/pet-sprites"
import PET_FRAMES from "./pet-frames.json"
import type { PetKind, StickerArt } from "./index"

export const SCREEN_W = 128
export const SCREEN_H = 64

type PetState = "default" | "eat" | "sad" | "die"
type FrameSet = { w: number; h: number; f: string[] }
const FRAMES = PET_FRAMES as unknown as Record<PetKind, Record<PetState, FrameSet>>

export class Screen {
  buf = new Uint8Array(SCREEN_W * SCREEN_H)
  clear() {
    this.buf.fill(0)
  }
  px(x: number, y: number, on = 1) {
    x |= 0
    y |= 0
    if (x >= 0 && x < SCREEN_W && y >= 0 && y < SCREEN_H) this.buf[y * SCREEN_W + x] = on
  }
  rect(x: number, y: number, w: number, h: number, on = 1) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.px(x + i, y + j, on)
  }
  frame(x: number, y: number, w: number, h: number) {
    this.rect(x, y, w, 1)
    this.rect(x, y + h - 1, w, 1)
    this.rect(x, y, 1, h)
    this.rect(x + w - 1, y, 1, h)
  }
  line(x0: number, y0: number, x1: number, y1: number) {
    x0 |= 0
    y0 |= 0
    x1 |= 0
    y1 |= 0
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1
    let e = dx + dy
    for (;;) {
      this.px(x0, y0)
      if (x0 === x1 && y0 === y1) break
      const e2 = 2 * e
      if (e2 >= dy) {
        e += dy
        x0 += sx
      }
      if (e2 <= dx) {
        e += dx
        y0 += sy
      }
    }
  }
  /** XBM: rows of (w+7)/8 bytes, least significant bit = leftmost pixel */
  xbm(hex: string, w: number, h: number, x: number, y: number, flip = false) {
    const rb = (w + 7) >> 3
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const b = parseInt(hex.substr((j * rb + (i >> 3)) * 2, 2), 16)
        if ((b >> (i & 7)) & 1) this.px(x + (flip ? w - 1 - i : i), y + j)
      }
  }
  sprite(s: Sprite, x: number, y: number) {
    this.xbm(s.hex, s.w, s.h, x, y)
  }
  /** Like the device's drawString: y is the top of the text */
  text(t: string, x: number, y: number, size: 10 | 16 | 24 = 10, align: "left" | "center" = "left") {
    const font = PIXEL_FONTS[String(size) as "10" | "16" | "24"]
    const glyph = (c: string) => font.glyphs[c] ?? font.glyphs["?"]
    let width = 0
    for (const c of t) width += glyph(c).adv
    let cx = Math.round(align === "center" ? x - width / 2 : x)
    for (const c of t) {
      const g = glyph(c)
      if (c !== " ") this.xbm(g.hex, g.w, g.h, cx, y - 1)
      cx += g.adv
    }
  }
}

function frameCount(pet: PetKind, state: PetState) {
  return FRAMES[pet][state].f.length
}

/** The pet's frame i (past the last frame: the last one), bottom-aligned in a 60x51 box at (x, y) */
function drawPet(o: Screen, pet: PetKind, state: PetState, i: number, x: number, y: number, flip = false) {
  const s = FRAMES[pet][state]
  const f = s.f[Math.max(0, Math.min(i, s.f.length - 1))]
  o.xbm(f, s.w, s.h, x + Math.floor((60 - s.w) / 2), y + 51 - s.h, flip)
}

const coin = (o: Screen, x: number, y: number, t: number, k = 0) =>
  o.sprite(COIN_FRAMES[Math.floor(t / 120 + k) % COIN_FRAMES.length], x, y)

/**
 * One frame of a sticker at time t (ms) in rows [top, top + h). The device
 * picker uses h = 51 to leave room for its hints; the email uses all 64.
 */
export function drawSticker(o: Screen, pet: PetKind, art: StickerArt, t: number, top = 0, h = SCREEN_H) {
  const y0 = top + (h - 51)
  const cy = top + Math.round(h / 2)
  switch (art) {
    case "ma": {
      const hop = Math.round(Math.abs(Math.sin(t / 140)) * 5)
      const y = y0 - hop
      drawPet(o, pet, "default", Math.floor(t / 280) % 2 ? 4 : 1, 0, y)
      if (Math.floor(t / 140) % 2 === 0) {
        o.line(57, y + 30, 62, y + 27)
        o.line(58, y + 35, 64, y + 35)
        o.line(57, y + 40, 62, y + 43)
      }
      const shake = Math.floor(t / 60) % 2
      if (t % 2400 < 900) o.text("MA!", 96 + shake, cy - 14, 24, "center")
      else {
        o.text("MORE", 96, cy - 20 + shake, 16, "center")
        o.text("JOBS!", 96 - shake, cy, 16, "center")
      }
      break
    }
    case "please": {
      drawPet(o, pet, "sad", t % 3000 > 2800 ? 1 : 0, 0, y0)
      for (let k = 0; k < 3; k++) {
        const u = (t / 2200 + k / 3) % 1
        const hx = 46 + Math.round(Math.sin(u * 6.28 + k) * 4) + k * 3
        const hy = y0 + 34 - Math.round(u * 34)
        if (hy >= top && u < 0.92) o.sprite(HEART, hx, hy)
      }
      o.text("Pretty", 94, cy - 18, 16, "center")
      o.text("please?", 94, cy + 1, 16, "center")
      break
    }
    case "bored": {
      const seq = [0, 1, 2, 3, 3, 4, 5, 6, 7, 6, 5, 4]
      const i = Math.min(Math.floor((t % 6000) / 260), seq.length - 1)
      drawPet(o, pet, "die", seq[i], -2, y0)
      o.text("I'm", 96, cy - 24, 10, "center")
      o.text("SO", 96, cy - 14, 24, "center")
      o.text("bored", 96, cy + 10, 10, "center")
      break
    }
    case "sats": {
      drawPet(o, pet, "eat", Math.floor(t / 180) % frameCount(pet, "eat"), 0, y0)
      for (let k = 0; k < 3; k++) {
        const u = (t / 1400 + k / 3) % 1
        coin(o, 66 + k * 20, top - 8 + Math.round(u * (h - 10)), t, k)
      }
      const by = cy - 13
      o.rect(62, by, 66, 27, 0) // falling coins pass behind the caption
      o.text("Show me", 95, by + 1, 10, "center")
      o.text("the sats!", 95, by + 11, 16, "center")
      break
    }
    case "sign": {
      const seq = [0, 1, 0, 3, 4, 0]
      drawPet(o, pet, "default", seq[Math.floor(t / 400) % seq.length], -8, y0)
      const bob = Math.floor(t / 500) % 2
      const sx = 54, sy = top + 4 + bob, sw = 74, sh = Math.min(30, h - 14)
      o.rect(sx + sw / 2 - 1, sy + sh, 3, top + h - sy - sh) // the stick
      o.frame(sx, sy, sw, sh)
      o.frame(sx + 1, sy + 1, sw - 2, sh - 2)
      o.text("WILL WORK", sx + sw / 2, sy + (sh >= 30 ? 4 : 2), 10, "center")
      o.text("FOR SATS", sx + sw / 2, sy + (sh >= 30 ? 15 : 12), 10, "center")
      break
    }
    case "coach": {
      const side = Math.floor(t / 600) % 2
      const hop = Math.round(Math.sin(((t % 600) / 600) * Math.PI) * 6)
      const x = side ? 4 : 0, y = y0 - hop
      drawPet(o, pet, "default", 4, x, y, !!side)
      if (hop > 3) {
        o.line(x - 1 + (side ? 62 : -2), y + 20, x + (side ? 66 : -6), y + 20)
        o.line(x + (side ? 62 : -2), y + 28, x + (side ? 68 : -8), y + 28)
      }
      o.text("Put me in,", 95, cy - 18, 10, "center")
      o.text("COACH!", 95, cy - 5, 16, "center")
      break
    }
    case "nojobs": {
      const i = Math.min(Math.floor((t % 7000) / 500), 7)
      drawPet(o, pet, "sad", i, 0, y0)
      if (i >= 6) {
        const d = Math.floor((t % 700) / 70)
        o.px(38, y0 + 30 + d)
        o.px(38, y0 + 31 + d)
      }
      o.text("No", 95, cy - 20, 16, "center")
      o.text("jobs?", 95, cy, 16, "center")
      break
    }
    case "fainted": {
      // The pet's fainting animation once, then swaying on its last frames
      const n = frameCount(pet, "die")
      const step = Math.floor(t / 400)
      drawPet(o, pet, "die", step < n ? step : n - 2 + (step % 2), 0, y0)
      o.text("Help!", 95, cy - 18, 16, "center")
      o.text("I fainted!", 95, cy + 2, 10, "center")
      break
    }
    default: {
      // The plain pet, centered, blinking now and then
      drawPet(o, pet, "default", [0, 0, 0, 3, 0][Math.floor(t / 500) % 5], 34, y0)
    }
  }
}

/** How long one loop of each animation runs in the GIF (ms) */
const LOOP_MS: Record<StickerArt, number> = {
  ma: 2400,
  please: 4400,
  bored: 6000,
  sats: 2800,
  sign: 2400,
  coach: 1200,
  nojobs: 7000,
  pet: 2500,
  fainted: 4800,
}

// ---- GIF (two colors: off and the panel's on color) ----

const ON_RGB = [0xee, 0xf6, 0xff]

function lzw(indices: Uint8Array, minCodeSize: number): number[] {
  const out: number[] = []
  let cur = 0, bits = 0
  const emit = (code: number, size: number) => {
    cur |= code << bits
    bits += size
    while (bits >= 8) {
      out.push(cur & 0xff)
      cur >>>= 8
      bits -= 8
    }
  }
  const clearCode = 1 << minCodeSize, eoi = clearCode + 1
  let codeSize = minCodeSize + 1, next = eoi + 1
  let table = new Map<number, number>()
  emit(clearCode, codeSize)
  let code = indices[0]
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i]
    const key = (code << 8) | k
    const hit = table.get(key)
    if (hit !== undefined) {
      code = hit
      continue
    }
    emit(code, codeSize)
    if (next === 4096) {
      emit(clearCode, codeSize)
      next = eoi + 1
      codeSize = minCodeSize + 1
      table = new Map()
    } else {
      if (next >= 1 << codeSize) codeSize++
      table.set(key, next++)
    }
    code = k
  }
  emit(code, codeSize)
  emit(eoi, codeSize)
  if (bits > 0) out.push(cur & 0xff)
  return out
}

/** Animated GIF of a list of 128x64 frames, each scaled up `scale` times */
export function encodeGif(frames: { buf: Uint8Array; delayMs: number }[], scale: number): Buffer {
  const w = SCREEN_W * scale, h = SCREEN_H * scale
  const bytes: number[] = []
  const u16 = (v: number) => bytes.push(v & 0xff, (v >> 8) & 0xff)
  bytes.push(...Buffer.from("GIF89a"))
  u16(w)
  u16(h)
  bytes.push(0x80, 0, 0) // global color table, 2 entries
  bytes.push(0, 0, 0, ...ON_RGB)
  // Loop forever
  bytes.push(0x21, 0xff, 0x0b, ...Buffer.from("NETSCAPE2.0"), 0x03, 0x01, 0, 0, 0)
  const pixels = new Uint8Array(w * h)
  for (const f of frames) {
    for (let y = 0; y < h; y++) {
      const row = ((y / scale) | 0) * SCREEN_W
      for (let x = 0; x < w; x++) pixels[y * w + x] = f.buf[row + ((x / scale) | 0)]
    }
    bytes.push(0x21, 0xf9, 0x04, 0x00)
    u16(Math.max(2, Math.round(f.delayMs / 10)))
    bytes.push(0, 0)
    bytes.push(0x2c)
    u16(0)
    u16(0)
    u16(w)
    u16(h)
    bytes.push(0)
    const data = lzw(pixels, 2)
    bytes.push(2)
    for (let i = 0; i < data.length; i += 255) {
      const n = Math.min(255, data.length - i)
      bytes.push(n)
      for (let j = 0; j < n; j++) bytes.push(data[i + j])
    }
    bytes.push(0)
  }
  bytes.push(0x3b)
  return Buffer.from(bytes)
}

/** The sticker as an animated GIF (frames every 100 ms; repeats merged) */
export function renderStickerGif(pet: PetKind, art: StickerArt, scale = 4): Buffer {
  const step = 100
  const frames: { buf: Uint8Array; delayMs: number }[] = []
  const o = new Screen()
  for (let t = 0; t < LOOP_MS[art]; t += step) {
    o.clear()
    drawSticker(o, pet, art, t)
    const last = frames[frames.length - 1]
    if (last && last.buf.every((v, i) => v === o.buf[i])) last.delayMs += step
    else frames.push({ buf: o.buf.slice(), delayMs: step })
  }
  return encodeGif(frames, scale)
}
