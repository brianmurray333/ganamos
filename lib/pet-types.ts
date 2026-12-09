/** Pet types a Satoshi Pet can be (the devices.pet_type check allows these). */
export const PET_TYPES = ["cat", "dog", "rabbit", "squirrel", "turtle", "owl", "panda", "fox", "bear"] as const
export type PetType = (typeof PET_TYPES)[number]

export function isPetType(value: unknown): value is PetType {
  return typeof value === "string" && (PET_TYPES as readonly string[]).includes(value)
}

/**
 * When the pet last checked in, for the pet settings sheet. A connected pet
 * checks in at least every few minutes, even with its screen off.
 */
export function petLastConnectedLabel(lastSeenAt: string | null | undefined, now: Date = new Date()): string | null {
  if (!lastSeenAt) return null
  const seen = new Date(lastSeenAt)
  if (Number.isNaN(seen.getTime())) return null
  const mins = Math.max(0, Math.floor((now.getTime() - seen.getTime()) / 60000))
  if (mins < 2) return "Last connected just now"
  if (mins < 60) return `Last connected ${mins} min ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `Last connected ${hours} hr${hours === 1 ? "" : "s"} ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return `Last connected ${days} day${days === 1 ? "" : "s"} ago`
  return `Last connected ${seen.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`
}
