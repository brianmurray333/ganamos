import { GAME_TYPES, type GameType } from "@/lib/game-types"

/**
 * "Bolt beat your score! You're #4": when another pet's new best pushes this
 * pet down a game's leaderboard (counted one entry per pet, like `bests`),
 * the pet is told at its next check-in. Server-only; see
 * supabase/migrations/20261226020000_game_rank_drops.sql for how drops are
 * recorded (pets ranked 10 or better, merged while unseen, at most one new
 * notice per pet and game a day).
 *
 * Device contract (GET /api/device/config, firmware is built to this):
 *
 *   rankDrop: { game: "flappy",          the game whose board it was
 *               name: "Bolt",            the latest pet to pass this one (as the board shows it;
 *                                        not truncated: the firmware fits it)
 *               score: 27,               that pet's new best
 *               rank: 4,                 this pet's rank after it (1 + pets with a higher best)
 *               n: 1,                    how many times this pet was passed since the notice began
 *               at: "2026-12-26T19:16:44.966Z" }  the latest drop; echo it to ack
 *
 * Sent only while unseen and from the last 3 days: the single most recent
 * one across games. Once the pet has shown it, it sends
 * X-RankDrop-Seen: <at>; that notice and any older one (any game) are then
 * marked seen, already in that reply.
 */
export interface RankDropNotice {
  game: GameType
  name: string
  score: number
  rank: number
  n: number
  at: string
}

/** How long an unseen notice keeps being sent (the migration merges for as long) */
export const RANK_DROP_NOTICE_DAYS = 3

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/

/** X-RankDrop-Seen: the `at` of the notice the pet showed, as an ISO instant, or null */
export function parseRankDropSeen(header: string | null | undefined): string | null {
  if (typeof header !== "string") return null
  const v = header.trim()
  if (v.length > 40 || !ISO_INSTANT.test(v)) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

type Row = {
  game: string
  rival_name: string | null
  rival_score: number | null
  new_rank: number | null
  passed_count: number | null
  updated_at: string
}

const int = (v: unknown): number | null => {
  const n = Number(v)
  return v !== null && v !== undefined && Number.isFinite(n) ? Math.trunc(n) : null
}

/** A stored row as the firmware's notice, or null if it isn't one we can send */
export function toRankDropNotice(row: Row | null | undefined): RankDropNotice | null {
  if (!row || !(GAME_TYPES as readonly string[]).includes(row.game)) return null
  const score = int(row.rival_score)
  const rank = int(row.new_rank)
  const at = new Date(row.updated_at)
  if (score === null || rank === null || Number.isNaN(at.getTime())) return null
  return {
    game: row.game as GameType,
    name: String(row.rival_name ?? ""),
    score,
    rank,
    n: Math.max(1, int(row.passed_count) ?? 1),
    at: at.toISOString(),
  }
}

type Client = { from: (table: string) => any }

/**
 * The device config's `rankDrop`, for this pet only. `seenAt`
 * (X-RankDrop-Seen) first marks this pet's unseen notices up to that time
 * seen, so an acked notice isn't sent in the same reply.
 */
export async function rankDropForDevice(
  supabase: Client,
  deviceId: string,
  seenAt: string | null,
  now: Date = new Date(),
): Promise<RankDropNotice | null> {
  if (seenAt) {
    const { error } = await supabase
      .from("game_rank_drops")
      .update({ seen_at: now.toISOString() })
      .eq("pet_key", deviceId)
      .is("seen_at", null)
      .lte("updated_at", seenAt)
    if (error) console.warn("[rank-drop] Could not mark the notice seen:", error.message)
  }
  const since = new Date(now.getTime() - RANK_DROP_NOTICE_DAYS * 86400_000).toISOString()
  const { data, error } = await supabase
    .from("game_rank_drops")
    .select("game, rival_name, rival_score, new_rank, passed_count, updated_at")
    .eq("pet_key", deviceId)
    .is("seen_at", null)
    .gte("updated_at", since)
    .order("updated_at", { ascending: false })
    .limit(1)
  if (error) throw new Error(`rank drops: ${error.message}`)
  return toRankDropNotice((data as Row[] | null)?.[0])
}
