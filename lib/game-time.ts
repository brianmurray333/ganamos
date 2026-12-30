/**
 * Games per day: a family-wide daily limit on how many games the kids' pets
 * start. See supabase/migrations/20261230020000_games_per_day.sql.
 *
 * Every round started counts as one game ("Play again" included; a
 * multiplayer match once per kid; demos and practice never). The pet checks
 * the limit when a game starts, and a game in progress always finishes.
 */

/** Games a day a parent can pick; null is "no limit" */
export const GAME_LIMIT_CHOICES = [3, 5, 10, 20] as const
/** A parent's "+3 today" */
export const GAME_BONUS_GAMES = 3
/** The most games a pet can report for a day */
export const GAMES_PER_DAY_MAX = 200

export function isGameLimitChoice(n: unknown): n is (typeof GAME_LIMIT_CHOICES)[number] {
  return (GAME_LIMIT_CHOICES as readonly unknown[]).includes(n)
}

/**
 * A day as the pet or the parent's phone names it (YYYY-MM-DD, local time).
 * Only today, give or take a day for time zones, can be written: nobody can
 * pre-load or rewrite other days.
 */
export function isUsableGameDay(day: unknown, now: Date = new Date()): day is string {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
  const t = Date.parse(`${day}T12:00:00Z`)
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== day) return false
  return Math.abs(t - now.getTime()) <= 36 * 3600 * 1000
}

/**
 * The family's games-per-day limit that applies to a pet's owner, or null.
 *
 * Only a kid is limited: a non-admin member of a family who is a child
 * account of one of its members. A parent's own pet never is. A kid in more
 * than one family (a co-parent's kids also join the household the co-parent
 * joined) gets the household: like ganamos_ensure_family(), a family their
 * parent joined wins over one their parent created alone; ties go to the
 * oldest membership.
 */
export async function familyGameLimitFor(admin: any, userId: string): Promise<{ familyId: string; games: number | null } | null> {
  const { data } = await admin
    .from("group_members")
    .select("group_id, role, created_at, groups:group_id(kind, created_by)")
    .eq("user_id", userId)
    .eq("status", "approved")
    .order("created_at", { ascending: true })
  const families = (data || []).filter((m: any) => m.groups?.kind === "family" && m.role !== "admin")
  if (families.length === 0) return null

  // Their parents: who in these families holds them as a child account
  const { data: links } = await admin.from("connected_accounts").select("primary_user_id").eq("connected_user_id", userId)
  const parentIds = (links || []).map((l: any) => l.primary_user_id as string)
  if (parentIds.length === 0) return null

  // A family a parent joined (made by someone else) before one they made
  const ordered = [
    ...families.filter((f: any) => !parentIds.includes(f.groups.created_by)),
    ...families.filter((f: any) => parentIds.includes(f.groups.created_by)),
  ]
  for (const f of ordered) {
    const { data: parentHere } = await admin
      .from("group_members")
      .select("user_id")
      .eq("group_id", f.group_id)
      .eq("status", "approved")
      .in("user_id", parentIds)
      .limit(1)
    if ((parentHere || []).length > 0) return { familyId: f.group_id, games: await gamesPerDayOf(admin, f.group_id) }
  }
  return null
}

/**
 * A family's games per day, or null. Read on its own (not in the household
 * lookup above) so quiet hours, which share that lookup, keep working if the
 * column is missing; an unreadable or unexpected value is "no limit".
 */
async function gamesPerDayOf(admin: any, familyId: string): Promise<number | null> {
  const { data, error } = await admin.from("groups").select("games_per_day").eq("id", familyId).maybeSingle()
  if (error) return null
  const n = data?.games_per_day
  return isGameLimitChoice(n) ? n : null
}

/** The kid's count of games started and the parent's bonus for a day */
export async function gameDayFor(admin: any, userId: string, day: string): Promise<{ gamesPlayed: number; bonusGames: number }> {
  const { data } = await admin.from("game_time_daily").select("games_played, bonus_games").eq("user_id", userId).eq("day", day).maybeSingle()
  return { gamesPlayed: data?.games_played ?? 0, bonusGames: data?.bonus_games ?? 0 }
}

/**
 * Save a pet's running count of games started for its local day. The
 * database keeps the highest count it has seen, so a retry or a pet that
 * lost its count never lowers it. Returns the saved count.
 */
export async function recordGamesStarted(admin: any, userId: string, day: string, count: number): Promise<{ gamesToday: number } | { error: unknown }> {
  const capped = Math.min(Math.max(0, Math.floor(count)), GAMES_PER_DAY_MAX)
  const { data, error } = await admin.rpc("ganamos_record_game_started", { p_user_id: userId, p_day: day, p_count: capped })
  if (error) return { error }
  return { gamesToday: typeof data === "number" ? data : capped }
}
