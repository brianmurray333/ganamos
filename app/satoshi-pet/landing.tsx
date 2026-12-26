"use client"

/**
 * The satoshipet.com landing page (the "sunny playroom" design). Markup was
 * ported from the design canvas; the live parts are wired here: prices, the
 * order button (opens checkout in page.tsx), live high scores, the playable
 * games in the Play lightbox, the exploded build view and the spinning case.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { PetScreen, type PetScreenMode } from "./pet-screen"
import { GameIcon, PetAvatar } from "./leaderboard-icons"
import { shownGames, type SiteGame } from "./games"
import { BoardScroller } from "./board-scroller"
import { HowItWorksEconomy } from "./how-it-works"
import { ChoreDemo, ForParents, SavingsVsCoins } from "./parents"
import type { GameType } from "@/lib/game-types"
import { STORE_POLICY_LINKS } from "@/lib/store-policies"
import "./landing.css"

/** The games with a browser version, played in the Play lightbox */
type Game = "flappy" | "satcatcher" | "pickleball"
type Entry = { rank: number; petName: string; petType?: string | null; score: number }
type Board = Entry[] | "error" | undefined

const GAMES: Record<Game, { title: string; unit: string; hint: string; mode: PetScreenMode }> = {
  flappy: { title: "Flappy Pet", unit: "WALLS", hint: "Tap the screen (or press space) to flap through the gaps.", mode: "flappy" },
  satcatcher: { title: "Sat Catcher", unit: "SATS", hint: "Tap to turn around. Catch sats, dodge skulls.", mode: "satcatcher" },
  pickleball: { title: "Pickleball", unit: "RALLY", hint: "Tap once for a high ball, twice for a low one.", mode: "pickleball" },
}
const RANKS = ["1ST", "2ND", "3RD", "4TH", "5TH"]
const RANK_COLORS = ["#ff3b3b", "#ff9f1a", "#ffe23b", "#3bff74", "#3bd9ff"]
const ROW: React.CSSProperties = { display: "grid", gridTemplateColumns: "3.6em 1fr 4em", gap: "0 10px", alignItems: "center", fontSize: "11px" }
/** A board's header: the game's menu icon from the pet, then its name */
const BOARD_TITLE: React.CSSProperties = { margin: "0", display: "flex", alignItems: "center", justifyContent: "center", gap: "10px", fontSize: "13px", color: "#ffe23b" }

/** Header links: short labels, so they fit one row on desktop */
const NAV: [string, string][] = [
  ["#demo", "How it works"],
  ["#story", "Story"],
  ["#parents", "Parents"],
  ["#scores", "Scores"],
  ["#diy", "DIY"],
  ["#faq", "FAQ"],
]

const PARTS = [
  { n: "1", name: "Heltec WiFi Kit 32 V3", desc: "ESP32 board with OLED display", price: "~$18", href: "https://www.amazon.com/dp/B07DKD79Y9?th=1", tint: "#FFF4E5", ink: "#a35400" },
  { n: "2", name: "LiPo Battery 3.7V", desc: "1000-2000mAh with JST connector", price: "~$8", href: "https://www.amazon.com/dp/B0FMY3M1YX?th=1", tint: "#DCF5E5", ink: "#15803d" },
  { n: "3", name: "Active Buzzer 5V (10 pack)", desc: "For sound effects", price: "~$6", href: "https://www.amazon.com/dp/B01N7NHSY6", tint: "#EDE6FF", ink: "#6d28d9" },
  { n: "4", name: "Tactile Buttons (pack)", desc: "Optional external button", price: "~$6", href: "https://www.amazon.com/dp/B07GN1K4HG", tint: "#FFF4E5", ink: "#a35400" },
  { n: "5", name: "Jumper Wires", desc: "For connecting buzzer & button", price: "~$7", href: "https://www.amazon.com/EDGELEC-Breadboard-Optional-Assorted-Multicolored/dp/B07GD2BWPY", tint: "#DCF5E5", ink: "#15803d" },
]

/** Top 5 pets (each pet's best) for each game, from the same leaderboards the pets show */
function useTopFives(games: GameType[]): Partial<Record<GameType, Board>> {
  const [boards, setBoards] = useState<Partial<Record<GameType, Board>>>({})
  const key = games.join(",")
  useEffect(() => {
    let cancelled = false
    for (const game of key.split(",") as GameType[]) {
      const set = (b: Board) => { if (!cancelled) setBoards((o) => ({ ...o, [game]: b })) }
      fetch(`/api/leaderboard?game=${game}&best=1`)
        .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
        .then((d) => set(((d.leaderboard as Entry[]) ?? []).slice(0, 5)))
        .catch(() => set("error"))
    }
    return () => { cancelled = true }
  }, [key])
  return boards
}

/** "sats" after the headline number: same font, smaller */
const satsWord: React.CSSProperties = { fontSize: "0.6em" }
const PLAY_BUTTON: React.CSSProperties = {display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "10px", border: "0", borderRadius: "999px", background: "#8b5cf6", color: "#fff", font: "inherit", fontWeight: "800", fontSize: "18px", padding: "14px 22px", cursor: "pointer"}

/** One game's high score board, with its Play button (or "Coming soon" without a browser version) */
function ScoreBoard({ game, board, onPlay }: { game: SiteGame; board: Board; onPlay: () => void }) {
  return (
    <div style={{display: "flex", flexDirection: "column", gap: "14px"}} data-board={game.id}>
      <div style={{flex: "1", background: "#000", border: "4px double rgba(247, 147, 26, 0.75)", borderRadius: "4px", padding: "22px 20px", fontFamily: "var(--spv-arcade), 'Press Start 2P', monospace", color: "#fff", display: "flex", flexDirection: "column", gap: "14px"}}>
        <p style={BOARD_TITLE}><GameIcon game={game.id} size={28} /><span>{game.name.toUpperCase()}</span></p>
        <p style={{margin: "0", textAlign: "center", fontSize: "10px", color: "#3bd9ff"}}>TOP PETS</p>
        <div style={{display: "grid", gridTemplateColumns: "3.6em 1fr 4em", gap: "0 10px", fontSize: "9px", color: "rgba(255, 255, 255, 0.5)"}}><span>RANK</span><span>NAME</span><span style={{textAlign: "right"}}>{game.unit}</span></div>
        <ScoreRows board={board} />
      </div>
      {game.playable ? (
        <button type="button" onClick={onPlay} aria-label={`Play ${game.name}`} style={PLAY_BUTTON}><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 11h4M8 9v4" /><path d="M15 12h.01M18 10h.01" /><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59l-.9 7.98A2.38 2.38 0 0 0 4.17 19c.66 0 1.29-.27 1.73-.76L8 16h8l2.1 2.24c.44.49 1.07.76 1.73.76a2.38 2.38 0 0 0 2.37-2.43l-.9-7.98A4 4 0 0 0 17.32 5z" /></svg>Play</button>
      ) : (
        <p data-coming-soon={game.id} style={{...PLAY_BUTTON, margin: "0", cursor: "default", background: "transparent", boxShadow: "inset 0 0 0 2px rgba(255, 255, 255, 0.25)", color: "rgba(255, 255, 255, 0.75)"}}><span style={{display: "inline-block", width: "0", height: "22px"}} aria-hidden="true" />Coming soon</p>
      )}
    </div>
  )
}

function ScoreRows({ board }: { board: Board }) {
  if (board === undefined) {
    return <p style={{ margin: 0, padding: "26px 0", textAlign: "center", fontSize: "10px", color: "rgba(255,255,255,0.5)" }}>LOADING...</p>
  }
  if (board === "error") {
    return <p style={{ margin: 0, padding: "26px 0", textAlign: "center", fontSize: "10px", lineHeight: 2.2, color: "rgba(255,255,255,0.7)" }}>SCORES ARE<br />TAKING A NAP</p>
  }
  if (board.length === 0) {
    return (
      <p style={{ margin: 0, padding: "26px 0", textAlign: "center", fontSize: "10px", lineHeight: 2.2, color: "rgba(255,255,255,0.7)" }}>
        NO SCORES YET<br /><span style={{ color: "#ffe23b" }}>BE THE FIRST!</span>
      </p>
    )
  }
  return (
    <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "14px" }}>
      {board.map((e, i) => (
        <li key={`${e.rank}-${e.petName}`} style={{ ...ROW, color: RANK_COLORS[i] }}>
          <span>{RANKS[i]}</span>
          <span style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
            <PetAvatar petType={e.petType} size={16} />
            <span title={e.petName} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.petName.toUpperCase()}</span>
          </span>
          <span style={{ textAlign: "right" }}>{e.score}</span>
        </li>
      ))}
    </ol>
  )
}

export function SatoshiPetLanding({
  onOrder,
  orderWord,
  price,
  wasPrice,
  wasSats,
  priceNote,
  payLine,
  banner,
  sats,
  faqs,
  firmwareHref,
  stlHref,
  signupHref,
  connectHref,
  leaderboardHref,
}: {
  onOrder: () => void
  orderWord: string
  /** The bitcoin price in dollars ("$45"): beside the sats, or the headline while the rate is unknown */
  price: string
  /** The usual bitcoin price in dollars, struck through, when `price` is a friend (referral) price */
  wasPrice?: string
  /** The usual bitcoin price in round sats ("46,000"), struck through instead of `wasPrice` when known */
  wasSats?: string | null
  /** A line under the price (the regular price and the bitcoin discount) */
  priceNote?: string
  /** How to pay, under the order button (default "Pay with Bitcoin Lightning") */
  payLine?: string
  /** Shown above everything (the referral banner) */
  banner?: React.ReactNode
  /** The headline: the bitcoin price in round sats at the live rate ("46,000"), with ≈ `price` beside it; null while unknown */
  sats: string | null
  faqs: { q: string; a: React.ReactNode }[]
  firmwareHref: string
  stlHref: string
  signupHref: string
  connectHref: string
  leaderboardHref: string
}) {
  const [view, setView] = useState<"exploded" | "case">("exploded")
  const [hov, setHov] = useState(0)
  const [game, setGame] = useState<Game | "">("")
  const [frame, setFrame] = useState(0)
  const drag = useRef<{ x: number } | null>(null)
  // Phone menu (the hamburger): closes on Escape or a tap outside the header
  const [menuOpen, setMenuOpen] = useState(false)
  const headerRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!menuOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuOpen(false) }
    const onDown = (e: PointerEvent) => { if (!headerRef.current?.contains(e.target as Node)) setMenuOpen(false) }
    window.addEventListener("keydown", onKey)
    window.addEventListener("pointerdown", onDown)
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("pointerdown", onDown) }
  }, [menuOpen])

  // Released games only (games.ts): three fill the row; more scroll sideways
  const shown = useMemo(() => shownGames(), [])
  const boards = useTopFives(shown.map((s) => s.id))

  // The printed case turns on its own (72 frames), paused while dragged or for reduced motion
  useEffect(() => {
    if (view !== "case") return
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    const t = setInterval(() => { if (!drag.current) setFrame((f) => (f + 1) % 72) }, 115)
    return () => clearInterval(t)
  }, [view])

  // Lightbox: Escape closes it, and the page behind it doesn't scroll
  const closePlay = useCallback(() => setGame(""), [])
  // Focus moves into the game (so Space plays), Tab stays inside the dialog,
  // and focus returns to the Play button on close
  const dialogRef = useRef<HTMLDivElement>(null)
  const isOpen = !!game
  useEffect(() => {
    if (!isOpen) return
    const opener = document.activeElement as HTMLElement | null
    const focusables = () =>
      Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button, a[href], [tabindex]:not([tabindex="-1"])') ?? [])
    requestAnimationFrame(() => (dialogRef.current?.querySelector<HTMLElement>("canvas[tabindex='0']") ?? focusables()[0])?.focus())
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { closePlay(); return }
      if (e.key !== "Tab") return
      const els = focusables()
      if (els.length === 0) return
      const first = els[0], last = els[els.length - 1]
      const active = document.activeElement
      if (!dialogRef.current?.contains(active)) { e.preventDefault(); first.focus() }
      else if (e.shiftKey && active === first) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus() }
    }
    window.addEventListener("keydown", onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = "hidden"
    return () => {
      window.removeEventListener("keydown", onKey)
      document.body.style.overflow = prev
      opener?.focus?.()
    }
  }, [isOpen, closePlay])

  const step = (d: number) => setFrame((f) => (((f + d) % 72) + 72) % 72)
  const exploded = view !== "case"
  const g = game ? GAMES[game] : null
  const playBoard = game ? boards[game] : undefined

  const hover = useMemo(() => {
    const o: Record<string, unknown> = {}
    for (const i of [1, 2, 3, 4, 5]) {
      o["exCls" + i] = hov ? (hov === i ? "ex-hot" : "ex-dim") : ""
      o["exEnter" + i] = () => setHov(i)
      o["keyBg" + i] = hov === i ? "#EDE6FF" : "transparent"
      o["keyOp" + i] = hov && hov !== i ? "0.4" : "1"
    }
    return o
  }, [hov])

  const v: any = {
    order: (e: React.MouseEvent) => { e.preventDefault(); onOrder() },
    orderWord, price, wasPrice, wasSats, priceNote, payLine, sats, faqs,
    firmwareHref, stlHref, signupHref, connectHref, leaderboardHref,
    scoreBoards: shown.length <= 3 ? (
      <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(300px, 100%), 1fr))", gap: "20px"}}>
        {shown.map((s) => <ScoreBoard key={s.id} game={s} board={boards[s.id]} onPlay={() => setGame(s.id as Game)} />)}
      </div>
    ) : (
      <BoardScroller label="High scores, one board per game">
        {shown.map((s) => <ScoreBoard key={s.id} game={s} board={boards[s.id]} onPlay={() => setGame(s.id as Game)} />)}
      </BoardScroller>
    ),
    viewExploded: exploded, viewCase: !exploded,
    playing: !!game,
    closePlay,
    keepOpen: (e: React.MouseEvent) => e.stopPropagation(),
    playTitle: g?.title ?? "", playHint: g?.hint ?? "", playUnit: g?.unit ?? "",
    petMode: g?.mode ?? "home",
    playRows: Array.isArray(playBoard)
      ? playBoard.map((e, i) => ({ rank: RANKS[i], pet: e.petName.toUpperCase(), score: e.score, color: RANK_COLORS[i] }))
      : [],
    playTop: Array.isArray(playBoard) ? playBoard[0]?.score : undefined,
    playEmpty: !!g && (!Array.isArray(playBoard) || playBoard.length === 0),
    exStage: hov ? "ex-hold" : "",
    exLeave: () => setHov(0),
    ...hover,
    showExploded: () => setView("exploded"), showCase: () => setView("case"),
    tabExplodedBg: exploded ? "#8b5cf6" : "transparent", tabExplodedInk: exploded ? "#fff" : "#5b21b6",
    tabCaseBg: exploded ? "transparent" : "#8b5cf6", tabCaseInk: exploded ? "#5b21b6" : "#fff",
    casePos: ((frame * 100) / 71).toFixed(3) + "% 0",
    caseLeft: () => step(-6), caseRight: () => step(6),
    caseDown: (e: React.PointerEvent) => {
      drag.current = { x: e.clientX }
      ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
    },
    caseMove: (e: React.PointerEvent) => {
      if (!drag.current) return
      const dx = e.clientX - drag.current.x
      if (Math.abs(dx) < 4) return
      const n = Math.trunc(dx / 4)
      drag.current.x += n * 4
      step(n)
    },
    caseUp: () => { drag.current = null },
    parts: PARTS,
    dialogRef,
  }

  return (
    <div className="spv">
      {banner}
      <div style={{fontFamily: "var(--spv-nunito), Nunito, system-ui, sans-serif", color: "#1F1A3D", background: "#FFF7E8", width: "100%"}}>

      <header ref={headerRef} style={{position: "relative", maxWidth: "1200px", margin: "0 auto", padding: "20px 24px", display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "16px"}}>
        <a href="/" aria-label="SatoshiPet home" className="spv-logo" style={{display: "inline-flex", alignItems: "center", gap: "10px", textDecoration: "none", background: "#fff", border: "4px solid #1F1A3D", borderRadius: "20px", padding: "6px 16px 6px 8px", transform: "rotate(-3deg)", boxShadow: "4px 4px 0 #1F1A3D"}}>
          <span style={{width: "40px", height: "40px", borderRadius: "50%", background: "#8b5cf6", display: "grid", placeItems: "center", flex: "none"}}>
            <img src="/satoshi-pet/v2/paw.svg" alt="" width={24} height={24} style={{width: "24px", height: "24px"}} />
          </span>
          <span style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "26px", color: "#1F1A3D"}}>SatoshiPet</span>
        </a>
        <nav className="spv-nav" aria-label="Sections" style={{display: "flex", flexWrap: "wrap", gap: "8px 26px", fontWeight: "800"}}>
          {NAV.map(([href, label]) => <a key={href} href={href} style={{textDecoration: "none"}}>{label}</a>)}
        </nav>
        <div style={{display: "flex", alignItems: "center", gap: "10px"}}>
          <a href="#order" onClick={v.order} className="spv-hdr-cta" style={{background: "#f7931a", color: "#fff", textDecoration: "none", fontWeight: "800", padding: "12px 24px", borderRadius: "999px"}}>{v.orderWord}</a>
          <button type="button" className="spv-menu-btn" aria-label={menuOpen ? "Close menu" : "Open menu"} aria-expanded={menuOpen} aria-controls="spv-menu" onClick={() => setMenuOpen((o) => !o)}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" aria-hidden="true">
              {menuOpen ? <path d="M6 6l12 12M18 6 6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
            </svg>
          </button>
        </div>
        {menuOpen && (
          <nav id="spv-menu" className="spv-menu" aria-label="Sections">
            {NAV.map(([href, label]) => <a key={href} href={href} onClick={() => setMenuOpen(false)}>{label}</a>)}
          </nav>
        )}
      </header>

      <section className="spv-hero" style={{maxWidth: "1200px", margin: "0 auto", padding: "28px 24px 24px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "32px"}}>
        <div style={{flex: "1 1 460px", minWidth: "0", maxWidth: "560px"}}>
          <h1 className="spv-h1" style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "72px", lineHeight: "0.98", margin: "0 0 18px"}}>A <span style={{color: "#f7931a"}}>Bitcoin pet</span> that makes earning and saving fun.</h1>
          <p className="spv-lede" style={{fontSize: "21px", lineHeight: "1.5", margin: "0 0 28px"}}>Kids earn real sats for chores, care for a virtual pet, and watch their savings grow.</p>
          <div style={{display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "4px 12px", marginBottom: "24px"}}>
            {v.wasPrice ? (
              <>
                {/* The usual price, as it always looks, crossed out; the friend price under it */}
                <s data-was-price="" style={{position: "relative", display: "inline-flex", alignItems: "baseline", gap: "8px", fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "40px", textDecoration: "none"}} aria-label={`Was ${v.wasSats ? `${v.wasSats} sats` : v.wasPrice}`}>
                  <img src="/satoshi-pet/v2/coin.png" alt="" width={34} height={34} style={{width: "34px", height: "34px", opacity: 0.55, alignSelf: "center"}} />
                  <span style={{opacity: 0.55}}>{v.wasSats ?? v.wasPrice}{v.wasSats && <span style={satsWord}> sats</span>}</span>
                  <span aria-hidden="true" style={{position: "absolute", left: "-4px", right: "-4px", top: "50%", height: "5px", marginTop: "-2px", background: "#e5484d", borderRadius: "3px", transform: "rotate(-6deg)"}} />
                </s>
                <span data-friend-price="" style={{flexBasis: "100%", display: "inline-flex", flexWrap: "wrap", alignItems: "baseline", gap: "6px 12px", fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "40px", color: "#15803d"}}>
                  {v.sats ? <span>{v.sats}<span style={satsWord}> sats</span></span> : v.price}
                  <span data-usd={v.sats ? "" : undefined} style={{fontFamily: "var(--spv-nunito), Nunito, sans-serif", fontSize: "18px", fontWeight: "800", color: v.sats ? "#6B6680" : "#1F1A3D"}}>{v.sats ? `≈ ${v.price}` : "in bitcoin"}</span>
                  <span style={{alignSelf: "center", fontFamily: "inherit", fontSize: "15px", fontWeight: "800", color: "#fff", background: "#15803d", borderRadius: "999px", padding: "3px 12px"}}>Friend price</span>
                </span>
              </>
            ) : (
              <span data-price="" style={{display: "inline-flex", flexWrap: "wrap", alignItems: "baseline", gap: "4px 8px", fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "40px"}}>
                <img src="/satoshi-pet/v2/coin.png" alt="" width={34} height={34} style={{width: "34px", height: "34px", alignSelf: "center"}} />
                {v.sats ? <span>{v.sats}<span style={satsWord}> sats</span></span> : v.price}
                <span data-usd={v.sats ? "" : undefined} style={{fontFamily: "var(--spv-nunito), Nunito, sans-serif", fontSize: "18px", fontWeight: "800", color: v.sats ? "#6B6680" : undefined, marginLeft: "4px"}}>{v.sats ? `≈ ${v.price}` : "in bitcoin"}</span>
              </span>
            )}
            {v.priceNote && <span data-price-note="" style={{flexBasis: "100%", fontSize: "16px", fontWeight: "700", color: "#6B6680"}}>{v.priceNote}</span>}
          </div>
          <div className="spv-hero-ctas" style={{display: "flex", flexWrap: "wrap", gap: "12px"}}>
            <a href="#order" onClick={v.order} style={{background: "#f7931a", color: "#fff", textDecoration: "none", fontWeight: "800", fontSize: "19px", padding: "17px 32px", borderRadius: "999px"}}>{v.orderWord} now</a>
            <a href="#demo" style={{background: "#fff", textDecoration: "none", fontWeight: "800", fontSize: "19px", padding: "17px 32px", borderRadius: "999px", boxShadow: "inset 0 0 0 3px #1F1A3D"}}>How it works</a>
          </div>
          <p style={{margin: "16px 0 0", fontSize: "15px", color: "#6B6680"}}>{v.payLine ?? "Pay with Bitcoin Lightning"} · In stock and ready to ship within the US</p>
        </div>

        <div className="spv-art" style={{flex: "1 1 520px", minWidth: "0", position: "relative", height: "470px"}} role="img" aria-label="Three SatoshiPets in a cluster, the big gold one on a keyring switching between a smile and +500 sats, with pop-up alerts: new job, sats earned, new high score and hungry">
          <div style={{position: "absolute", inset: "50px 20px 30px 40px", borderRadius: "50%", background: "#FFE9C7"}}></div>
          <div className="sp-bob-a" style={{position: "absolute", left: "70px", top: "96px"}}>
            <svg width="150" height="104" viewBox="0 0 150 104" aria-hidden="true"><rect x="4" y="4" width="142" height="96" rx="32" fill="#8b5cf6" stroke="#1F1A3D" strokeWidth="5" /><rect x="28" y="22" width="76" height="56" rx="10" fill="#1F1A3D" /><g className="sp-eye"><circle cx="54" cy="46" r="5" fill="#E4D9FF" /><circle cx="78" cy="46" r="5" fill="#E4D9FF" /></g><path d="M58 60q8 6 16 0" stroke="#E4D9FF" strokeWidth="4" fill="none" strokeLinecap="round" /><circle cx="124" cy="30" r="8" fill="#fff" stroke="#1F1A3D" strokeWidth="4" /></svg>
          </div>
          <div className="sp-bob-b" style={{position: "absolute", left: "96px", top: "270px"}}>
            <svg width="140" height="98" viewBox="0 0 140 98" aria-hidden="true"><rect x="4" y="4" width="132" height="90" rx="30" fill="#16a34a" stroke="#1F1A3D" strokeWidth="5" /><rect x="26" y="20" width="72" height="52" rx="10" fill="#1F1A3D" /><g className="sp-eye"><circle cx="50" cy="42" r="5" fill="#B9F5CC" /><circle cx="74" cy="42" r="5" fill="#B9F5CC" /></g><path d="M54 56q8 6 16 0" stroke="#B9F5CC" strokeWidth="4" fill="none" strokeLinecap="round" /><circle cx="116" cy="28" r="8" fill="#fff" stroke="#1F1A3D" strokeWidth="4" /></svg>
          </div>
          <div className="sp-bob" style={{position: "absolute", right: "30px", top: "100px"}}>
            <svg width="330" height="250" viewBox="0 0 330 250" aria-hidden="true">
              <circle cx="282" cy="30" r="22" fill="none" stroke="#1F1A3D" strokeWidth="7" />
              <path d="M270 50l-12 22" stroke="#1F1A3D" strokeWidth="7" strokeLinecap="round" />
              <rect x="10" y="66" width="290" height="176" rx="58" fill="#f7931a" stroke="#1F1A3D" strokeWidth="6" />
              <rect x="56" y="98" width="160" height="112" rx="18" fill="#1F1A3D" />
              <g className="sp-face">
                <g className="sp-eye"><circle cx="112" cy="148" r="8" fill="#FFE2BD" /><circle cx="160" cy="148" r="8" fill="#FFE2BD" /></g>
                <path d="M122 172q14 12 28 0" stroke="#FFE2BD" strokeWidth="6" fill="none" strokeLinecap="round" />
              </g>
              <g className="sp-alt"><text x="136" y="166" textAnchor="middle" style={{fontFamily: "var(--spv-baloo), sans-serif"}} fontWeight="800" fontSize="34" fill="#FFE2BD">+500</text></g>
              <circle cx="258" cy="122" r="14" fill="#fff" stroke="#1F1A3D" strokeWidth="5" />
              <circle cx="258" cy="186" r="7" fill="#1F1A3D" />
            </svg>
          </div>
          <img className="sp-coin" src="/satoshi-pet/v2/coin.png" alt="" style={{position: "absolute", left: "236px", top: "40px", width: "52px", height: "52px"}} />
          <img className="sp-coin" src="/satoshi-pet/v2/coin.png" alt="" style={{position: "absolute", right: "8px", top: "360px", width: "38px", height: "38px", animationDelay: "2s"}} />

          <div className="sp-note" style={{position: "absolute", left: "150px", top: "20px", animationDelay: "0s", display: "flex", alignItems: "center", gap: "10px", background: "#fff", borderRadius: "999px", padding: "10px 16px 10px 10px", boxShadow: "0 6px 18px rgba(31,26,61,0.12)", fontWeight: "800"}}>
            <span style={{width: "30px", height: "30px", borderRadius: "50%", background: "#DCF5E5", display: "grid", placeItems: "center"}}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#16a34a" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg></span>New job! Tidy up the park
          </div>
          <div className="sp-note" style={{position: "absolute", right: "40px", top: "382px", animationDelay: "3s", display: "flex", alignItems: "center", gap: "10px", background: "#fff", borderRadius: "999px", padding: "10px 16px 10px 10px", boxShadow: "0 6px 18px rgba(31,26,61,0.12)", fontWeight: "800"}}>
            <img src="/satoshi-pet/v2/coin.png" alt="" width={30} height={30} style={{width: "30px", height: "30px"}} />+500 sats earned
          </div>
          <div className="sp-note" style={{position: "absolute", left: "150px", top: "20px", animationDelay: "6s", display: "flex", alignItems: "center", gap: "10px", background: "#fff", borderRadius: "999px", padding: "10px 16px 10px 10px", boxShadow: "0 6px 18px rgba(31,26,61,0.12)", fontWeight: "800"}}>
            <span style={{width: "30px", height: "30px", borderRadius: "50%", background: "#EDE6FF", display: "grid", placeItems: "center"}}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#7c3aed" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z" /></svg></span>New high score!
          </div>
          <div className="sp-note" style={{position: "absolute", right: "40px", top: "382px", animationDelay: "9s", display: "flex", alignItems: "center", gap: "10px", background: "#fff", borderRadius: "999px", padding: "10px 16px 10px 10px", boxShadow: "0 6px 18px rgba(31,26,61,0.12)", fontWeight: "800"}}>
            <span style={{width: "30px", height: "30px", borderRadius: "50%", background: "#FFE9CC", display: "grid", placeItems: "center"}}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#c26a00" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 11h18M5 11a7 7 0 0 0 14 0M12 4v3" /></svg></span>Your pet is hungry
          </div>
        </div>
      </section>

      <SavingsVsCoins />

      <ChoreDemo />

      <section id="story" style={{background: "#FFFFFF", padding: "8px 24px 80px"}}>
        <div className="spv-story" style={{maxWidth: "1200px", margin: "0 auto", background: "#F6F1FF", borderRadius: "48px", padding: "56px", display: "flex", flexDirection: "column", gap: "36px"}}>
          <div style={{display: "flex", flexWrap: "wrap", gap: "32px", alignItems: "end"}}>
            <div style={{flex: "1 1 420px", minWidth: "0"}}>
              <span style={{fontWeight: "800", color: "#6d28d9"}}>Our story · Made for families</span>
              <h2 className="spv-h2" style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "48px", lineHeight: "1.02", margin: "6px 0 14px"}}>You love Bitcoin. Give your kids a <span style={{color: "#8b5cf6"}}>fun way to discover it.</span></h2>
              <h3 style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "28px", lineHeight: "1.15", margin: "0 0 10px"}}>We built it so kids could hold bitcoin, not just hear about it</h3>
              <p style={{fontSize: "19px", lineHeight: "1.55", margin: "0"}}>Bitcoin is hard to see. SatoshiPet makes it something kids carry, earn and look after, so saving clicks early.</p>
            </div>
            <div style={{flex: "1 1 360px", display: "grid", gap: "10px"}}>
              <div style={{display: "flex", gap: "14px", alignItems: "center", background: "#fff", borderRadius: "22px", padding: "14px 18px"}}><img src="/satoshi-pet/v2/coin.png" alt="" width={34} height={34} style={{width: "34px", height: "34px"}} /><span><b style={{fontSize: "18px"}}>Make it physical.</b> Bitcoin they can hold.</span></div>
              <div style={{display: "flex", gap: "14px", alignItems: "center", background: "#fff", borderRadius: "22px", padding: "14px 18px"}}><span style={{width: "34px", height: "34px", borderRadius: "50%", background: "#16a34a", display: "grid", placeItems: "center", flex: "none"}}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg></span><span><b style={{fontSize: "18px"}}>Connect it to earning.</b> Sats come from real work.</span></div>
              <div style={{display: "flex", gap: "14px", alignItems: "center", background: "#fff", borderRadius: "22px", padding: "14px 18px"}}><span style={{width: "34px", height: "34px", borderRadius: "50%", background: "#8b5cf6", display: "grid", placeItems: "center", flex: "none"}}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 21s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.6-7 10-7 10z" /></svg></span><span><b style={{fontSize: "18px"}}>Make it fun.</b> A pet worth saving for.</span></div>
            </div>
          </div>
          <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: "22px"}}>
            <figure style={{margin: "0", display: "flex", flexDirection: "column", gap: "10px"}}>
              <div style={{position: "relative", width: "100%", aspectRatio: "1.618 / 1", borderRadius: "30px", overflow: "hidden"}}>
                <img src="/satoshi-pet/v2/planb-talk.jpg" alt="Brian presenting Bitcoin for Families at the Plan B Forum in El Salvador" style={{position: "absolute", inset: "0", width: "100%", height: "100%", objectFit: "cover"}} />
                <a href="https://rumble.com/v75u176-bitcoin-for-families-brian-murray-and-paul-itoi-plan-forum.html" target="_blank" rel="noopener" aria-label="Watch Bitcoin for Families at the Plan B Forum on Rumble" style={{position: "absolute", inset: "0", display: "grid", placeItems: "center", textDecoration: "none"}}><span style={{width: "76px", height: "76px", borderRadius: "50%", background: "rgba(31, 26, 61, 0.82)", display: "grid", placeItems: "center", boxShadow: "0 6px 20px rgba(31, 26, 61, 0.3)"}}><svg width="34" height="34" viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg></span><span style={{position: "absolute", left: "16px", bottom: "14px", background: "#fff", color: "#1F1A3D", fontWeight: "800", fontSize: "14px", padding: "6px 12px", borderRadius: "999px"}}>Watch the talk</span></a>
              </div>
              <figcaption style={{fontSize: "16px", fontWeight: "700"}}>&quot;Bitcoin for Families&quot; with Paul Itoi at the Plan B Forum</figcaption>
            </figure>
            <figure style={{margin: "0", display: "flex", flexDirection: "column", gap: "10px"}}>
              <div style={{position: "relative", width: "100%", aspectRatio: "1.618 / 1", borderRadius: "30px", overflow: "hidden"}}>
                <img src="/satoshi-pet/v2/bitcoin2025-stage.jpg" alt="Brian and Elizabeth Stark on stage at Bitcoin 2025 in Las Vegas" style={{position: "absolute", inset: "0", width: "100%", height: "100%", objectFit: "cover"}} />
                <a href="https://www.youtube.com/watch?v=fOUEiNAwiDE&t=22129s" target="_blank" rel="noopener" aria-label="Watch on YouTube from 6:08:49" style={{position: "absolute", inset: "0", display: "grid", placeItems: "center", textDecoration: "none"}}><span style={{width: "76px", height: "76px", borderRadius: "50%", background: "rgba(31, 26, 61, 0.82)", display: "grid", placeItems: "center", boxShadow: "0 6px 20px rgba(31, 26, 61, 0.3)"}}><svg width="34" height="34" viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg></span><span style={{position: "absolute", left: "16px", bottom: "14px", background: "#fff", color: "#1F1A3D", fontWeight: "800", fontSize: "14px", padding: "6px 12px", borderRadius: "999px"}}>Watch from 6:08:49</span></a>
              </div>
              <figcaption style={{fontSize: "16px", fontWeight: "700"}}>Sharing the idea with Elizabeth Stark at Bitcoin 2025 in Las Vegas <span style={{fontWeight: "600", color: "#6B6680"}}>(photo: Ryan Gentry)</span></figcaption>
            </figure>
          </div>
        </div>
      </section>

      <section id="kids" style={{background: "#EDE6FF", padding: "72px 24px"}}>
        <figure className="spv-quote" style={{maxWidth: "1000px", margin: "0 auto", background: "#fff", borderRadius: "48px", padding: "28px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "36px"}}>
          <img src="/satoshi-pet/v2/tom.jpg" alt="Tom smiling and holding up his red Satoshi Pet" width={900} height={900} loading="lazy" style={{flex: "1 1 280px", maxWidth: "380px", width: "100%", height: "auto", aspectRatio: "1 / 1", objectFit: "cover", borderRadius: "36px"}} />
          <div style={{flex: "1 1 340px", minWidth: "0"}}>
            <span style={{fontWeight: "800", color: "#6d28d9"}}>What kids say</span>
            <blockquote style={{margin: "8px 0 18px", fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "34px", lineHeight: "1.15", color: "#1F1A3D"}}>&ldquo;Satoshi Pets are amazing! I love how you can play games on them, and they kind of teach you how to do good deeds.&rdquo;</blockquote>
            <figcaption style={{display: "flex", alignItems: "center", gap: "10px", fontSize: "18px", fontWeight: "800"}}><img src="/satoshi-pet/v2/coin.png" alt="" width={28} height={28} style={{width: "28px", height: "28px"}} />Tom, Satoshi Pet owner</figcaption>
          </div>
        </figure>
      </section>

      <ForParents onOrder={v.order} orderWord={v.orderWord} />

      <section id="buy" style={{background: "#1F1A3D", color: "#fff", padding: "64px 24px"}}>
        <div style={{maxWidth: "760px", margin: "0 auto", textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", gap: "14px"}}>
          <img src="/satoshi-pet/v2/coin.png" alt="" width={60} height={60} style={{width: "60px", height: "60px"}} />
          <h2 className="spv-h2" style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "48px", lineHeight: "1.05", margin: "0"}}>Start their savings with a pet</h2>
          <p data-buy-price="" style={{margin: "0", fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "34px", color: "#FFE2BD"}}>
            {v.sats ? <>{v.sats}<span style={satsWord}> sats</span> <span style={{fontFamily: "var(--spv-nunito), Nunito, sans-serif", fontSize: "18px", color: "rgba(255, 255, 255, 0.75)"}}>≈ {v.price}</span></> : <>{v.price} <span style={{fontFamily: "var(--spv-nunito), Nunito, sans-serif", fontSize: "18px"}}>in bitcoin</span></>}
            {v.wasPrice && <span style={{marginLeft: "10px", verticalAlign: "middle", fontFamily: "var(--spv-nunito), Nunito, sans-serif", fontSize: "15px", color: "#fff", background: "#15803d", borderRadius: "999px", padding: "3px 12px"}}>Friend price</span>}
          </p>
          {v.priceNote && <p style={{margin: "0", fontSize: "16px", fontWeight: "700", color: "rgba(255, 255, 255, 0.75)"}}>{v.priceNote}</p>}
          <a href="#order" onClick={v.order} style={{marginTop: "8px", background: "#f7931a", color: "#fff", textDecoration: "none", fontWeight: "800", fontSize: "20px", padding: "18px 36px", borderRadius: "999px"}}>{v.orderWord} now</a>
          <p style={{margin: "0", fontSize: "15px", color: "rgba(255, 255, 255, 0.75)"}}>{v.payLine ?? "Pay with Bitcoin Lightning"} · Ships within the US</p>
          <a href="#diy" style={{color: "#fff", fontWeight: "800", fontSize: "15px"}}>Or build your own</a>
        </div>
      </section>

      <section id="how" style={{background: "#FFFFFF", padding: "72px 24px"}}>
        <div style={{maxWidth: "1200px", margin: "0 auto"}}>
          <p style={{margin: "0 0 6px", textAlign: "center", fontWeight: "800", color: "#c26a00"}}>The details</p>
          <h2 className="spv-h2" style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "48px", lineHeight: "1.05", textAlign: "center", margin: "0 auto 40px", maxWidth: "16em"}}>Make Bitcoin physical, fun and rewarding for your kids</h2>
          <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "22px"}}>
            <div style={{background: "#DCF5E5", borderRadius: "36px", padding: "16px 16px 26px", display: "flex", flexDirection: "column", gap: "18px"}}>
              <div style={{background: "#fff", borderRadius: "28px", height: "168px", display: "grid", placeItems: "center"}}><svg width="200" height="128" viewBox="0 0 220 140" role="img" aria-label="The pet showing a new job, then +500 sats"><rect x="6" y="6" width="208" height="128" rx="42" fill="#16a34a" stroke="#1F1A3D" strokeWidth="5" /><rect x="38" y="28" width="124" height="84" rx="12" fill="#1F1A3D" /><g className="sp-ab"><text x="100" y="66" textAnchor="middle" style={{fontFamily: "var(--spv-baloo), sans-serif"}} fontWeight="800" fontSize="22" fill="#B9F5CC">New job!</text><text x="100" y="90" textAnchor="middle" style={{fontFamily: "var(--spv-nunito), sans-serif"}} fontWeight="800" fontSize="12" fill="#B9F5CC">Tidy up the park</text></g><g className="sp-ba"><text x="100" y="80" textAnchor="middle" style={{fontFamily: "var(--spv-baloo), sans-serif"}} fontWeight="800" fontSize="30" fill="#B9F5CC">+500</text></g><circle cx="188" cy="48" r="9" fill="#fff" stroke="#1F1A3D" strokeWidth="4" /><circle cx="188" cy="96" r="5" fill="#1F1A3D" /></svg></div>
              <div style={{padding: "0 12px"}}>
                <span style={{fontWeight: "800", color: "#15803d"}}>Earn</span>
                <h3 style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontSize: "30px", margin: "2px 0 4px"}}>Jobs keep it alive</h3>
                <p style={{margin: "0", fontSize: "17px", lineHeight: "1.5"}}>Do jobs in Ganamos.<br />Every sat lands on the pet.</p>
              </div>
            </div>
            <div style={{background: "#EDE6FF", borderRadius: "36px", padding: "16px 16px 26px", display: "flex", flexDirection: "column", gap: "18px"}}>
              <div style={{background: "#fff", borderRadius: "28px", height: "168px", display: "grid", placeItems: "center"}}><svg width="200" height="128" viewBox="0 0 220 140" role="img" aria-label="The pet playing a paddle game"><rect x="6" y="6" width="208" height="128" rx="42" fill="#8b5cf6" stroke="#1F1A3D" strokeWidth="5" /><rect x="38" y="28" width="124" height="84" rx="12" fill="#1F1A3D" /><line x1="100" y1="36" x2="100" y2="104" stroke="#E4D9FF" strokeWidth="2" strokeDasharray="4 5" /><rect className="sp-padl" x="48" y="58" width="6" height="24" rx="3" fill="#E4D9FF" /><rect className="sp-padr" x="146" y="58" width="6" height="24" rx="3" fill="#E4D9FF" /><circle className="sp-ball" cx="62" cy="70" r="6" fill="#E4D9FF" /><circle cx="188" cy="48" r="9" fill="#fff" stroke="#1F1A3D" strokeWidth="4" /><circle cx="188" cy="96" r="5" fill="#1F1A3D" /></svg></div>
              <div style={{padding: "0 12px"}}>
                <span style={{fontWeight: "800", color: "#6d28d9"}}>Play</span>
                <h3 style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontSize: "30px", margin: "2px 0 4px"}}>Games keep it happy</h3>
                <p style={{margin: "0", fontSize: "17px", lineHeight: "1.5"}}>Play solo or with friends.<br />Winner takes the pot.</p>
              </div>
            </div>
            <div style={{background: "#FFE9CC", borderRadius: "36px", padding: "16px 16px 26px", display: "flex", flexDirection: "column", gap: "18px"}}>
              <div style={{background: "#fff", borderRadius: "28px", height: "168px", display: "grid", placeItems: "center"}}><svg width="200" height="128" viewBox="0 0 220 140" role="img" aria-label="The pet eats a carrot bite by bite, then closes its eyes with a happy smile"><defs><clipPath id="fd-clip"><rect x="104" y="20" width="110" height="100" /></clipPath></defs><rect x="6" y="6" width="208" height="128" rx="42" fill="#f7931a" stroke="#1F1A3D" strokeWidth="5" /><rect x="38" y="28" width="124" height="84" rx="12" fill="#1F1A3D" /><g className="fd-open"><circle cx="76" cy="58" r="6" fill="#FFE2BD" /><circle cx="110" cy="58" r="6" fill="#FFE2BD" /></g><g className="fd-happy" fill="none" stroke="#FFE2BD" strokeWidth="4" strokeLinecap="round"><path d="M69 61q7-9 14 0" /><path d="M103 61q7-9 14 0" /></g><ellipse className="fd-chomp" cx="93" cy="86" rx="9" ry="7" fill="#FFE2BD" /><path className="fd-smile" d="M81 82q12 13 24 0" fill="none" stroke="#FFE2BD" strokeWidth="4" strokeLinecap="round" /><g clipPath="url(#fd-clip)"><g className="fd-carrot"><path d="M100 86 140 77c6-1 9 3 9 9s-3 10-9 9z" fill="#FF9F2E" /><path d="M116 81l2 5M126 79l2 6M136 78l-1 5M122 91l2-4M132 93l1-4" stroke="#C2620A" strokeWidth="2" strokeLinecap="round" /><path d="M148 86c6-8 12-11 18-10M148 86c8-1 14 2 17 7M148 86c3-7 4-14 2-19" fill="none" stroke="#22C55E" strokeWidth="4" strokeLinecap="round" /></g></g><g className="fd-heart" fill="#FF7AA8"><path d="M142 46c0-4 6-5 7-1 1-4 7-3 7 1 0 4-7 8-7 8s-7-4-7-8z" /><path d="M128 36c0-3 4-4 5-1 1-3 5-2 5 1 0 3-5 6-5 6s-5-3-5-6z" /></g><circle cx="188" cy="48" r="9" fill="#fff" stroke="#1F1A3D" strokeWidth="4" /><circle cx="188" cy="96" r="5" fill="#1F1A3D" /></svg></div>
              <div style={{padding: "0 12px"}}>
                <span style={{fontWeight: "800", color: "#a35400"}}>Care</span>
                <h3 style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontSize: "30px", margin: "2px 0 4px"}}>Food keeps it happy</h3>
                <p style={{margin: "0", fontSize: "17px", lineHeight: "1.5"}}>Feed it with the coins it earns.<br />Forget, and it gets sad.</p>
              </div>
            </div>
          </div>
          <HowItWorksEconomy />
        </div>
      </section>

      <section id="scores" style={{background: "#1F1A3D", padding: "72px 24px", color: "#fff"}}>
        <div style={{maxWidth: "1200px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "28px"}}>
          <div style={{display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "end", gap: "16px"}}>
            <div style={{maxWidth: "640px"}}>
              <span style={{fontWeight: "800", color: "#c4b5fd"}}>Leaderboard</span>
              <h2 className="spv-h2" style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "48px", lineHeight: "1.02", margin: "6px 0 10px"}}>High scores</h2>
              <p style={{fontSize: "18px", lineHeight: "1.55", margin: "0", color: "rgba(255, 255, 255, 0.8)"}}>The best pets in every game. Play each one right in your browser.</p>
            </div>
            <a href={v.leaderboardHref} style={{background: "#f7931a", color: "#fff", textDecoration: "none", fontWeight: "800", fontSize: "17px", padding: "14px 24px", borderRadius: "999px"}}>See all high scores</a>
          </div>
          {v.scoreBoards}
        </div>
      </section>

      <section id="setup" style={{background: "#FFF7E8", padding: "72px 24px"}}>
        <div style={{maxWidth: "1200px", margin: "0 auto"}}>
          <h2 className="spv-h2" style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "44px", margin: "0 0 4px"}}>Setup</h2>
          <p style={{fontSize: "18px", color: "#6B6680", margin: "0 0 24px"}}>Three steps, a few minutes.</p>
          <ol style={{listStyle: "none", margin: "0", padding: "0", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: "18px"}}>
            <li style={{background: "#fff", borderRadius: "30px", padding: "26px"}}><span style={{display: "inline-grid", placeItems: "center", width: "40px", height: "40px", borderRadius: "50%", background: "#16a34a", color: "#fff", fontWeight: "800"}}>1</span><h3 style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontSize: "24px", margin: "12px 0 6px"}}>Make an account</h3><p style={{margin: "0", fontSize: "16px", lineHeight: "1.55"}}>Sign up free at <a href={v.signupHref} style={{fontWeight: "800", color: "#c26a00"}}>ganamos.earth</a>. Your pet shows the sats in that wallet.</p></li>
            <li style={{background: "#fff", borderRadius: "30px", padding: "26px"}}><span style={{display: "inline-grid", placeItems: "center", width: "40px", height: "40px", borderRadius: "50%", background: "#f7931a", color: "#fff", fontWeight: "800"}}>2</span><h3 style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontSize: "24px", margin: "12px 0 6px"}}>Connect to WiFi</h3><p style={{margin: "0", fontSize: "16px", lineHeight: "1.55"}}>Plug it in, join its &quot;SatoshiPet-Setup&quot; network on your phone and pick your home WiFi (2.4 GHz).</p></li>
            <li style={{background: "#fff", borderRadius: "30px", padding: "26px"}}><span style={{display: "inline-grid", placeItems: "center", width: "40px", height: "40px", borderRadius: "50%", background: "#8b5cf6", color: "#fff", fontWeight: "800"}}>3</span><h3 style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontSize: "24px", margin: "12px 0 6px"}}>Pair it</h3><p style={{margin: "0", fontSize: "16px", lineHeight: "1.55"}}>Open <a href={v.connectHref} style={{fontWeight: "800", color: "#c26a00"}}>Connect Pet</a> in the Ganamos app and type the 6-character code on its screen.</p></li>
          </ol>
        </div>
      </section>

      <section id="diy" style={{background: "#EDE6FF", padding: "72px 24px"}}>
        <div style={{maxWidth: "1200px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "32px"}}>
          <div style={{maxWidth: "720px"}}>
            <span style={{fontWeight: "800", color: "#6d28d9"}}>100% open source</span>
            <h2 className="spv-h2" style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "48px", lineHeight: "1.02", margin: "6px 0 12px"}}>Build Your Own Satoshi Pet</h2>
            <p style={{fontSize: "18px", lineHeight: "1.55", margin: "0"}}>Don&apos;t want to wait? Order the parts, print the case, flash the code, and you&apos;re ready to go.</p>
          </div>
          <div style={{display: "flex", flexWrap: "wrap", gap: "24px", alignItems: "stretch"}}>
            <div style={{flex: "1 1 380px", minWidth: "0", background: "#fff", borderRadius: "40px", padding: "28px", display: "flex", flexDirection: "column", alignItems: "center", gap: "16px"}}>
              <div role="tablist" aria-label="Model view" style={{display: "inline-flex", gap: "4px", background: "#EDE6FF", borderRadius: "999px", padding: "4px"}}>
                <button type="button" role="tab" aria-selected={v.viewExploded} onClick={v.showExploded} style={{border: "0", borderRadius: "999px", padding: "10px 18px", font: "inherit", fontWeight: "800", fontSize: "16px", cursor: "pointer", background: v.tabExplodedBg, color: v.tabExplodedInk}}>What&apos;s inside</button>
                <button type="button" role="tab" aria-selected={v.viewCase} onClick={v.showCase} style={{border: "0", borderRadius: "999px", padding: "10px 18px", font: "inherit", fontWeight: "800", fontSize: "16px", cursor: "pointer", background: v.tabCaseBg, color: v.tabCaseInk}}>The case</button>
              </div>
              {v.viewExploded && (<>
                <div style={{display: "flex", flexDirection: "column", alignItems: "center", gap: "16px", width: "100%"}}>
                <div className={`ex-stage ${v.exStage}`} role="group" aria-label="Exploded view of SatoshiPet, its parts stacked and turning slowly: case back, 1000 mAh LiPo battery, Heltec board, buzzer and case front" style={{width: "360px", height: "520px", position: "relative", maxWidth: "100%"}}>
                  <div className="ex-rig" style={{position: "absolute", inset: "0"}}>
                    <div className={`ex-part ${v.exCls1}`} onPointerEnter={v.exEnter1} onPointerLeave={v.exLeave} style={{position: "absolute", left: "60px", top: "160px", width: "240px", height: "150px", "--z0": "translateY(200px) rotateX(90deg)", "--z1": "translateY(222px) rotateX(90deg)"} as React.CSSProperties}>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-16px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" stroke="#1F1A3D" strokeWidth="2" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-15px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-14px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-13px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-12px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-11px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-10px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-9px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-8px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-7px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-6px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-5px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-4px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-3px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-2px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-1px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><rect x="4" y="4" width="232" height="142" rx="46" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(0px)"}}><svg width="240" height="150" viewBox="0 0 240 150"><rect x="4" y="4" width="232" height="142" rx="46" fill="#E57F0B" stroke="#1F1A3D" strokeWidth="5" /><rect x="22" y="22" width="196" height="106" rx="32" fill="#F7A33D" stroke="#C2620A" strokeWidth="3" /><circle cx="36" cy="34" r="9" fill="#fff" stroke="#1F1A3D" strokeWidth="4" /><circle cx="214" cy="126" r="13" fill="#1F1A3D" /><text x="214" y="131" textAnchor="middle" style={{fontFamily: "var(--spv-nunito), sans-serif"}} fontWeight="800" fontSize="14" fill="#fff">1</text></svg></div>
                    </div>
                    <div className={`ex-part ${v.exCls2}`} onPointerEnter={v.exEnter2} onPointerLeave={v.exLeave} style={{position: "absolute", left: "105px", top: "185px", width: "150px", height: "100px", "--z0": "translateY(118px) rotateX(90deg)", "--z1": "translateY(132px) rotateX(90deg)"} as React.CSSProperties}>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-10px)"}}><svg width="150" height="100" viewBox="0 0 150 100" aria-hidden="true"><rect x="20" y="8" width="126" height="84" rx="10" fill="#8A97AB" stroke="#1F1A3D" strokeWidth="2" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-9px)"}}><svg width="150" height="100" viewBox="0 0 150 100" aria-hidden="true"><rect x="20" y="8" width="126" height="84" rx="10" fill="#8A97AB" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-8px)"}}><svg width="150" height="100" viewBox="0 0 150 100" aria-hidden="true"><rect x="20" y="8" width="126" height="84" rx="10" fill="#8A97AB" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-7px)"}}><svg width="150" height="100" viewBox="0 0 150 100" aria-hidden="true"><rect x="20" y="8" width="126" height="84" rx="10" fill="#8A97AB" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-6px)"}}><svg width="150" height="100" viewBox="0 0 150 100" aria-hidden="true"><rect x="20" y="8" width="126" height="84" rx="10" fill="#8A97AB" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-5px)"}}><svg width="150" height="100" viewBox="0 0 150 100" aria-hidden="true"><rect x="20" y="8" width="126" height="84" rx="10" fill="#8A97AB" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-4px)"}}><svg width="150" height="100" viewBox="0 0 150 100" aria-hidden="true"><rect x="20" y="8" width="126" height="84" rx="10" fill="#8A97AB" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-3px)"}}><svg width="150" height="100" viewBox="0 0 150 100" aria-hidden="true"><rect x="20" y="8" width="126" height="84" rx="10" fill="#8A97AB" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-2px)"}}><svg width="150" height="100" viewBox="0 0 150 100" aria-hidden="true"><rect x="20" y="8" width="126" height="84" rx="10" fill="#8A97AB" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-1px)"}}><svg width="150" height="100" viewBox="0 0 150 100" aria-hidden="true"><rect x="20" y="8" width="126" height="84" rx="10" fill="#8A97AB" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(0px)"}}><svg width="150" height="100" viewBox="0 0 150 100"><path d="M2 40h18M2 52h18" stroke="#1F1A3D" strokeWidth="1" /><path d="M20 42H4M20 54H4" strokeWidth="4" strokeLinecap="round" stroke="#EF4444" /><path d="M20 54H4" strokeWidth="4" strokeLinecap="round" stroke="#1F1A3D" /><rect x="20" y="8" width="126" height="84" rx="10" fill="#CBD5E1" stroke="#1F1A3D" strokeWidth="4" /><rect x="34" y="26" width="98" height="48" rx="6" fill="#E2E8F0" /><text x="83" y="47" textAnchor="middle" style={{fontFamily: "var(--spv-nunito), sans-serif"}} fontWeight="800" fontSize="15" fill="#1F1A3D">1000 mAh</text><text x="83" y="65" textAnchor="middle" style={{fontFamily: "var(--spv-nunito), sans-serif"}} fontWeight="700" fontSize="12" fill="#475569">3.7V LiPo</text><circle cx="132" cy="80" r="11" fill="#1F1A3D" /><text x="132" y="85" textAnchor="middle" style={{fontFamily: "var(--spv-nunito), sans-serif"}} fontWeight="800" fontSize="13" fill="#fff">2</text></svg></div>
                    </div>
                    <div className={`ex-part ${v.exCls3}`} onPointerEnter={v.exEnter3} onPointerLeave={v.exLeave} style={{position: "absolute", left: "80px", top: "180px", width: "200px", height: "110px", "--z0": "translateY(32px) rotateX(90deg)", "--z1": "translateY(32px) rotateX(90deg)"} as React.CSSProperties}>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-4px)"}}><svg width="200" height="110" viewBox="0 0 200 110" aria-hidden="true"><rect x="3" y="3" width="194" height="104" rx="8" fill="#141C45" stroke="#1F1A3D" strokeWidth="1.5" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-3px)"}}><svg width="200" height="110" viewBox="0 0 200 110" aria-hidden="true"><rect x="3" y="3" width="194" height="104" rx="8" fill="#141C45" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-2px)"}}><svg width="200" height="110" viewBox="0 0 200 110" aria-hidden="true"><rect x="3" y="3" width="194" height="104" rx="8" fill="#141C45" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-1px)"}}><svg width="200" height="110" viewBox="0 0 200 110" aria-hidden="true"><rect x="3" y="3" width="194" height="104" rx="8" fill="#141C45" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(0px)"}}><svg width="200" height="110" viewBox="0 0 200 110"><rect x="3" y="3" width="194" height="104" rx="8" fill="#23306B" stroke="#1F1A3D" strokeWidth="4" /><g fill="#E5B94E"><circle cx="18" cy="12" r="2.4" /><circle cx="30" cy="12" r="2.4" /><circle cx="42" cy="12" r="2.4" /><circle cx="54" cy="12" r="2.4" /><circle cx="66" cy="12" r="2.4" /><circle cx="78" cy="12" r="2.4" /><circle cx="90" cy="12" r="2.4" /><circle cx="102" cy="12" r="2.4" /><circle cx="114" cy="12" r="2.4" /><circle cx="126" cy="12" r="2.4" /><circle cx="138" cy="12" r="2.4" /><circle cx="150" cy="12" r="2.4" /><circle cx="162" cy="12" r="2.4" /><circle cx="174" cy="12" r="2.4" /><circle cx="18" cy="98" r="2.4" /><circle cx="30" cy="98" r="2.4" /><circle cx="42" cy="98" r="2.4" /><circle cx="54" cy="98" r="2.4" /><circle cx="66" cy="98" r="2.4" /><circle cx="78" cy="98" r="2.4" /><circle cx="90" cy="98" r="2.4" /><circle cx="102" cy="98" r="2.4" /><circle cx="114" cy="98" r="2.4" /><circle cx="126" cy="98" r="2.4" /><circle cx="138" cy="98" r="2.4" /><circle cx="150" cy="98" r="2.4" /><circle cx="162" cy="98" r="2.4" /><circle cx="174" cy="98" r="2.4" /></g><rect x="40" y="24" width="106" height="62" rx="4" fill="#0B0B14" stroke="#64748B" strokeWidth="2" /><rect x="72" y="40" width="42" height="28" rx="9" fill="none" stroke="#7DD3FC" strokeWidth="2.5" /><circle cx="85" cy="51" r="2.5" fill="#7DD3FC" /><circle cx="101" cy="51" r="2.5" fill="#7DD3FC" /><path d="M87 58q6 5 12 0" fill="none" stroke="#7DD3FC" strokeWidth="2" strokeLinecap="round" /><rect x="156" y="36" width="28" height="28" rx="3" fill="#94A3B8" stroke="#1F1A3D" strokeWidth="2" /><rect x="0" y="44" width="14" height="20" rx="3" fill="#CBD5E1" stroke="#1F1A3D" strokeWidth="2" /><rect x="18" y="26" width="12" height="8" rx="2" fill="#E2E8F0" /><rect x="18" y="76" width="12" height="8" rx="2" fill="#E2E8F0" /><circle cx="184" cy="92" r="11" fill="#FACC15" stroke="#1F1A3D" strokeWidth="2" /><text x="184" y="97" textAnchor="middle" style={{fontFamily: "var(--spv-nunito), sans-serif"}} fontWeight="800" fontSize="13" fill="#1F1A3D">3</text></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(2px)"}}><svg width="200" height="110" viewBox="0 0 200 110" aria-hidden="true"><rect x="40" y="24" width="106" height="62" rx="4" fill="#0B0B14" stroke="#334155" strokeWidth="1.5" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(4px)"}}><svg width="200" height="110" viewBox="0 0 200 110" aria-hidden="true"><rect x="40" y="24" width="106" height="62" rx="4" fill="#0B0B14" stroke="#334155" strokeWidth="1.5" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(6px)"}}><svg width="200" height="110" viewBox="0 0 200 110" aria-hidden="true"><rect x="40" y="24" width="106" height="62" rx="4" fill="#0B0B14" stroke="#334155" strokeWidth="1.5" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(8px)"}}><svg width="200" height="110" viewBox="0 0 200 110" aria-hidden="true"><rect x="40" y="24" width="106" height="62" rx="4" fill="#0B0B14" stroke="#64748B" strokeWidth="2" /><rect x="72" y="40" width="42" height="28" rx="9" fill="none" stroke="#7DD3FC" strokeWidth="2.5" /><circle cx="85" cy="51" r="2.5" fill="#7DD3FC" /><circle cx="101" cy="51" r="2.5" fill="#7DD3FC" /><path d="M87 58q6 5 12 0" fill="none" stroke="#7DD3FC" strokeWidth="2" strokeLinecap="round" /></svg></div>
                    </div>
                    <div className={`ex-part ${v.exCls4}`} onPointerEnter={v.exEnter4} onPointerLeave={v.exLeave} style={{position: "absolute", left: "148px", top: "195px", width: "64px", height: "80px", "--z0": "translateY(-40px) rotateX(90deg)", "--z1": "translateY(-55px) rotateX(90deg)"} as React.CSSProperties}>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-18px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><path d="M24 54v24M40 54v24" stroke="#64748B" strokeWidth="3" strokeLinecap="round" /><circle cx="32" cy="30" r="26" fill="#2A2550" stroke="#0B0B14" strokeWidth="2" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-17px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-16px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-15px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-14px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-13px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-12px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-11px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-10px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-9px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-8px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-7px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-6px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-5px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-4px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-3px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-2px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-1px)"}}><svg width="64" height="80" viewBox="0 0 64 80" aria-hidden="true"><circle cx="32" cy="30" r="26" fill="#2A2550" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(0px)"}}><svg width="64" height="80" viewBox="0 0 64 80"><circle cx="32" cy="30" r="26" fill="#1F1A3D" /><circle cx="32" cy="30" r="17" fill="none" stroke="#475569" strokeWidth="3" /><circle cx="32" cy="30" r="5" fill="#0B0B14" stroke="#94A3B8" strokeWidth="2" /><text x="14" y="16" style={{fontFamily: "var(--spv-nunito), sans-serif"}} fontWeight="800" fontSize="12" fill="#fff">+</text><circle cx="54" cy="56" r="10" fill="#fff" stroke="#1F1A3D" strokeWidth="2.5" /><text x="54" y="60" textAnchor="middle" style={{fontFamily: "var(--spv-nunito), sans-serif"}} fontWeight="800" fontSize="12" fill="#1F1A3D">4</text></svg></div>
                    </div>
                    <div className={`ex-part ${v.exCls5}`} onPointerEnter={v.exEnter5} onPointerLeave={v.exLeave} style={{position: "absolute", left: "60px", top: "160px", width: "240px", height: "150px", "--z0": "translateY(-112px) rotateX(90deg)", "--z1": "translateY(-132px) rotateX(90deg)"} as React.CSSProperties}>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-14px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><path fillRule="evenodd" d="M50 4h140a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46H50A46 46 0 0 1 4 100V50A46 46 0 0 1 50 4ZM62 34a10 10 0 0 0-10 10v62a10 10 0 0 0 10 10h112a10 10 0 0 0 10-10V44a10 10 0 0 0-10-10Z" fill="#B4600A" stroke="#1F1A3D" strokeWidth="2" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-13px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><path fillRule="evenodd" d="M50 4h140a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46H50A46 46 0 0 1 4 100V50A46 46 0 0 1 50 4ZM62 34a10 10 0 0 0-10 10v62a10 10 0 0 0 10 10h112a10 10 0 0 0 10-10V44a10 10 0 0 0-10-10Z" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-12px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><path fillRule="evenodd" d="M50 4h140a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46H50A46 46 0 0 1 4 100V50A46 46 0 0 1 50 4ZM62 34a10 10 0 0 0-10 10v62a10 10 0 0 0 10 10h112a10 10 0 0 0 10-10V44a10 10 0 0 0-10-10Z" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-11px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><path fillRule="evenodd" d="M50 4h140a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46H50A46 46 0 0 1 4 100V50A46 46 0 0 1 50 4ZM62 34a10 10 0 0 0-10 10v62a10 10 0 0 0 10 10h112a10 10 0 0 0 10-10V44a10 10 0 0 0-10-10Z" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-10px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><path fillRule="evenodd" d="M50 4h140a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46H50A46 46 0 0 1 4 100V50A46 46 0 0 1 50 4ZM62 34a10 10 0 0 0-10 10v62a10 10 0 0 0 10 10h112a10 10 0 0 0 10-10V44a10 10 0 0 0-10-10Z" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-9px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><path fillRule="evenodd" d="M50 4h140a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46H50A46 46 0 0 1 4 100V50A46 46 0 0 1 50 4ZM62 34a10 10 0 0 0-10 10v62a10 10 0 0 0 10 10h112a10 10 0 0 0 10-10V44a10 10 0 0 0-10-10Z" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-8px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><path fillRule="evenodd" d="M50 4h140a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46H50A46 46 0 0 1 4 100V50A46 46 0 0 1 50 4ZM62 34a10 10 0 0 0-10 10v62a10 10 0 0 0 10 10h112a10 10 0 0 0 10-10V44a10 10 0 0 0-10-10Z" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-7px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><path fillRule="evenodd" d="M50 4h140a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46H50A46 46 0 0 1 4 100V50A46 46 0 0 1 50 4ZM62 34a10 10 0 0 0-10 10v62a10 10 0 0 0 10 10h112a10 10 0 0 0 10-10V44a10 10 0 0 0-10-10Z" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-6px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><path fillRule="evenodd" d="M50 4h140a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46H50A46 46 0 0 1 4 100V50A46 46 0 0 1 50 4ZM62 34a10 10 0 0 0-10 10v62a10 10 0 0 0 10 10h112a10 10 0 0 0 10-10V44a10 10 0 0 0-10-10Z" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-5px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><path fillRule="evenodd" d="M50 4h140a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46H50A46 46 0 0 1 4 100V50A46 46 0 0 1 50 4ZM62 34a10 10 0 0 0-10 10v62a10 10 0 0 0 10 10h112a10 10 0 0 0 10-10V44a10 10 0 0 0-10-10Z" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-4px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><path fillRule="evenodd" d="M50 4h140a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46H50A46 46 0 0 1 4 100V50A46 46 0 0 1 50 4ZM62 34a10 10 0 0 0-10 10v62a10 10 0 0 0 10 10h112a10 10 0 0 0 10-10V44a10 10 0 0 0-10-10Z" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-3px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><path fillRule="evenodd" d="M50 4h140a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46H50A46 46 0 0 1 4 100V50A46 46 0 0 1 50 4ZM62 34a10 10 0 0 0-10 10v62a10 10 0 0 0 10 10h112a10 10 0 0 0 10-10V44a10 10 0 0 0-10-10Z" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-2px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><path fillRule="evenodd" d="M50 4h140a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46H50A46 46 0 0 1 4 100V50A46 46 0 0 1 50 4ZM62 34a10 10 0 0 0-10 10v62a10 10 0 0 0 10 10h112a10 10 0 0 0 10-10V44a10 10 0 0 0-10-10Z" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(-1px)"}}><svg width="240" height="150" viewBox="0 0 240 150" aria-hidden="true"><path fillRule="evenodd" d="M50 4h140a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46H50A46 46 0 0 1 4 100V50A46 46 0 0 1 50 4ZM62 34a10 10 0 0 0-10 10v62a10 10 0 0 0 10 10h112a10 10 0 0 0 10-10V44a10 10 0 0 0-10-10Z" fill="#B4600A" /></svg></div>
                      <div style={{position: "absolute", inset: "0", transform: "translateZ(0px)"}}><svg width="240" height="150" viewBox="0 0 240 150"><path fillRule="evenodd" d="M50 4h140a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46H50A46 46 0 0 1 4 100V50A46 46 0 0 1 50 4ZM62 34a10 10 0 0 0-10 10v62a10 10 0 0 0 10 10h112a10 10 0 0 0 10-10V44a10 10 0 0 0-10-10Z" fill="#f7931a" stroke="#1F1A3D" strokeWidth="5" /><circle cx="210" cy="54" r="9" fill="#fff" stroke="#1F1A3D" strokeWidth="4" /><circle cx="210" cy="98" r="5" fill="#1F1A3D" /><circle cx="36" cy="34" r="9" fill="#fff" stroke="#1F1A3D" strokeWidth="4" /><circle cx="26" cy="122" r="13" fill="#1F1A3D" /><text x="26" y="127" textAnchor="middle" style={{fontFamily: "var(--spv-nunito), sans-serif"}} fontWeight="800" fontSize="14" fill="#fff">5</text></svg></div>
                    </div>
                  </div>
                </div>
                <ol style={{listStyle: "none", margin: "0", padding: "0", display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "6px 18px", fontSize: "15px", fontWeight: "700", width: "100%", maxWidth: "360px"}}>
                  <li className="ex-key" onPointerEnter={v.exEnter1} onPointerLeave={v.exLeave} style={{display: "flex", gap: "8px", alignItems: "center", background: v.keyBg1, opacity: v.keyOp1}}><span style={{width: "22px", height: "22px", borderRadius: "50%", background: "#1F1A3D", color: "#fff", display: "grid", placeItems: "center", fontSize: "12px", flex: "none"}}>1</span>Case back</li>
                  <li className="ex-key" onPointerEnter={v.exEnter2} onPointerLeave={v.exLeave} style={{display: "flex", gap: "8px", alignItems: "center", background: v.keyBg2, opacity: v.keyOp2}}><span style={{width: "22px", height: "22px", borderRadius: "50%", background: "#1F1A3D", color: "#fff", display: "grid", placeItems: "center", fontSize: "12px", flex: "none"}}>2</span>1000 mAh LiPo</li>
                  <li className="ex-key" onPointerEnter={v.exEnter3} onPointerLeave={v.exLeave} style={{display: "flex", gap: "8px", alignItems: "center", background: v.keyBg3, opacity: v.keyOp3}}><span style={{width: "22px", height: "22px", borderRadius: "50%", background: "#FACC15", color: "#1F1A3D", display: "grid", placeItems: "center", fontSize: "12px", flex: "none"}}>3</span>Heltec board</li>
                  <li className="ex-key" onPointerEnter={v.exEnter4} onPointerLeave={v.exLeave} style={{display: "flex", gap: "8px", alignItems: "center", background: v.keyBg4, opacity: v.keyOp4}}><span style={{width: "22px", height: "22px", borderRadius: "50%", background: "#fff", boxShadow: "inset 0 0 0 2px #1F1A3D", color: "#1F1A3D", display: "grid", placeItems: "center", fontSize: "12px", flex: "none"}}>4</span>Buzzer</li>
                  <li className="ex-key" onPointerEnter={v.exEnter5} onPointerLeave={v.exLeave} style={{display: "flex", gap: "8px", alignItems: "center", background: v.keyBg5, opacity: v.keyOp5}}><span style={{width: "22px", height: "22px", borderRadius: "50%", background: "#1F1A3D", color: "#fff", display: "grid", placeItems: "center", fontSize: "12px", flex: "none"}}>5</span>Case front</li>
                </ol>
                </div>
              </>)}
              {v.viewCase && (<>
                <div style={{display: "flex", flexDirection: "column", alignItems: "center", gap: "16px", width: "100%"}}>
                <div className="sp-case" role="img" aria-label="3D model of the printed case, two halves; drag to spin" onPointerDown={v.caseDown} onPointerMove={v.caseMove} onPointerUp={v.caseUp} onPointerLeave={v.caseUp} style={{width: "300px", height: "370px", backgroundPosition: v.casePos}}></div>
                <div style={{display: "flex", alignItems: "center", gap: "12px"}}>
                  <button type="button" aria-label="Turn left" onClick={v.caseLeft} style={{width: "44px", height: "44px", borderRadius: "50%", border: "0", background: "#EDE6FF", fontSize: "20px", fontWeight: "800", color: "#5b21b6", cursor: "pointer"}}>‹</button>
                  <span style={{fontWeight: "800", color: "#6B6680"}}>Drag to spin the case</span>
                  <button type="button" aria-label="Turn right" onClick={v.caseRight} style={{width: "44px", height: "44px", borderRadius: "50%", border: "0", background: "#EDE6FF", fontSize: "20px", fontWeight: "800", color: "#5b21b6", cursor: "pointer"}}>›</button>
                </div>
                </div>
              </>)}
              <div style={{display: "flex", flexWrap: "wrap", gap: "10px", justifyContent: "center"}}>
                <a href={v.firmwareHref} style={{background: "#1F1A3D", color: "#fff", textDecoration: "none", fontWeight: "800", fontSize: "17px", padding: "14px 22px", borderRadius: "999px"}}>Download firmware (.zip)</a>
                <a href={v.stlHref} style={{background: "#8b5cf6", color: "#fff", textDecoration: "none", fontWeight: "800", fontSize: "17px", padding: "14px 22px", borderRadius: "999px"}}>Download case STL</a>
              </div>
            </div>
            <div style={{flex: "1 1 480px", minWidth: "0", background: "#fff", borderRadius: "40px", padding: "28px 28px 20px", display: "flex", flexDirection: "column"}}>
              <div style={{display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "12px", marginBottom: "8px"}}>
                <h3 style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontSize: "28px", margin: "0"}}>Parts list</h3>
                <span style={{fontWeight: "800", color: "#a35400"}}>About $30–40 total</span>
              </div>
              <ul style={{listStyle: "none", margin: "0", padding: "0"}}>
                {v.parts.map((p: any, i: number) => (<React.Fragment key={i}>
                  <li style={{display: "flex", alignItems: "center", gap: "14px", padding: "14px 0", borderBottom: "1px solid #F1ECE4"}}>
                    <span style={{width: "44px", height: "44px", borderRadius: "14px", background: p.tint, display: "grid", placeItems: "center", flex: "none", fontWeight: "800", color: p.ink}}>{p.n}</span>
                    <span style={{flex: "1", minWidth: "0"}}><b style={{display: "block", fontSize: "17px"}}>{p.name}</b><span style={{fontSize: "15px", color: "#6B6680"}}>{p.desc}</span></span>
                    <span style={{fontWeight: "800", fontSize: "17px"}}>{p.price}</span>
                    <a href={p.href} style={{fontWeight: "800", fontSize: "15px", background: "#FFF4E5", color: "#8a4500", textDecoration: "none", padding: "8px 14px", borderRadius: "999px"}}>Buy</a>
                  </li>
                </React.Fragment>))}
              </ul>
              <p style={{margin: "14px 0 0", fontSize: "15px", color: "#6B6680"}}>Plus a 3D printer for the case, and a USB cable to flash the code.</p>
            </div>
          </div>
        </div>
      </section>

      <section id="faq" style={{background: "#FFF7E8", padding: "72px 24px"}}>
        <div style={{maxWidth: "860px", margin: "0 auto"}}>
          <h2 className="spv-h2" style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "44px", textAlign: "center", margin: "0 0 24px"}}>Frequently asked questions</h2>
          <div style={{display: "grid", gap: "12px"}}>
            {v.faqs.map((f: { q: string; a: React.ReactNode }) => (<details key={f.q} style={{background: "#fff", borderRadius: "24px", padding: "20px 24px"}}><summary style={{fontWeight: "800", fontSize: "19px", cursor: "pointer"}}>{f.q}</summary><p style={{margin: "10px 0 0", fontSize: "17px", lineHeight: "1.55"}}>{f.a}</p></details>))}
          </div>
        </div>
      </section>

      <section style={{background: "#f7931a", padding: "64px 24px 40px", textAlign: "center", color: "#fff"}}>
        <img className="sp-coin" src="/satoshi-pet/v2/coin.png" alt="" width={72} height={72} style={{width: "72px", height: "72px", display: "block", margin: "0 auto 14px"}} />
        <h2 className="spv-h2" style={{fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "52px", lineHeight: "1.02", margin: "0 0 12px"}}>Ready to make Bitcoin fun?</h2>
        <p style={{fontSize: "19px", margin: "0 auto 26px", maxWidth: "32em"}}>Order your Satoshi Pet today and start teaching the next generation about Bitcoin through play.</p>
        <a href="#order" onClick={v.order} style={{display: "inline-block", background: "#1F1A3D", color: "#fff", textDecoration: "none", fontWeight: "800", fontSize: "20px", padding: "18px 36px", borderRadius: "999px"}}>{v.orderWord} now</a>
        <nav aria-label="Footer" style={{margin: "44px auto 0", display: "flex", flexWrap: "wrap", justifyContent: "center", gap: "8px 20px", fontSize: "15px", fontWeight: "800"}}>
          {STORE_POLICY_LINKS.map((l) => (<a key={l.href} href={l.href} style={{color: "#fff"}}>{l.label}</a>))}
        </nav>
        <p style={{margin: "16px 0 0", fontSize: "14px"}}>© 2026 SatoshiPet · A product by Ganamos LLC</p>
      </section>


      {v.playing && (<>
        <div onClick={v.closePlay} style={{position: "fixed", inset: "0", zIndex: "50", background: "rgba(15, 12, 35, 0.78)", display: "grid", placeItems: "center", padding: "24px"}}>
          <div ref={v.dialogRef} role="dialog" aria-modal="true" aria-label={v.playTitle} onClick={v.keepOpen} style={{position: "relative", width: "100%", maxWidth: "980px", background: "#1F1A3D", borderRadius: "36px", padding: "28px", display: "flex", flexWrap: "wrap", gap: "24px", color: "#fff", boxShadow: "0 30px 80px rgba(0, 0, 0, 0.45)"}}>
            <button type="button" aria-label="Close" onClick={v.closePlay} style={{position: "absolute", top: "14px", right: "14px", width: "44px", height: "44px", borderRadius: "50%", border: "0", background: "rgba(255, 255, 255, 0.12)", color: "#fff", fontSize: "22px", fontWeight: "800", cursor: "pointer"}}>&#x2715;</button>
            <div style={{flex: "1 1 420px", minWidth: "0", display: "flex", flexDirection: "column", alignItems: "center", gap: "14px"}}>
              <h3 style={{margin: "0", fontFamily: "var(--spv-baloo), 'Baloo 2', sans-serif", fontWeight: "800", fontSize: "30px"}}>{v.playTitle}</h3>
              <div style={{width: "100%", maxWidth: "440px", aspectRatio: "1.6 / 1", background: "#f7931a", border: "6px solid #1F1A3D", boxShadow: "0 0 0 4px #f7931a", borderRadius: "64px", display: "grid", gridTemplateColumns: "1fr 44px", alignItems: "center", padding: "22px 10px 22px 26px"}}>
                <div style={{background: "#0B0B14", borderRadius: "14px", overflow: "hidden"}}>
                  <PetScreen key={v.petMode} mode={v.petMode} label={v.playHint} frame="bezel" showHint={false} className="spv-play-screen" top={v.playTop} />
                </div>
                <div style={{display: "flex", flexDirection: "column", alignItems: "center", gap: "46px"}}>
                  <span style={{width: "22px", height: "22px", borderRadius: "50%", background: "#fff", border: "4px solid #1F1A3D"}}></span>
                  <span style={{width: "12px", height: "12px", borderRadius: "50%", background: "#1F1A3D"}}></span>
                </div>
              </div>
              <p style={{margin: "0", fontSize: "17px", fontWeight: "700", color: "rgba(255, 255, 255, 0.8)", textAlign: "center"}}>{v.playHint}</p>
            </div>
            <div className="spv-play-board" style={{flex: "0 1 300px", minWidth: "260px", marginTop: "40px", background: "#000", border: "4px double rgba(247, 147, 26, 0.75)", borderRadius: "4px", padding: "22px 20px", fontFamily: "var(--spv-arcade), 'Press Start 2P', monospace", display: "flex", flexDirection: "column", gap: "14px", alignSelf: "stretch"}}>
              <p style={{margin: "0", textAlign: "center", fontSize: "12px", color: "#ffe23b"}}>HIGH SCORES</p>
              <p style={{margin: "0", textAlign: "center", fontSize: "10px", color: "#3bd9ff"}}>TOP PETS</p>
              <div style={{display: "grid", gridTemplateColumns: "3.6em 1fr 4em", gap: "0 10px", fontSize: "9px", color: "rgba(255, 255, 255, 0.5)"}}><span>RANK</span><span>NAME</span><span style={{textAlign: "right"}}>{v.playUnit}</span></div>
              {v.playRows.map((r: any, i: number) => (<React.Fragment key={i}>
                <div style={{display: "grid", gridTemplateColumns: "3.6em 1fr 4em", gap: "0 10px", fontSize: "11px", color: r.color}}><span>{r.rank}</span><span style={{overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap"}}>{r.pet}</span><span style={{textAlign: "right"}}>{r.score}</span></div>
              </React.Fragment>))}
              {v.playEmpty && (<>
                <p style={{margin: "0", padding: "26px 0", textAlign: "center", fontSize: "10px", lineHeight: "2.2", color: "rgba(255, 255, 255, 0.7)"}}>NO SCORES YET<br /><span style={{color: "#ffe23b"}}>BE THE FIRST!</span></p>
              </>)}
            </div>
          </div>
        </div>
      </>)}
      </div>    </div>
  )
}
