/**
 * Quiet hours: the hours a family's pets make no sounds (each pet's local
 * time). See supabase/migrations/20261214000000_quiet_hours.sql.
 */
import { familyGameLimitFor } from "@/lib/game-time"

export const QUIET_DEFAULT = { startHour: 20, endHour: 8 } as const
export type QuietHours = { startHour: number; endHour: number }

const isHour = (h: unknown): h is number => Number.isInteger(h) && (h as number) >= 0 && (h as number) <= 23

/** A family row's quiet hours (the default when unset); start = end is "off" */
export function quietHoursFromRow(row: any): QuietHours {
  const s = row?.quiet_start_hour
  const e = row?.quiet_end_hour
  return isHour(s) && isHour(e) ? { startHour: s, endHour: e } : { ...QUIET_DEFAULT }
}

export function isValidQuietHours(startHour: unknown, endHour: unknown): boolean {
  return isHour(startHour) && isHour(endHour)
}

/**
 * The quiet hours for a pet's owner: a kid gets their household's (the same
 * family that sets their game time); anyone else, the oldest family they're
 * an approved member of. The default (8pm-8am) when there's no family, the
 * family hasn't set them, or the columns don't exist yet.
 */
export async function quietHoursFor(
  admin: any,
  userId: string,
  /** The kid's household, when the caller already looked it up (familyGameLimitFor) */
  known?: { familyId: string } | null,
): Promise<QuietHours> {
  try {
    const kidFamily = known !== undefined ? known : await familyGameLimitFor(admin, userId)
    let familyId = kidFamily?.familyId ?? null
    if (!familyId) {
      const { data } = await admin
        .from("group_members")
        .select("group_id, created_at, groups:group_id(kind)")
        .eq("user_id", userId)
        .eq("status", "approved")
        .order("created_at", { ascending: true })
      familyId = (data || []).find((m: any) => m.groups?.kind === "family")?.group_id ?? null
    }
    if (!familyId) return { ...QUIET_DEFAULT }
    const { data: row, error } = await admin.from("groups").select("quiet_start_hour, quiet_end_hour").eq("id", familyId).maybeSingle()
    if (error) return { ...QUIET_DEFAULT }
    return quietHoursFromRow(row)
  } catch {
    return { ...QUIET_DEFAULT }
  }
}

/** "8 PM" style label for an hour */
export function hourLabel(h: number): string {
  const ampm = h < 12 ? "AM" : "PM"
  const hr = h % 12 === 0 ? 12 : h % 12
  return `${hr} ${ampm}`
}
