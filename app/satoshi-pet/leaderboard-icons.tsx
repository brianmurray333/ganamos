/**
 * Small pictures for the high-score boards (landing page and /satoshi-pet/leaderboard):
 *
 * - GameIcon: the picture each game has on the pet's own game menu, pixel for
 *   pixel. The firmware draws them on its 128 x 64 OLED in a 28 x 28 box
 *   (drawMenuIcon in satoshi_pet_heltec/menu_icons.cpp); these are one frame of
 *   each, rasterised with the display library's line and circle routines:
 *   Flappy Pet = FLAPPY_ICON frame 0 (wing up, flappy_icon.h), Pickleball =
 *   MICON_PICKLEBALL with the ball on its way up, Sat Catcher = MICON_CATCHER
 *   with the coin above the basket.
 *   Pong = PONG_ICON frame 0 and Sat Fighter = SATFIGHTER_ICON (the dog in a
 *   headband), both from the firmware's game_icons.h (0.1.24+), in
 *   GAME_ICON_PIXELS below.
 * - PetAvatar: the pet's kind (cat, dog, owl...), the same icons as the app's
 *   pet settings, or a paw when the kind isn't known.
 *
 * Both are decorative: the game and pet names stay as text next to them.
 */
import type { CSSProperties } from "react"
import { PawPrint } from "lucide-react"
import { PetIcon } from "@/components/icons/pet-icon"
import { isPetType } from "@/lib/pet-types"
import type { GameType } from "@/lib/game-types"

export type LeaderboardGame = GameType

/**
 * Placeholder 28 x 28 icons, one string per row ("#" lit, "." dark): Pong is
 * two paddles, the ball and the net; Sat Fighter two fighters with a coin
 * between them. PLACEHOLDERS: replace each with the firmware's menu icon
 * (same 28 x 28 box) once it exists; nothing else needs to change.
 */
export const GAME_ICON_PIXELS = {
  pong: [
    "............................",
    "............................",
    "............................",
    ".##########################.",
    "............................",
    "............................",
    ".............##.............",
    ".............##.........##..",
    "........................##..",
    "..##....................##..",
    "..##.........##.........##..",
    "..##.........##.........##..",
    "..##.###................##..",
    "..##.###................##..",
    "..##.###.....##.........##..",
    "..##.........##.............",
    "..##........................",
    "............................",
    ".............##.............",
    ".............##.............",
    "............................",
    "............................",
    ".............##.............",
    ".............##.............",
    ".##########################.",
    "............................",
    "............................",
    "............................",
  ],
  satfighter: [
    "............................",
    "............................",
    "............................",
    "............................",
    "............................",
    "....####..........####....#.",
    "...#....#..####..#....#..#..",
    "..#......##....##......##...",
    ".#..##################..#.##",
    ".#..##.###.####.###.##..#...",
    "#...##################...#..",
    "#..#..................#...#.",
    "#..#..##..........##..#...#.",
    "#..#....##......##....#...#.",
    "#..#..................#...#.",
    ".#.#....##......##....#..#..",
    "..##....##......##....##....",
    "...#..................#.....",
    "...#.......####.......#.....",
    "....#.......##.......#......",
    "....#.......##.......#......",
    "....#....#..##..#....#......",
    ".....#....######....#.......",
    "......#............#........",
    ".......##........##.........",
    ".........########...........",
    "............................",
    "............................",
  ],
}

/** A pixel picture as one path subpath per horizontal run of lit pixels */
export function pixelsToPath(rows: readonly string[]): string {
  let d = ""
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; ) {
      if (row[x] !== "#") { x++; continue }
      const start = x
      while (row[x] === "#") x++
      d += `M${start} ${y}h${x - start}v1h-${x - start}z`
    }
  })
  return d
}

/** Lit pixels of each 28 x 28 menu icon, one subpath per horizontal run */
export const GAME_ICON_PATHS: Record<LeaderboardGame, string> = {
  flappy: "M7 6h1v1h-1zM6 7h4v1h-4zM6 8h1v1h-1zM9 8h7v1h-7zM5 9h2v1h-2zM10 9h2v1h-2zM15 9h3v1h-3zM2 10h1v1h-1zM6 10h1v1h-1zM11 10h2v1h-2zM14 10h2v1h-2zM17 10h2v1h-2zM3 11h1v1h-1zM6 11h1v1h-1zM12 11h1v1h-1zM14 11h6v1h-6zM4 12h1v1h-1zM6 12h2v1h-2zM12 12h9v1h-9zM1 13h2v1h-2zM5 13h4v1h-4zM13 13h1v1h-1zM15 13h3v1h-3zM20 13h2v1h-2zM3 14h3v1h-3zM8 14h1v1h-1zM13 14h1v1h-1zM20 14h4v1h-4zM5 15h1v1h-1zM8 15h2v1h-2zM13 15h1v1h-1zM20 15h1v1h-1zM23 15h4v1h-4zM5 16h1v1h-1zM9 16h2v1h-2zM12 16h2v1h-2zM20 16h4v1h-4zM5 17h1v1h-1zM10 17h3v1h-3zM20 17h2v1h-2zM5 18h2v1h-2zM20 18h2v1h-2zM6 19h2v1h-2zM19 19h2v1h-2zM7 20h2v1h-2zM18 20h2v1h-2zM8 21h2v1h-2zM17 21h2v1h-2zM9 22h3v1h-3zM15 22h3v1h-3zM11 23h5v1h-5zM10 24h1v1h-1zM16 24h1v1h-1zM10 25h1v1h-1zM16 25h1v1h-1z",
  satcatcher: "M13 3h3v1h-3zM11 4h2v1h-2zM16 4h2v1h-2zM11 5h1v1h-1zM14 5h1v1h-1zM17 5h1v1h-1zM10 6h1v1h-1zM14 6h1v1h-1zM18 6h1v1h-1zM10 7h1v1h-1zM14 7h1v1h-1zM18 7h1v1h-1zM10 8h1v1h-1zM14 8h1v1h-1zM18 8h1v1h-1zM11 9h1v1h-1zM14 9h1v1h-1zM17 9h1v1h-1zM11 10h2v1h-2zM16 10h2v1h-2zM13 11h3v1h-3zM4 18h21v1h-21zM4 19h1v1h-1zM10 19h1v1h-1zM18 19h1v1h-1zM24 19h1v1h-1zM5 20h1v1h-1zM10 20h1v1h-1zM18 20h1v1h-1zM23 20h1v1h-1zM5 21h1v1h-1zM11 21h1v1h-1zM17 21h1v1h-1zM23 21h1v1h-1zM6 22h1v1h-1zM11 22h1v1h-1zM17 22h1v1h-1zM22 22h1v1h-1zM6 23h1v1h-1zM11 23h1v1h-1zM17 23h1v1h-1zM22 23h1v1h-1zM7 24h1v1h-1zM11 24h1v1h-1zM17 24h1v1h-1zM21 24h1v1h-1zM7 25h1v1h-1zM12 25h1v1h-1zM16 25h1v1h-1zM21 25h1v1h-1zM8 26h1v1h-1zM12 26h1v1h-1zM16 26h1v1h-1zM20 26h1v1h-1zM8 27h13v1h-13z",
  pickleball: "M22 2h2v1h-2zM21 3h4v1h-4zM21 4h4v1h-4zM21 5h4v1h-4zM22 6h2v1h-2zM9 7h4v1h-4zM7 8h8v1h-8zM6 9h10v1h-10zM5 10h4v1h-4zM14 10h3v1h-3zM4 11h4v1h-4zM15 11h3v1h-3zM4 12h3v1h-3zM16 12h2v1h-2zM3 13h3v1h-3zM17 13h2v1h-2zM3 14h3v1h-3zM17 14h2v1h-2zM3 15h3v1h-3zM17 15h2v1h-2zM3 16h3v1h-3zM17 16h2v1h-2zM3 17h3v1h-3zM17 17h2v1h-2zM4 18h3v1h-3zM16 18h2v1h-2zM4 19h4v1h-4zM15 19h3v1h-3zM5 20h4v1h-4zM14 20h3v1h-3zM6 21h10v1h-10zM17 21h3v1h-3zM7 22h8v1h-8zM18 22h3v1h-3zM9 23h4v1h-4zM19 23h3v1h-3zM20 24h3v1h-3zM21 25h3v1h-3zM22 26h3v1h-3zM23 27h3v1h-3z",
  pong: pixelsToPath(GAME_ICON_PIXELS.pong),
  satfighter: pixelsToPath(GAME_ICON_PIXELS.satfighter),
}

/** A game's menu icon from the pet, crisp pixels, in `color` (decorative) */
export function GameIcon({
  game,
  size = 28,
  color = "currentColor",
  className,
  style,
}: {
  game: LeaderboardGame
  size?: number
  color?: string
  className?: string
  style?: CSSProperties
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 28 28"
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
      className={className}
      style={{ flex: "none", ...style }}
      data-game-icon={game}
    >
      <path d={GAME_ICON_PATHS[game]} fill={color} />
    </svg>
  )
}

/** A pet's kind as a small icon, or a paw when it isn't known (decorative) */
export function PetAvatar({
  petType,
  wearing,
  size = 16,
  className,
  style,
}: {
  petType: string | null | undefined
  /** The shop item the pet wears (kept on the element for styling; the icon itself is the kind only) */
  wearing?: string | null
  size?: number
  className?: string
  style?: CSSProperties
}) {
  const known = isPetType(petType)
  return (
    <span
      aria-hidden="true"
      className={className}
      data-pet-avatar={known ? petType : "unknown"}
      data-wearing={wearing ?? undefined}
      style={{ display: "inline-flex", flex: "none", width: size, height: size, ...style }}
    >
      {known ? (
        <PetIcon type={petType} size={size} color="currentColor" strokeWidth={2} />
      ) : (
        <PawPrint size={size} color="currentColor" strokeWidth={2} aria-hidden="true" />
      )}
    </span>
  )
}
