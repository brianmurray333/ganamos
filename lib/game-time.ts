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

/**
 * The family limit (minutes) that applies to a pet's owner, or null.
 *
 * Only a kid is limited: a non-admin member of a family who is a child
 * account of one of its members. A parent's own pet never is. A kid in more
 * than one family (a co-parent's kids also join the household the co-parent
 * joined) gets the household: like ganamos_ensure_family(), a family their
 * parent joined wins over one their parent created alone; ties go to the
 * oldest membership.
 */
export async function familyGameLimitFor(admin: any, userId: string): Promise<{ familyId: string; minutes: number | null } | null> {
  const { data } = await admin
    .from("group_members")
    .select("group_id, role, created_at, groups:group_id(kind, game_minutes_per_day, created_by)")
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
    if ((parentHere || []).length > 0) return { familyId: f.group_id, minutes: f.groups.game_minutes_per_day ?? null }
  }
  return null
}

/** The kid's saved total and bonus for a day */
export async function gameDayFor(admin: any, userId: string, day: string): Promise<{ seconds: number; bonusMinutes: number }> {
  const { data } = await admin.from("game_time_daily").select("seconds, bonus_minutes").eq("user_id", userId).eq("day", day).maybeSingle()
  return { seconds: data?.seconds ?? 0, bonusMinutes: data?.bonus_minutes ?? 0 }
}
