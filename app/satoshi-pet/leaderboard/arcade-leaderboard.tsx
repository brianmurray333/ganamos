"use client"

/**
 * The leaderboard page: one section per game, each with an arcade-style high
 * score table (top 10 pets, each pet's best score, from the same leaderboards
 * the pets show) and, under it, the game playable on the pet's screen (or
 * "Coming soon" for a game without a browser version yet). On wide screens
 * the games sit three to a row. Only released games are shown (games.ts).
 * Under them, the ambassadors: the pets whose kids' referral links sold the
 * most Satoshi Pets (/api/referrals/leaderboard).
 */
import { useEffect, useState } from "react"
import Link from "next/link"
import { ArrowLeft } from "lucide-react"
import { PetScreen, type PetScreenMode } from "../pet-screen"
import { GameIcon, PetAvatar } from "../leaderboard-icons"
import { shownGames, type SiteGame } from "../games"
import type { GameType } from "@/lib/game-types"

type Game = GameType
type Entry = { rank: number; petName: string; petType?: string | null; wearing?: string | null; score: number }
type Board = { entries: Entry[]; plays: number } | "error"

// How to play each game (and its game screen's label); a game without a
// browser version yet only says what it is
const HOW: Record<Game, { how: string; label?: string }> = {
  flappy: { how: "Tap to flap through the gaps.", label: "Play Flappy Pet: tap to flap" },
  satcatcher: { how: "Tap to turn around. Catch sats, dodge skulls.", label: "Play Sat Catcher: tap to turn around" },
  pickleball: {
    how: "Tap once for the top zone, twice for the bottom.",
    label: "Play Pickleball: tap once for the top zone, twice for the bottom",
  },
  pong: { how: "Keep the ball in play. On your pet now." },
  satfighter: { how: "Fight for the sat. On your pet now." },
}

type ArcadeGame = SiteGame & { how: string; label?: string }

// Classic cabinet rows: every rank its own color
const ROW_COLORS = ["#ff3b3b", "#ff9f1a", "#ffe23b", "#3bff74", "#3bd9ff", "#5b8cff", "#c06bff", "#ff6bcb", "#f4f4f4", "#a5abb8"]
const ORDINAL = ["1ST", "2ND", "3RD", "4TH", "5TH", "6TH", "7TH", "8TH", "9TH", "10TH"]

function useBoard(game: Game): Board | undefined {
  const [board, setBoard] = useState<Board>()
  useEffect(() => {
    let cancelled = false
    fetch(`/api/leaderboard?game=${game}&best=1`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d) => {
        if (!cancelled) setBoard({ entries: (d.leaderboard as Entry[]) ?? [], plays: d.totalEntries ?? 0 })
      })
      .catch(() => {
        if (!cancelled) setBoard("error")
      })
    return () => {
      cancelled = true
    }
  }, [game])
  return board
}

function useReferralBoard(): Board | undefined {
  const [board, setBoard] = useState<Board>()
  useEffect(() => {
    let cancelled = false
    fetch("/api/referrals/leaderboard")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d) => {
        const entries = ((d.leaderboard ?? []) as Array<{ rank: number; petName: string; petType: string | null; wearing: string | null; referrals: number }>)
          .map((e) => ({ rank: e.rank, petName: e.petName, petType: e.petType, wearing: e.wearing, score: e.referrals }))
        if (!cancelled) setBoard({ entries, plays: entries.reduce((s, e) => s + e.score, 0) })
      })
      .catch(() => {
        if (!cancelled) setBoard("error")
      })
    return () => {
      cancelled = true
    }
  }, [])
  return board
}

function HighScores({
  board,
  unit,
  emptyText = "NO SCORES YET",
  footer = (n) => `${n.toLocaleString()} ${n === 1 ? "GAME" : "GAMES"} PLAYED`,
}: {
  board: Board | undefined
  unit: string
  emptyText?: string
  footer?: (n: number) => string
}) {
  return (
    <div className="arcade-panel relative mx-auto w-full max-w-md rounded-sm border-4 border-double border-[#F7931A]/70 bg-black px-4 py-5 sm:px-6">
      <p className="text-center text-[11px] text-[#3bd9ff] sm:text-xs">TOP 10 PETS</p>
      <div className="mt-4 grid grid-cols-[3.8em_1fr_4.6em] gap-x-3 text-[9px] text-white/50 sm:text-[10px]">
        <span>RANK</span>
        <span>NAME</span>
        <span className="text-right">{unit}</span>
      </div>
      {/* Always ten rows tall, whatever the number of scores, so the three
          boards (and the game screens under them) line up */}
      <div className="relative">
        <ol className="mt-2 space-y-2.5 text-[10px] sm:text-xs" aria-label={`Top ${unit.toLowerCase()} scores`}>
          {Array.from({ length: 10 }, (_, i) => {
            const e = board && board !== "error" ? board.entries[i] : undefined
            if (!e) {
              return (
                <li key={`empty-${i}`} aria-hidden="true" className="invisible grid grid-cols-[3.8em_1fr_4.6em] items-center gap-x-3">
                  <span>{ORDINAL[i]}</span>
                  <span className="flex min-w-0 items-center gap-2"><span className="inline-block h-4 w-4" />-</span>
                  <span className="text-right">00000</span>
                </li>
              )
            }
            return (
              <li
                key={e.rank}
                className="grid grid-cols-[3.8em_1fr_4.6em] items-center gap-x-3"
                style={{ color: ROW_COLORS[i] ?? "#f4f4f4", textShadow: `0 0 8px ${ROW_COLORS[i] ?? "#f4f4f4"}66` }}
              >
                <span>{ORDINAL[e.rank - 1] ?? e.rank}</span>
                <span className="flex min-w-0 items-center gap-2">
                  <PetAvatar petType={e.petType} wearing={e.wearing} size={16} />
                  <span className="truncate" title={e.petName}>
                    {e.petName.toUpperCase()}
                  </span>
                </span>
                <span className="text-right tabular-nums">{e.score}</span>
              </li>
            )
          })}
        </ol>
        {board === undefined ? (
          <p className="arcade-blink absolute inset-0 grid place-content-center text-center text-xs text-white/80" aria-busy="true">
            LOADING...
          </p>
        ) : board === "error" ? (
          <p className="absolute inset-0 grid place-content-center text-center text-[10px] leading-5 text-[#ff3b3b]">
            SIGNAL LOST
            <span className="text-white/60">TRY AGAIN SOON</span>
          </p>
        ) : board.entries.length === 0 ? (
          <p className="absolute inset-0 grid place-content-center text-center text-[10px] leading-6 text-white/70">
            {emptyText}
            <span className="arcade-blink text-[#ffe23b]">BE THE FIRST!</span>
          </p>
        ) : null}
      </div>
      <p className="mt-5 text-center text-[9px] text-white/40" aria-hidden={!(board && board !== "error" && board.plays > 0)}>
        {board && board !== "error" && board.plays > 0 ? footer(board.plays) : "\u00a0"}
      </p>
    </div>
  )
}

const ARCADE_CSS = `
        @keyframes arcade-blink { 0%, 49% { opacity: 1 } 50%, 100% { opacity: 0 } }
        .arcade-blink { animation: arcade-blink 1.1s steps(1) infinite; }
        .arcade-glow { text-shadow: 0 0 6px #F7931A, 0 0 22px rgba(247,147,26,.55), 3px 3px 0 #7a3b00; }
        .arcade-panel { box-shadow: 0 0 0 1px rgba(247,147,26,.15), 0 0 40px rgba(247,147,26,.12), inset 0 0 40px rgba(59,217,255,.05); }
        /* CRT scanlines over the whole page */
        .arcade-root::after {
          content: ""; position: fixed; inset: 0; pointer-events: none; z-index: 60;
          background: repeating-linear-gradient(to bottom, rgba(0,0,0,0) 0 2px, rgba(0,0,0,.22) 2px 3px);
        }
        @media (prefers-reduced-motion: reduce) { .arcade-blink { animation: none; } }
      `

/** One game: its high score table, then the playable screen with the score to beat */
function GameSection({ g, i, fontClass }: { g: ArcadeGame; i: number; fontClass: string }) {
  const board = useBoard(g.id)
  return (
    <section
      id={g.id}
      aria-labelledby={`${g.id}-title`}
      className={`min-w-0 scroll-mt-16 py-14 sm:py-20 lg:py-10 ${i > 0 ? "border-t border-dashed border-white/10 lg:border-t-0" : ""}`}
    >
      <div className="mx-auto max-w-3xl lg:max-w-none">
        <p className={`${fontClass} text-center text-[10px] text-white/40`}>GAME {i + 1}</p>
        <h2
          id={`${g.id}-title`}
          className={`${fontClass} mt-3 flex items-center justify-center gap-3 text-center text-xl text-[#3bd9ff] sm:text-2xl lg:text-xl`}
          style={{ textShadow: "0 0 14px rgba(59,217,255,.5)" }}
        >
          <GameIcon game={g.id} size={28} style={{ filter: "drop-shadow(0 0 6px rgba(59,217,255,.55))" }} />
          <span>{g.name.toUpperCase()}</span>
        </h2>
        {/* Same height in each column so the tables line up */}
        <p className="mt-4 text-center text-sm text-white/60 lg:min-h-[2.5rem]">{g.how}</p>
        <div className={`${fontClass} mt-6`}>
          <HighScores board={board} unit={g.unit} />
        </div>
        {g.playable ? (
          <PetScreen
            mode={g.id as PetScreenMode}
            label={g.label ?? `Play ${g.name}`}
            frame="bezel"
            className="mx-auto mt-8 w-full max-w-xl lg:max-w-[320px]"
            top={board && board !== "error" ? board.entries[0]?.score : undefined}
          />
        ) : (
          <p
            className={`${fontClass} mx-auto mt-8 w-full max-w-xl rounded-sm border border-dashed border-white/20 px-4 py-6 text-center text-[10px] leading-6 text-white/60 lg:max-w-[320px]`}
            data-coming-soon={g.id}
          >
            COMING SOON
            <br />
            <span className="text-white/40">TO YOUR BROWSER</span>
          </p>
        )}
      </div>
    </section>
  )
}

/** The referral leaderboard: pets whose kids brought the most friends */
function AmbassadorSection({ fontClass }: { fontClass: string }) {
  const board = useReferralBoard()
  return (
    <section
      data-referral-board=""
      aria-labelledby="ambassadors-title"
      className="mx-auto max-w-3xl scroll-mt-16 border-t border-dashed border-white/10 px-4 py-14 sm:py-20"
    >
      <p className={`${fontClass} text-center text-[10px] text-white/40`}>BONUS ROUND</p>
      <h2
        id="ambassadors-title"
        className={`${fontClass} mt-3 text-center text-xl text-[#3bd9ff] sm:text-2xl`}
        style={{ textShadow: "0 0 14px rgba(59,217,255,.5)" }}
      >
        AMBASSADORS
      </h2>
      <p className="mt-4 text-center text-sm text-white/60">
        Pets whose kids brought the most friends to Satoshi Pet. Share your link, earn sats and the ambassador rosette.
      </p>
      <div className={`${fontClass} mt-6`}>
        <HighScores
          board={board}
          unit="FRIENDS"
          emptyText="NO AMBASSADORS YET"
          footer={(n) => `${n.toLocaleString()} ${n === 1 ? "PET" : "PETS"} SHARED`}
        />
      </div>
    </section>
  )
}

export function ArcadeLeaderboard({ fontClass, homeHref }: { fontClass: string; homeHref: string }) {
  const home = homeHref
  const GAMES: ArcadeGame[] = shownGames().map((g) => ({ ...g, ...HOW[g.id] }))
  return (
    <div className="arcade-root relative min-h-screen overflow-x-clip bg-[#05060b] text-white">
      <style dangerouslySetInnerHTML={{ __html: ARCADE_CSS }} />

      <header className="sticky top-0 z-50 border-b border-white/10 bg-[#05060b]/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4">
          <Link href={home} className="flex items-center gap-2 text-sm text-white/70 hover:text-white">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <img src="/satoshi-pet-favicon.svg" alt="" width={28} height={28} className="h-7 w-7 drop-shadow-[0_0_10px_rgba(139,92,246,0.55)]" />
            <span className="font-bold tracking-tight">Satoshi Pet</span>
          </Link>
          <nav aria-label="Games" className={`${fontClass} hidden gap-4 text-[10px] ${GAMES.length > 3 ? "lg:flex" : "sm:flex"}`}>
            {GAMES.map((g) => (
              <a key={g.id} href={`#${g.id}`} className="text-white/60 hover:text-[#ffe23b]">
                {g.name.toUpperCase()}
              </a>
            ))}
          </nav>
        </div>
      </header>

      <main>
        <div className="px-4 pb-6 pt-12 text-center sm:pt-16">
          <h1 className={`${fontClass} arcade-glow text-3xl leading-tight text-[#F7931A] sm:text-5xl`}>HIGH SCORES</h1>
          <p className="mx-auto mt-5 max-w-md text-sm text-white/60 sm:text-base">
            The best pets in every game. Scores come straight from the pets. Warm up here, then beat them on yours.
          </p>
          <p className={`${fontClass} arcade-blink mt-6 text-[10px] text-[#ffe23b] sm:text-xs`}>INSERT COIN</p>
          <nav aria-label="Games" className={`${fontClass} mt-8 flex flex-wrap justify-center gap-2 ${GAMES.length > 3 ? "lg:hidden" : "sm:hidden"}`}>
            {GAMES.map((g) => (
              <a key={g.id} href={`#${g.id}`} className="rounded-sm border border-white/20 px-3 py-2 text-[9px] text-white/70">
                {g.name.toUpperCase()}
              </a>
            ))}
          </nav>
        </div>

        {/* Wide screens: three games to a row (a 4th and 5th wrap to a new row), scores first */}
        <div className="mx-auto max-w-6xl px-4 lg:grid lg:grid-cols-3 lg:gap-8 lg:pb-8">
          {GAMES.map((g, i) => <GameSection key={g.id} g={g} i={i} fontClass={fontClass} />)}
        </div>


        <AmbassadorSection fontClass={fontClass} />

        <footer className="border-t border-white/10 px-4 py-10 text-center text-sm text-white/50">
          <Link href={home} className="hover:text-white hover:underline">
            Get your own Satoshi Pet
          </Link>
        </footer>
      </main>
    </div>
  )
}
