import { GAME_TYPES, type GameType } from "@/lib/game-types"

/**
 * How a pet stands on each game's leaderboard, for "close to your best" cues
 * during play (sparkle near the best, crown after a new one, "1 more = new
 * best!", "2 more to pass Luna"). Sent to the pet as `bests` in
 * GET /api/device/config (every game with a leaderboard) and in the
 * POST /api/device/game-score response (the game just played).
 *
 * Shape (firmware contract; integers, short keys, the device has little RAM):
 *
 *   bests: {
 *     flappy: { pb: 12,     // this pet's best (null: no score above 0 yet)
 *               rank: 4,    // its place among pets (null without a best)
 *               ladder: [ { score: 15, name: "Bolt" },   // next pets above, closest first,
 *                         { score: 18, name: "Luna" },   // one per distinct score, up to 3,
 *                         { score: 24, name: "Satoshi" } ] }, // + the 5th place score if below it
 *     pong:   { pb: null, rank: null, ladder: [] }
 *   }
 *
 * Counted one entry per pet (its best score), like the website's
 * leaderboard; rank can therefore differ from the legacy per-score
 * `yourRank` / `leaderboard` in the game-score response. With no best yet,
 * the ladder is the lowest (up to 3) of the top 5. Other pets appear only by
 * the name and score the public leaderboard shows. Game-agnostic: it reads
 * whatever number a game posts as its score (Sat Fighter's win streak today,
 * or an arcade-style score later).
 *
 * One query (the device_game_bests database function) for all games.
 */
export interface GameBest {
  pb: number | null
  rank: number | null
  ladder: { score: number; name: string }[]
}

export type GameBests = Partial<Record<GameType, GameBest>>

/** Most ladder entries: 3 steps plus the top-5 cutoff */
const MAX_LADDER = 4

type RpcClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>
}

const int = (v: unknown): number | null => {
  const n = Number(v)
  return v !== null && v !== undefined && Number.isFinite(n) ? Math.trunc(n) : null
}

/** The database answer, kept to the known games and the shape above */
export function toGameBests(raw: unknown): GameBests {
  const out: GameBests = {}
  if (!raw || typeof raw !== "object") return out
  for (const game of GAME_TYPES) {
    const entry = (raw as Record<string, any>)[game]
    if (!entry || typeof entry !== "object") continue
    const ladder = Array.isArray(entry.ladder) ? entry.ladder : []
    out[game] = {
      pb: int(entry.pb),
      rank: int(entry.rank),
      ladder: ladder
        .map((s: any) => ({ score: int(s?.score), name: String(s?.name ?? "") }))
        .filter((s: { score: number | null }) => s.score !== null)
        .slice(0, MAX_LADDER) as GameBest["ladder"],
    }
  }
  return out
}

/** The pet's standing on every game's leaderboard, or on one game */
export async function gameBestsForDevice(
  supabase: RpcClient,
  deviceId: string,
  game?: GameType,
): Promise<GameBests> {
  const { data, error } = await supabase.rpc("device_game_bests", {
    p_device: deviceId,
    p_game: game ?? null,
  })
  if (error) throw new Error(`game bests: ${error.message}`)
  return toGameBests(data)
}
