import { GAME_TYPES, isGameReleased, type GameType } from "@/lib/game-types"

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
 *               top: { score: 33, name: "Satoshi" } },  // the overall #1 (null: nobody has a score)
 *     pong:   { pb: null, rank: null, ladder: [] }
 *   }
 *
 * `top` is the game's #1 on the best-per-pet leaderboard (same order and
 * pet name as the website: highest score, earliest first), so the pet can
 * show "Beat Satoshi: 33" before a game. Sent with or without a best of this
 * pet's own (it may be this pet itself). Only for released games, and only
 * from the device routes (withTop); left out (not null) when it couldn't be
 * looked up, so a pet keeps the one it had. Older firmware ignores the key.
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
  /** The game's #1 pet (see above); absent when not looked up */
  top?: { score: number; name: string } | null
}

export type GameBests = Partial<Record<GameType, GameBest>>

/** Most ladder entries: 3 steps plus the top-5 cutoff */
const MAX_LADDER = 4

type RpcClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>
}

type DbResult = PromiseLike<{ data: any[] | null; error: { message: string } | null }>

/** What the top-score lookup uses of a Supabase client (service role) */
export type TopClient = RpcClient & {
  from: (table: string) => any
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

/**
 * Each game's #1 on the best-per-pet leaderboard, as device_game_bests ranks
 * it (score, then earliest, then pet key; scores of 0 don't count) with the
 * leaderboard's name (the pet's current name, else the name saved with the
 * score). null for a game nobody has scored in. One indexed row per game
 * (game_pet_bests_board_idx) plus one name lookup. Throws on a database error.
 */
export async function topScoresByGame(
  supabase: TopClient,
  games: GameType[],
): Promise<Partial<Record<GameType, { score: number; name: string } | null>>> {
  const rows = await Promise.all(
    games.map(async (game) => {
      const { data, error } = (await (supabase
        .from("game_pet_bests")
        .select("pet_key, score, pet_name")
        .eq("game", game)
        .gt("score", 0)
        .order("score", { ascending: false })
        .order("achieved_at", { ascending: true })
        .order("pet_key", { ascending: true })
        .limit(1) as DbResult))
      if (error) throw new Error(`top score: ${error.message}`)
      return { game, row: data?.[0] ?? null }
    }),
  )
  const keys = [...new Set(rows.flatMap((r) => (r.row ? [String(r.row.pet_key)] : [])))]
  const names = new Map<string, string>()
  if (keys.length > 0) {
    const { data, error } = (await (supabase.from("devices").select("id, pet_name").in("id", keys) as DbResult))
    if (error) throw new Error(`top score names: ${error.message}`)
    for (const d of data ?? []) if (d?.pet_name) names.set(String(d.id), String(d.pet_name))
  }
  const out: Partial<Record<GameType, { score: number; name: string } | null>> = {}
  for (const { game, row } of rows) {
    const score = row ? int(row.score) : null
    out[game] =
      row && score !== null && score > 0
        ? { score, name: names.get(String(row.pet_key)) || row.pet_name || "Anonymous Pet" }
        : null
  }
  return out
}

/**
 * The pet's standing on every game's leaderboard, or on one game. withTop
 * adds each released game's `top` (the device routes; the pet sheet doesn't
 * need it). A failed top lookup leaves `top` out rather than failing bests.
 */
export async function gameBestsForDevice(
  supabase: RpcClient | TopClient,
  deviceId: string,
  game?: GameType,
  opts: { withTop?: boolean } = {},
): Promise<GameBests> {
  const { data, error } = await supabase.rpc("device_game_bests", {
    p_device: deviceId,
    p_game: game ?? null,
  })
  if (error) throw new Error(`game bests: ${error.message}`)
  const bests = toGameBests(data)
  if (!opts.withTop || !("from" in supabase)) return bests
  const games = (Object.keys(bests) as GameType[]).filter(isGameReleased)
  if (games.length === 0) return bests
  try {
    const tops = await topScoresByGame(supabase, games)
    for (const g of games) {
      const entry = bests[g]
      if (entry && g in tops) entry.top = tops[g] ?? null
    }
  } catch (err) {
    console.warn("[game bests] Could not load top scores:", err)
  }
  return bests
}
