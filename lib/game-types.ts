// Each Satoshi Pet game has its own leaderboard (flappy_bird_game.game).
// Requests without a game are Flappy scores: firmware before game types
// existed only played Flappy.
export const GAME_TYPES = ["flappy", "pickleball", "satcatcher", "pong", "satfighter"] as const
export type GameType = (typeof GAME_TYPES)[number]

/** The games pets shipped with: always released, everywhere */
export const ORIGINAL_GAMES = ["flappy", "pickleball", "satcatcher"] as const satisfies readonly GameType[]
type NewGame = Exclude<GameType, (typeof ORIGINAL_GAMES)[number]>

/**
 * The release switch for new games. A game set to false still has a
 * leaderboard (pets on new firmware can already post scores, and
 * /api/leaderboard answers for it), but the website doesn't show it anywhere,
 * and /api/device/config leaves it out of releasedGames, so pets keep it off
 * their game menu.
 *
 * To release a game, set it to true here (a one-line PR).
 */
export const GAME_RELEASED: Record<NewGame, boolean> = {
  pong: false,
  satfighter: false,
}

/** Whether the game is shown on the website and offered by the pets */
export function isGameReleased(game: GameType): boolean {
  return (ORIGINAL_GAMES as readonly GameType[]).includes(game) || GAME_RELEASED[game as NewGame] === true
}

/**
 * releasedGames in GET /api/device/config: the new games (not the original
 * three, which every pet always offers) that are released.
 */
export function releasedNewGames(): NewGame[] {
  return (Object.keys(GAME_RELEASED) as NewGame[]).filter((g) => GAME_RELEASED[g] === true)
}

/** The game named by a request value, "flappy" when absent, or null when unknown. */
export function parseGameType(value: unknown): GameType | null {
  if (value === undefined || value === null || value === "") return "flappy"
  return typeof value === "string" && (GAME_TYPES as readonly string[]).includes(value)
    ? (value as GameType)
    : null
}
