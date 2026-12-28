/**
 * The pet sheet's screen: the pet's 128x64 OLED drawn the way the firmware
 * draws it (renderPet in pet_blob.cpp for home, drawMenuCard-style cards for
 * the rest), into a 1-bit frame buffer. No DOM here, so it can be tested.
 *
 * Only what the server knows is shown. Hunger and happiness live on the pet
 * alone, so the home screen's H: and F: lines are left out rather than made
 * up: it shows C: (coins) and B: (the kid's balance).
 */
import { FONT_10, FONT_16 } from "./fonts"

export const OLED_W = 128
export const OLED_H = 64

export type PetScreenView = "home" | "scores" | "job"
export const PET_SCREEN_VIEWS: readonly PetScreenView[] = ["home", "scores", "job"]
export const nextView = (v: PetScreenView): PetScreenView =>
  PET_SCREEN_VIEWS[(PET_SCREEN_VIEWS.indexOf(v) + 1) % PET_SCREEN_VIEWS.length]

export type ScreenSprite = { x: number; y: number; w: number; h: number; on: string; mask: string }
export type ScreenScore = { name: string; score: number; rank: number | null }
export type ScreenJob = { title: string; reward: number; done: boolean }

export type PetScreenData = {
  name: string
  coins: number | null
  /** The kid's balance in sats */
  balance: number | null
  btcPrice: number | null
  /** 0-100, null: no battery icon */
  battery: number | null
  offline: boolean
  /** null: not loaded (or none) */
  sprite: ScreenSprite | null
  /** undefined while loading */
  scores?: ScreenScore[]
  /** undefined while loading, null when there's none */
  job?: ScreenJob | null
  /** The extras (scores, job) couldn't be loaded */
  failed?: boolean
}

// ---- formats, as renderPet() writes them ----

/** Arduino String(value, 1) */
const oneDecimal = (n: number) => (Math.round(n * 10) / 10).toFixed(1)

/** "C: " value: 33, 1.5k, 120k */
export function formatCoins(coins: number): string {
  const c = Math.max(0, Math.floor(coins))
  if (c >= 100000) return `${Math.floor((c + 500) / 1000)}k`
  if (c > 999) return `${oneDecimal(c / 1000)}k`
  return String(c)
}

/** "B: " value: 950, 2.4k, 24k, 1.2M, plus " · $2" with a price */
export function formatBalance(sats: number, btcPrice: number | null): string {
  const s = Math.max(0, Math.floor(sats))
  let out: string
  if (s >= 1000000) out = `${oneDecimal(s / 1000000)}M`
  else if (s >= 10000) out = `${Math.floor(s / 1000)}k`
  else if (s >= 1000) out = `${oneDecimal(s / 1000)}k`
  else out = String(s)
  if (btcPrice && btcPrice > 0) out += ` \u00b7 $${Math.round((s / 100000000) * btcPrice)}`
  return out
}

// ---- fonts ----

type Font = { h: number; first: number; n: number; bytes: Uint8Array; data: number }

function decode(b64: string): Font {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return { h: bytes[1], first: bytes[2], n: bytes[3], bytes, data: 4 + bytes[3] * 4 }
}

let fonts: Record<10 | 16, Font> | null = null
const font = (size: 10 | 16) => (fonts ??= { 10: decode(FONT_10), 16: decode(FONT_16) })[size]

function glyph(f: Font, ch: string) {
  let c = ch.charCodeAt(0) - f.first
  if (c < 0 || c >= f.n) c = "?".charCodeAt(0) - f.first
  const j = 4 + c * 4
  return { msb: f.bytes[j], lsb: f.bytes[j + 1], size: f.bytes[j + 2], adv: f.bytes[j + 3] }
}

export function textWidth(s: string, size: 10 | 16 = 10): number {
  const f = font(size)
  let w = 0
  for (const ch of s) w += glyph(f, ch).adv
  return w
}

/** The text cut to fit `max` px, ending in ".." when cut (as the pet does) */
export function fitText(s: string, max: number, size: 10 | 16 = 10): string {
  if (textWidth(s, size) <= max) return s
  let t = s
  while (t.length > 0 && textWidth(`${t.trimEnd()}..`, size) > max) t = t.slice(0, -1)
  return `${t.trimEnd().replace(/[\s,.;:]+$/, "")}..`
}

/** Words onto up to `lines` lines of the small font; the last one cut with ".." if the rest doesn't fit */
export function wrapLines(s: string, max: number, lines: number): string[] {
  const words = s.split(" ")
  const out: string[] = []
  let i = 0
  while (i < words.length && out.length < lines) {
    let line = words[i++]
    while (i < words.length && textWidth(`${line} ${words[i]}`) <= max) line += ` ${words[i++]}`
    out.push(line)
  }
  const last = out.length - 1
  if (i < words.length) out[last] = fitText(`${out[last]} ${words.slice(i).join(" ")}`, max)
  else if (textWidth(out[last]) > max) out[last] = fitText(out[last], max)
  return out.map((l, j) => (j < last && textWidth(l) > max ? fitText(l, max) : l))
}

// ---- the frame buffer ----

export class Oled {
  buf = new Uint8Array(OLED_W * OLED_H)

  px(x: number, y: number, v = 1) {
    if (x >= 0 && x < OLED_W && y >= 0 && y < OLED_H) this.buf[y * OLED_W + x] = v
  }
  get(x: number, y: number) {
    return this.buf[y * OLED_W + x]
  }
  fillRect(x: number, y: number, w: number, h: number, v = 1) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.px(x + i, y + j, v)
  }
  rect(x: number, y: number, w: number, h: number) {
    this.fillRect(x, y, w, 1)
    this.fillRect(x, y + h - 1, w, 1)
    this.fillRect(x, y, 1, h)
    this.fillRect(x + w - 1, y, 1, h)
  }
  /** XBM bits (low bit first), rows of (w + 7) >> 3 bytes */
  xbm(x0: number, y0: number, w: number, h: number, bytes: ArrayLike<number>, v = 1) {
    const rb = (w + 7) >> 3
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) if ((bytes[y * rb + (x >> 3)] >> (x & 7)) & 1) this.px(x0 + x, y0 + y, v)
  }
  /** drawString(): y is the top of the text */
  text(x: number, y: number, s: string, size: 10 | 16 = 10, align: "left" | "center" | "right" = "left") {
    const f = font(size)
    const w = textWidth(s, size)
    if (align === "center") x -= w >> 1
    else if (align === "right") x -= w
    const rows = 1 + ((f.h - 1) >> 3)
    for (const ch of s) {
      const g = glyph(f, ch)
      if (!(g.msb === 255 && g.lsb === 255)) {
        const pos = f.data + ((g.msb << 8) + g.lsb)
        for (let i = 0; i < g.size; i++) {
          const byte = f.bytes[pos + i]
          const col = Math.floor(i / rows)
          const row = (i % rows) * 8
          for (let b = 0; b < 8; b++) if ((byte >> b) & 1) this.px(x + col, y + row + b)
        }
      }
      x += g.adv
    }
    return w
  }
}

const hex = (s: string) => {
  const out = new Uint8Array(s.length >> 1)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16)
  return out
}

// Icons from the firmware
const WIFI_OFF = [0x7a, 0x00, 0x86, 0x00, 0x29, 0x01, 0x54, 0x00, 0x30, 0x00, 0x40, 0x00, 0x80, 0x00, 0x00, 0x01]
const COIN_8 = [60, 66, 153, 165, 165, 153, 66, 60]

/** getBatteryLevel(): bars from the percentage */
export const batteryBars = (pct: number) => (pct >= 67 ? 3 : pct >= 34 ? 2 : pct >= 10 ? 1 : 0)

function home(o: Oled, d: PetScreenData) {
  let name = d.name
  while (name.length && textWidth(name) > 62) name = name.slice(0, -1)
  o.text(0, 0, name)
  if (d.offline) o.xbm(128 - 18 - 12, 0, 9, 8, WIFI_OFF)
  if (d.battery !== null) {
    const bx = 128 - 18, by = 1
    o.rect(bx, by, 12, 6)
    o.fillRect(bx + 12, by + 1, 2, 4)
    for (let i = 0; i < batteryBars(d.battery); i++) o.fillRect(bx + 1 + i * 3, by + 1, 2, 4)
  }
  // The pet's C: and B: lines, where it draws them. H: and F: (rows 26 and
  // 39) aren't known off the pet, so those rows stay empty
  if (d.coins !== null) o.text(0, 13, `C: ${formatCoins(d.coins)}`)
  if (d.balance !== null) o.text(0, 54, `B: ${formatBalance(d.balance, d.btcPrice)}`)
  const s = d.sprite
  if (s && s.w > 0) {
    if (s.mask) o.xbm(s.x, s.y, s.w, s.h, hex(s.mask), 0)
    o.xbm(s.x, s.y, s.w, s.h, hex(s.on), 1)
  }
}

function card(o: Oled, title: string) {
  o.text(64, 0, title, 10, "center")
  o.rect(2, 13, 124, 50)
}

function scores(o: Oled, d: PetScreenData) {
  card(o, "Best scores")
  if (!d.scores) return void o.text(64, 31, d.failed ? "Can't load now" : "...", 10, "center")
  if (d.scores.length === 0) return void o.text(64, 31, "No scores yet", 10, "center")
  d.scores.slice(0, 3).forEach((r, i) => {
    const y = 17 + i * 14
    const right = `${r.score.toLocaleString("en-US")}${r.rank ? `  #${r.rank}` : ""}`
    const rw = o.text(120, y, right, 10, "right")
    o.text(8, y, fitText(r.name, 112 - rw - 6))
    if (i < Math.min(3, d.scores!.length) - 1) for (let x = 8; x < 120; x += 2) o.px(x, y + 12) // dotted rule
  })
}

function job(o: Oled, d: PetScreenData) {
  card(o, "Latest job")
  if (d.job === undefined) return void o.text(64, 31, d.failed ? "Can't load now" : "...", 10, "center")
  if (d.job === null) return void o.text(64, 31, "No jobs yet", 10, "center")
  // Big when it fits; else two lines of the small font
  const title = d.job.title.replace(/\s+/g, " ").trim()
  if (textWidth(title, 16) <= 116) o.text(64, 18, title, 16, "center")
  else wrapLines(title, 116, 2).forEach((line, i) => o.text(64, 16 + i * 12, line, 10, "center"))
  const s = `${d.job.done ? "Done \u00b7 " : ""}${d.job.reward.toLocaleString("en-US")} sats`
  const w = textWidth(s)
  const x0 = Math.round(64 - (w + 12) / 2)
  o.xbm(x0, 44, 8, 8, COIN_8)
  o.text(x0 + 12, 41, s)
}

export function drawPetScreen(view: PetScreenView, d: PetScreenData): Oled {
  const o = new Oled()
  if (view === "home") home(o, d)
  else if (view === "scores") scores(o, d)
  else job(o, d)
  return o
}

/** What the screen says, for screen readers */
export function describePetScreen(view: PetScreenView, d: PetScreenData): string {
  if (view === "home") {
    const parts = [d.name || "Your pet"]
    if (d.coins !== null) parts.push(`${d.coins} coins`)
    if (d.balance !== null) parts.push(`${d.balance.toLocaleString("en-US")} sats`)
    return parts.join(", ")
  }
  if (view === "scores") {
    if (!d.scores) return "Best scores, loading"
    if (!d.scores.length) return "Best scores: no scores yet"
    return `Best scores: ${d.scores.map((r) => `${r.name} ${r.score}${r.rank ? `, rank ${r.rank}` : ""}`).join("; ")}`
  }
  if (d.job === undefined) return "Latest job, loading"
  if (!d.job) return "Latest job: no jobs yet"
  return `Latest job: ${d.job.title}, ${d.job.reward} sats${d.job.done ? ", done" : ""}`
}
