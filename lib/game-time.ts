/**
 * Game time: a family-wide daily limit on the kids' pet games.
 * See supabase/migrations/20261211020000_game_time.sql.
 */

/** Minutes a parent can pick; null is "no limit" */
export const GAME_LIMIT_CHOICES = [15, 30, 45, 60, 90] as const
export const GAME_BONUS_MINUTES = 15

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

/** The limit (minutes) of the family a kid belongs to, or null for none */
export async function familyGameLimitFor(admin: any, userId: string): Promise<{ familyId: string; minutes: number | null } | null> {
  const { data } = await admin
    .from("group_members")
    .select("group_id, groups:group_id(kind, game_minutes_per_day)")
    .eq("user_id", userId)
    .eq("status", "approved")
  const family = (data || []).find((m: any) => m.groups?.kind === "family")
  if (!family) return null
  return { familyId: family.group_id, minutes: family.groups.game_minutes_per_day ?? null }
}

/** The kid's saved total and bonus for a day */
export async function gameDayFor(admin: any, userId: string, day: string): Promise<{ seconds: number; bonusMinutes: number }> {
  const { data } = await admin.from("game_time_daily").select("seconds, bonus_minutes").eq("user_id", userId).eq("day", day).maybeSingle()
  return { seconds: data?.seconds ?? 0, bonusMinutes: data?.bonus_minutes ?? 0 }
}
