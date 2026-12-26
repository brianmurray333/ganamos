/**
 * The games the Satoshi Pet site shows (homepage high scores and
 * /satoshi-pet/leaderboard), in order. A game appears only once it is released
 * (the switch in lib/game-types.ts).
 */
import { isGameReleased, type GameType } from "@/lib/game-types"

export type SiteGame = {
  id: GameType
  name: string
  /** The score column's heading on its board */
  unit: string
  /** Whether the site has a browser version (pet-screen.tsx); if not, its board says "Play it on your pet" */
  playable: boolean
}

export const SITE_GAMES: readonly SiteGame[] = [
  { id: "flappy", name: "Flappy Pet", unit: "WALLS", playable: true },
  { id: "satcatcher", name: "Sat Catcher", unit: "SATS", playable: true },
  { id: "pickleball", name: "Pickleball", unit: "RALLY", playable: true },
  // Units to be matched to the firmware's scoring: Pong counts returns
  // (paddle hits), Sat Fighter rounds won.
  { id: "pong", name: "Pong", unit: "HITS", playable: false },
  { id: "satfighter", name: "Sat Fighter", unit: "WINS", playable: false },
]

/** The released games, in site order */
export function shownGames(): SiteGame[] {
  return SITE_GAMES.filter((g) => isGameReleased(g.id))
}
