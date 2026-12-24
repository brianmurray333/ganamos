"use client"

/**
 * The Satoshi Pet's 128x64 OLED, in the browser: the firmware's own sprites
 * (pet-sprites.ts) and an Arial-metric 1-bit font, drawn at the device's
 * resolution and scaled up inside a render of the device.
 *
 * Modes:
 *   home        the pet idling with its stats; now and then a NEW JOB! alert
 *   feed        the food menu, then the pet eating
 *   flappy      Flappy Pet, playable (same physics as the firmware)
 *   satcatcher  Sat Catcher, playable (same rules as the firmware)
 *   pickleball  Pickleball solo rally, playable (same rules as the firmware)
 * Tap / click / Space is the pet's button.
 */
import { useEffect, useRef, useState } from "react"
import {
  COIN_FRAMES,
  DOG_DEFAULT_SEQUENCE,
  DOG_EAT_SEQUENCE,
  DOG_FRAMES,
  FOODS,
  GAME_CHARACTER,
  HEART,
  PIXEL_FONTS,
  SKULL,
  type Sprite,
} from "./pet-sprites"
import { PET_ECONOMY } from "@/lib/pet-economy"

export type PetScreenMode = "home" | "feed" | "flappy" | "satcatcher" | "pickleball"

const INTERACTIVE_MODES: PetScreenMode[] = ["flappy", "satcatcher", "pickleball"]

const W = 128
const H = 64

// ---------------------------------------------------------------------------
// Drawing onto a 128x64 canvas (everything is 1-bit: sprites and glyphs)
// ---------------------------------------------------------------------------

const spriteCache = new Map<string, HTMLCanvasElement>()

function spriteCanvas(s: Sprite, flip = false): HTMLCanvasElement {
  const key = `${s.w}x${s.h}:${flip ? "f" : ""}:${s.hex}`
  const hit = spriteCache.get(key)
  if (hit) return hit
  const c = document.createElement("canvas")
  c.width = s.w
  c.height = s.h
  const ctx = c.getContext("2d")!
  const img = ctx.createImageData(s.w, s.h)
  const rowBytes = Math.ceil(s.w / 8)
  for (let y = 0; y < s.h; y++) {
    for (let x = 0; x < s.w; x++) {
      const byte = parseInt(s.hex.substr((y * rowBytes + (x >> 3)) * 2, 2), 16)
      if ((byte >> (x & 7)) & 1) {
        const dx = flip ? s.w - 1 - x : x
        const i = (y * s.w + dx) * 4
        img.data[i] = img.data[i + 1] = img.data[i + 2] = img.data[i + 3] = 255
      }
    }
  }
  ctx.putImageData(img, 0, 0)
  spriteCache.set(key, c)
  return c
}

class Oled {
  ctx: CanvasRenderingContext2D
  constructor(public canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d", { willReadFrequently: true })!
    this.ctx.imageSmoothingEnabled = false
  }
  clear() {
    this.ctx.fillStyle = "#000"
    this.ctx.fillRect(0, 0, W, H)
    this.ctx.fillStyle = "#fff"
  }
  rect(x: number, y: number, w: number, h: number) {
    this.ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h))
  }
  line(x0: number, y0: number, x1: number, y1: number) {
    if (y0 === y1) this.rect(Math.min(x0, x1), y0, Math.abs(x1 - x0) + 1, 1)
    else this.rect(x0, Math.min(y0, y1), 1, Math.abs(y1 - y0) + 1)
  }
  sprite(s: Sprite, x: number, y: number, flip = false) {
    this.ctx.drawImage(spriteCanvas(s, flip), Math.round(x), Math.round(y))
  }
  /** Firmware drawString: y is the top of the text; Arial-metric 1-bit glyphs */
  text(t: string, x: number, y: number, size: 10 | 16 | 24 = 10, align: "left" | "center" | "right" = "left") {
    const font = PIXEL_FONTS[String(size) as "10" | "16" | "24"]
    let width = 0
    for (const ch of t) width += (font.glyphs[ch] ?? font.glyphs["?"]).adv
    let cx = Math.round(align === "center" ? x - width / 2 : align === "right" ? x - width : x)
    for (const ch of t) {
      const g = font.glyphs[ch] ?? font.glyphs["?"]
      if (ch !== " ") this.sprite(g, cx, y - 1)
      cx += g.adv
    }
  }
  /** Snap anti-aliased text edges to on/off, like the real 1-bit panel */
  threshold() {
    const img = this.ctx.getImageData(0, 0, W, H)
    const d = img.data
    for (let i = 0; i < d.length; i += 4) {
      const on = d[i] > 110
      d[i] = d[i + 1] = d[i + 2] = on ? 255 : 0
      d[i + 3] = 255
    }
    this.ctx.putImageData(img, 0, 0)
  }
}

// ---------------------------------------------------------------------------
// Screens
// ---------------------------------------------------------------------------

type Scene = {
  frame(o: Oled, now: number): void
  press?(now: number): void
  /** Demo screens can pause when not visible; games keep their own state */
  interactive?: boolean
}

function homeScene(): Scene {
  const start = performance.now()
  return {
    frame(o, now) {
      const t = Math.max(0, now - start)
      const cycle = t % 9000
      o.clear()
      if (cycle > 6000) {
        // NEW JOB! alert, as renderNewJobNotification draws it
        o.text("NEW JOB!", 64, 2, 16, "center")
        o.text("2.1k sats", 64, 22, 10, "center")
        o.text("Pick up park litter", 64, 38, 10, "center")
        const f = Math.floor((cycle - 6000) / 150) % 4
        o.sprite(COIN_FRAMES[f], 20, 52)
        o.sprite(COIN_FRAMES[(f + 2) % 4], 100, 52)
        return
      }
      o.text("Mochi", 0, 0)
      o.text("C: 3.9k", 0, 13)
      o.text("H: 92", 0, 26)
      o.text("F: 80", 0, 39)
      o.text("B: 60.6k", 0, 52)
      // battery
      o.rect(113, 2, 12, 6)
      o.ctx.fillStyle = "#000"
      o.rect(114, 3, 10, 4)
      o.ctx.fillStyle = "#fff"
      o.rect(115, 4, 8, 2)
      o.rect(125, 4, 1, 2)
      const name = DOG_DEFAULT_SEQUENCE[Math.floor(t / 400) % DOG_DEFAULT_SEQUENCE.length]
      o.sprite(DOG_FRAMES[name], 60, 13)
    },
  }
}

function feedScene(): Scene {
  const start = performance.now()
  return {
    frame(o, now) {
      const t = Math.max(0, now - start) % 8000
      o.clear()
      if (t < 4200) {
        // Food menu: the cursor walks down the list
        const sel = Math.min(2, Math.floor(t / 1400))
        FOODS.forEach((f, i) => o.text((i === sel ? "> " : "  ") + f.name, 2, 1 + i * 15))
        o.text("  <- Back", 2, 46)
        const food = FOODS[sel]
        o.sprite(food.sprite, 72, 2)
        o.text(`${PET_ECONOMY.foodCosts[sel] ?? food.cost}c +${food.fullness}%`, 96, 52, 10, "center")
      } else {
        // Eating: the firmware's eat animation, fullness going up
        const et = t - 4200
        const name = DOG_EAT_SEQUENCE[Math.floor(et / 400) % DOG_EAT_SEQUENCE.length]
        o.sprite(DOG_FRAMES[name], 60, 13)
        o.text("Yum!", 0, 13)
        const full = Math.min(100, 60 + Math.floor(et / 90))
        o.text(`F: ${full}`, 0, 39)
        o.text("-1000c", 0, 52)
      }
    },
  }
}

/**
 * The game's record: the #1 pet's score on the live leaderboard, read each
 * frame (it loads after the game starts). Visitors on the website are
 * anonymous and their scores aren't posted, so the screen shows the score to
 * beat rather than a personal best.
 */
type GetTop = () => number | undefined

/** The line under a finished game's score: the record, or that they beat it */
function topLine(score: number, top: number | undefined): string {
  if (!top) return ""
  return score > top ? "  Beat #1!" : `   Top: ${top}`
}

/** Flappy Pet, ported from handleLightningGame/flappyRun in pet_blob.cpp */
function flappyScene(getTop: GetTop): Scene {
  const PET_X = 25, PET_H = 16, PET_W = 16
  const GRAVITY = 0.25, FLAP = -3.5, MAX_FALL = 5
  const WALL_W = 8, SPACING = 120, SPEED0 = 0.9, SPEED_UP = 0.025
  type Wall = { x: number; h: number; top: number; passed: boolean }
  let state: "ready" | "play" | "over" = "ready"
  let y = 32, v = 0, score = 0, speed = SPEED0, last = 0, overAt = 0
  let walls: Wall[] = []
  const rnd = (lo: number, hi: number) => lo + Math.floor(Math.random() * (hi - lo))
  const reset = () => {
    y = 32; v = 0; score = 0; speed = SPEED0
    walls = [0, 1, 2, 3].map((i) => ({
      x: 128 + i * SPACING,
      h: i === 0 ? 12 : i === 1 ? rnd(12, 18) : i === 2 ? rnd(15, 22) : rnd(18, 28),
      top: 0,
      passed: false,
    }))
  }
  reset()
  return {
    interactive: true,
    press(now) {
      if (state === "ready") { reset(); state = "play"; last = now; v = FLAP }
      else if (state === "play") v = FLAP
      else if (now - overAt > 600) state = "ready"
    },
    frame(o, now) {
      o.clear()
      if (state === "ready") {
        o.text("Flappy Pet", 64, 12, 16, "center")
        o.text("Tap to flap!", 64, 36, 10, "center")
        const top = getTop()
        if (top) o.text(`Top: ${top}`, 64, 50, 10, "center")
        o.sprite(GAME_CHARACTER, 8, 40 + Math.round(Math.sin(now / 250) * 3))
        return
      }
      if (state === "play") {
        let dt = (now - last) / 16.6667
        last = now
        dt = Math.max(0.25, Math.min(2, dt))
        v = Math.max(-MAX_FALL, Math.min(MAX_FALL, v + GRAVITY * dt))
        y = Math.max(-8, Math.min(64 - PET_H + 8, y + v * dt))
        for (const w of walls) {
          w.x -= speed * dt
          if (!w.passed && w.x + WALL_W < PET_X) { w.passed = true; score++; speed += SPEED_UP }
          if (w.x + WALL_W < 0) {
            w.x = Math.max(...walls.map((o2) => o2.x)) + SPACING
            const maxH = Math.min(30, 18 + Math.floor(score / 2))
            const minH = Math.max(10, 12 - Math.floor(score / 8))
            if (score < 15) { w.h = rnd(minH, maxH + 1); w.top = 0 }
            else if (score < 30) {
              if (rnd(0, 2) === 0) { w.h = 0; w.top = rnd(12, 24) } else { w.h = rnd(minH, maxH + 1); w.top = 0 }
            } else {
              const gap = rnd(40, 48), avail = 64 - gap
              const bMax = Math.min(18, Math.floor(avail / 2))
              w.h = rnd(8, bMax + 1); w.top = rnd(6, bMax + 1)
            }
            w.passed = false
          }
        }
        const pl = PET_X, pr = PET_X + PET_W, pt = Math.floor(y), pb = Math.floor(y) + PET_H
        for (const w of walls) {
          const wl = Math.floor(w.x), wr = wl + WALL_W
          if (pr > wl && pl < wr && ((w.h > 0 && pb > 64 - w.h) || (w.top > 0 && pt < w.top))) {
            state = "over"; overAt = now
          }
        }
      }
      for (const w of walls) {
        const wx = Math.floor(w.x)
        if (wx >= -WALL_W && wx < 128) {
          if (w.h > 0) o.rect(wx, 64 - w.h, WALL_W, w.h)
          if (w.top > 0) o.rect(wx, 0, WALL_W, w.top)
        }
      }
      const dy = Math.max(0, Math.min(64 - PET_H, Math.floor(y)))
      o.sprite(GAME_CHARACTER, PET_X, dy)
      o.text(`Score: ${score}`, 0, 0)
      if (state === "over") {
        o.ctx.fillStyle = "#000"
        o.rect(14, 14, 100, 38)
        o.ctx.fillStyle = "#fff"
        o.text("Game Over!", 64, 16, 16, "center")
        o.text(`Score: ${score}${topLine(score, getTop())}`, 64, 36, 10, "center")
      }
    },
  }
}

/** Sat Catcher, ported from satCatcherRun in pet_blob.cpp (30 ms frames) */
function satCatcherScene(getTop: GetTop): Scene {
  const GROUND = 62, PET_W = 16, PET_H = 16, PET_Y = GROUND - PET_H, ITEM = 8, FRAME = 30
  type Item = { x: number; y: number; on: boolean; rock: boolean }
  let state: "ready" | "play" | "over" = "ready"
  let items: Item[] = []
  let x = 56, dir = 1, score = 0, lives = 3, hurt = 0, nextSpawn = 0, acc = 0, last = 0, clock = 0, overAt = 0
  const reset = (now: number) => {
    items = Array.from({ length: 6 }, () => ({ x: 0, y: 0, on: false, rock: false }))
    x = 56; dir = 1; score = 0; lives = 3; hurt = 0; clock = 0; nextSpawn = 600; acc = 0; last = now
  }
  const step = () => {
    clock += FRAME
    const petSpeed = Math.min(2.8, 1.5 + score * 0.04)
    const fall = Math.min(2.2, 0.8 + score * 0.04)
    const spawnMs = Math.max(320, 950 - score * 18)
    const rockChance = Math.min(45, 22 + score)
    x += dir * petSpeed
    if (x <= 0) { x = 0; dir = 1 }
    if (x >= 128 - PET_W) { x = 128 - PET_W; dir = -1 }
    if (clock >= nextSpawn) {
      const it = items.find((i) => !i.on)
      if (it) {
        it.on = true
        it.rock = Math.floor(Math.random() * 100) < rockChance
        it.x = Math.floor(Math.random() * (128 - ITEM))
        it.y = 12 - ITEM
      }
      nextSpawn = clock + spawnMs
    }
    for (const it of items) {
      if (!it.on) continue
      it.y += fall * (it.rock ? 1.15 : 1)
      const overlap = it.x + ITEM > x + 2 && it.x < x + PET_W - 2 && it.y + ITEM > PET_Y + 3 && it.y < PET_Y + PET_H
      if (overlap) {
        it.on = false
        if (it.rock) { if (clock >= hurt) { lives--; hurt = clock + 900 } }
        else score++
      } else if (it.y > GROUND) it.on = false
    }
  }
  reset(0)
  return {
    interactive: true,
    press(now) {
      if (state === "ready") { reset(now); state = "play" }
      else if (state === "play") dir = -dir
      else if (now - overAt > 600) state = "ready"
    },
    frame(o, now) {
      o.clear()
      if (state === "ready") {
        o.text("Sat Catcher", 64, 4, 16, "center")
        o.text("Tap to turn around", 64, 26, 10, "center")
        o.text(getTop() ? `Top: ${getTop()}` : "Catch sats, dodge skulls", 64, 39, 10, "center")
        o.sprite(COIN_FRAMES[Math.floor(now / 120) % 4], 60, 53)
        return
      }
      if (state === "play") {
        acc += Math.min(200, now - last)
        last = now
        while (acc >= FRAME && lives > 0) { step(); acc -= FRAME }
        if (lives <= 0) {
          state = "over"; overAt = now
        }
      }
      o.sprite(COIN_FRAMES[0], 0, 1)
      o.text(String(score), 11, -1)
      for (let l = 0; l < lives; l++) o.sprite(HEART, 120 - l * 9, 2)
      o.line(0, GROUND + 1, 127, GROUND + 1)
      items.forEach((it, i) => {
        if (!it.on) return
        if (it.rock) o.sprite(SKULL, it.x, it.y)
        else o.sprite(COIN_FRAMES[(Math.floor(now / 120) + i) % 4], it.x, it.y)
      })
      const visible = clock >= hurt || Math.floor(now / 90) % 2 === 0
      if (visible) o.sprite(GAME_CHARACTER, x, PET_Y, dir < 0)
      if (state === "over") {
        o.ctx.fillStyle = "#000"
        o.rect(14, 14, 100, 38)
        o.ctx.fillStyle = "#fff"
        o.text("Game Over!", 64, 16, 16, "center")
        o.text(`${score} sats${topLine(score, getTop())}`, 64, 36, 10, "center")
      }
    },
  }
}

/**
 * Pickleball solo rally, ported from handlePickleballPractice in pickleball.cpp:
 * the CPU returns every ball; when it lands in your top zone tap once, in the
 * bottom zone tap twice, inside a window that shrinks as the rally grows.
 * Too few or too many taps ends the rally. Score = returns in a row.
 */
function pickleballScene(getTop: GetTop): Scene {
  const COURT_X = 4, COURT_Y = 12, COURT_W = 120, COURT_H = 48, NET_X = 64, MID_Y = COURT_Y + COURT_H / 2
  const TRAVEL = 350, REACT_START = 900, REACT_STEP = 50, REACT_MIN = 320, CONFIRM = 250
  type Phase = "fly" | "cpu" | "react"
  let state: "ready" | "play" | "over" = "ready"
  let phase: Phase = "fly"
  let phaseAt = 0, streak = 0, toPlayer = true, zone = 0, presses = 0, confirmAt = 0, overAt = 0
  let missLabel = "MISSED"
  const launch = (now: number, towardPlayer: boolean) => {
    toPlayer = towardPlayer
    zone = Math.random() < 0.5 ? 0 : 1
    phase = "fly"
    phaseAt = now
  }
  const end = (now: number, label: string) => {
    state = "over"
    overAt = now
    missLabel = label
  }
  const ball = (o: Oled, x: number, y: number) => {
    o.rect(x - 1, y - 2, 3, 5)
    o.rect(x - 2, y - 1, 5, 3)
  }
  const court = (o: Oled) => {
    o.text(`Rally ${streak}`, 2, 0)
    o.line(COURT_X, COURT_Y, COURT_X + COURT_W, COURT_Y)
    o.line(COURT_X, COURT_Y + COURT_H, COURT_X + COURT_W, COURT_Y + COURT_H)
    o.line(COURT_X, COURT_Y, COURT_X, COURT_Y + COURT_H)
    o.line(COURT_X + COURT_W, COURT_Y, COURT_X + COURT_W, COURT_Y + COURT_H)
    o.line(NET_X, COURT_Y, NET_X, COURT_Y + COURT_H)
    o.line(COURT_X, MID_Y, COURT_X + COURT_W, MID_Y)
  }
  // Text over the court gets a black backing, as on the OLED it overwrites the lines
  const status = (o: Oled, t: string) => {
    o.ctx.fillStyle = "#000"
    o.rect(34, 50, 60, 12)
    o.ctx.fillStyle = "#fff"
    o.text(t, 64, 50, 10, "center")
  }
  return {
    interactive: true,
    press(now) {
      if (state === "ready") { streak = 0; state = "play"; launch(now, true); return }
      if (state === "over") { if (now - overAt > 600) state = "ready"; return }
      if (phase !== "react") return // early taps don't count
      presses++
      const required = zone === 0 ? 1 : 2
      if (presses === required) confirmAt = now
      if (presses > required) end(now, "TOO MANY")
    },
    frame(o, now) {
      o.clear()
      if (state === "ready") {
        o.text("Rally!", 64, 2, 16, "center")
        o.text("Top zone: tap once", 64, 24, 10, "center")
        o.text("Bottom: tap twice", 64, 36, 10, "center")
        o.text(getTop() ? `Top: ${getTop()}` : "Don't miss!", 64, 50, 10, "center")
        return
      }
      court(o)
      const required = zone === 0 ? 1 : 2
      const landY = zone === 0 ? 23 : 48
      if (state === "over") {
        status(o, missLabel)
        o.ctx.fillStyle = "#000"
        o.rect(14, 14, 100, 34)
        o.ctx.fillStyle = "#fff"
        o.text("Game Over!", 64, 15, 16, "center")
        o.text(`Rally ${streak}${topLine(streak, getTop())}`, 64, 34, 10, "center")
        return
      }
      if (phase === "fly") {
        const t = Math.min(1, (now - phaseAt) / TRAVEL)
        const sx = toPlayer ? 99 : 29, ex = toPlayer ? 29 : 99
        const f = t * 8
        const bx = sx + (ex - sx) * t
        const by = MID_Y + (landY - MID_Y) * t - (8 * f * (8 - f)) / 16
        ball(o, bx, by)
        if (t >= 1) {
          phaseAt = now
          if (toPlayer) { phase = "react"; presses = 0; confirmAt = 0 } else phase = "cpu"
        }
        return
      }
      if (phase === "cpu") {
        // The CPU always returns, a little sooner as the rally grows
        ball(o, 99, landY)
        if (now - phaseAt >= Math.max(160, 520 - streak * 25)) launch(now, true)
        return
      }
      // react: the ball sits in your court with the number of taps it needs
      ball(o, 29, landY)
      o.text(String(required), 35, landY - 6)
      status(o, required === 1 ? "PRESS 1" : "PRESS 2")
      const windowMs = Math.max(REACT_MIN, REACT_START - streak * REACT_STEP)
      const inWindow = now - phaseAt < windowMs
      const inConfirm = confirmAt > 0 && now - confirmAt < CONFIRM
      if (!inWindow && !inConfirm) {
        if (presses === required) { streak++; launch(now, false) }
        else end(now, "MISSED")
      }
    },
  }
}

function makeScene(mode: PetScreenMode, getTop: GetTop): Scene {
  switch (mode) {
    case "feed": return feedScene()
    case "flappy": return flappyScene(getTop)
    case "satcatcher": return satCatcherScene(getTop)
    case "pickleball": return pickleballScene(getTop)
    default: return homeScene()
  }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * frame:
 *   device      the screen inside a render of the device (marketing sections)
 *   bezel       just the screen in a simple dark bezel (games, small screens)
 *   responsive  bezel on phones, device from md up
 */
export type PetScreenFrame = "device" | "bezel" | "responsive"

export function PetScreen({
  mode,
  label,
  className = "",
  showHint = true,
  frame = "device",
  top,
}: {
  mode: PetScreenMode
  label: string
  /** For games: the #1 score on the leaderboard, shown as the score to beat */
  top?: number
  className?: string
  /** The "Tap the pet to play" line under the device */
  showHint?: boolean
  frame?: PetScreenFrame
}) {
  const screenRef = useRef<HTMLCanvasElement>(null)
  const sceneRef = useRef<Scene | null>(null)
  const [focused, setFocused] = useState(false)
  const topRef = useRef(top)
  topRef.current = top

  useEffect(() => {
    const screen = screenRef.current
    if (!screen) return
    const off = document.createElement("canvas")
    off.width = W
    off.height = H
    const oled = new Oled(off)
    const out = screen.getContext("2d")!
    const scene = makeScene(mode, () => topRef.current)
    sceneRef.current = scene

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    let visible = true
    let raf = 0
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting }, { threshold: 0.05 })
    io.observe(screen)

    let drawn = false
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw)
      if (!visible) return
      // Reduced motion: demo screens show one still frame; games still play on input
      if (reduced && !scene.interactive && drawn) return
      drawn = true
      scene.frame(oled, now)
      out.imageSmoothingEnabled = false
      out.clearRect(0, 0, screen.width, screen.height)
      out.drawImage(off, 0, 0, screen.width, screen.height)
    }
    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      io.disconnect()
    }
  }, [mode])

  const press = () => sceneRef.current?.press?.(performance.now())
  const interactive = INTERACTIVE_MODES.includes(mode)

  // One frame-sized tap target. touch-action: manipulation turns off
  // double-tap-to-zoom, which otherwise swallows quick second taps (Pickleball
  // needs two) on iOS browsers; pointerdown reacts without the click delay.
  const tapProps = interactive
    ? {
        onPointerDown: (e: React.PointerEvent) => {
          if (e.pointerType === "mouse" && e.button !== 0) return
          e.preventDefault()
          press()
        },
        style: { touchAction: "manipulation", WebkitTapHighlightColor: "transparent" } as React.CSSProperties,
      }
    : {}

  const device = frame === "device"
  const responsive = frame === "responsive"
  // Literal class strings so Tailwind generates them
  const FRAME = {
    device: "aspect-[2/1]",
    bezel: "rounded-2xl bg-[#0c0c12] p-3 ring-1 ring-white/10 shadow-[0_0_48px_rgba(139,92,246,0.18)]",
    responsive:
      "md:aspect-[2/1] max-md:rounded-2xl max-md:bg-[#0c0c12] max-md:p-3 max-md:ring-1 max-md:ring-white/10 max-md:shadow-[0_0_48px_rgba(139,92,246,0.18)]",
  }[frame]
  const GLASS = { device: "", bezel: "rounded-lg bg-black p-[3%]", responsive: "max-md:rounded-lg max-md:bg-black max-md:p-[3%]" }[frame]
  const CANVAS = {
    device: "absolute left-[43.24%] top-[32.20%] w-[22.15%] h-[22.15%]",
    bezel: "block aspect-[2/1] w-full",
    responsive: "max-md:block max-md:aspect-[2/1] max-md:w-full md:absolute md:left-[43.24%] md:top-[32.20%] md:w-[22.15%] md:h-[22.15%]",
  }[frame]

  return (
    <div className={className}>
      <div
        {...tapProps}
        className={[
          "relative w-full select-none",
          interactive ? "cursor-pointer" : "",
          FRAME,
        ].join(" ")}
      >
        {/* The device, straight on (rendered from the case STLs); the screen sits in its window */}
        {(device || responsive) && (
          <img
            src="/satoshi-pet/pet-frame.webp"
            alt=""
            aria-hidden="true"
            width={1400}
            height={700}
            className={`absolute inset-0 h-full w-full select-none ${responsive ? "max-md:hidden" : ""}`}
            draggable={false}
          />
        )}
        {/* The OLED's black glass: fills the window so the pixels sit inset from the bezel */}
        {(device || responsive) && (
          <div
            aria-hidden="true"
            className={`absolute z-10 left-[40.12%] top-[29.08%] w-[28.39%] h-[28.39%] rounded-[2px] bg-black ${responsive ? "max-md:hidden" : ""}`}
          />
        )}
        <div className={GLASS}>
          <canvas
            ref={screenRef}
            width={W * 4}
            height={H * 4}
            role={interactive ? "button" : "img"}
            aria-label={label}
            tabIndex={interactive ? 0 : -1}
            onKeyDown={(e) => {
              if (!interactive) return
              if (e.key === " " || e.key === "Enter" || e.key === "ArrowUp") {
                e.preventDefault()
                press()
              }
            }}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            className={[
              "z-10 bg-black [image-rendering:pixelated] select-none outline-none",
              interactive ? "focus-visible:ring-2 focus-visible:ring-[#F7931A]" : "",
              CANVAS,
            ].join(" ")}
          />
        </div>
      </div>
      {/* Always takes its line, so the device doesn't shift when a game comes on */}
      {showHint && (
        <p className={`mt-2 text-center text-xs text-white/45 ${interactive ? "" : "invisible"}`} aria-hidden={!interactive}>
          {focused ? "Space or tap to play" : "Tap the pet to play"}
        </p>
      )}
    </div>
  )
}
