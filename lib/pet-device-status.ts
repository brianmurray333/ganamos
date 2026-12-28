/**
 * The one-line status under the pet sheet's screen: online or when it was
 * last seen, its battery, and whether a firmware update is waiting.
 *
 * Online: the pet checked in (GET /api/device/config, which stamps
 * devices.last_seen_at) within ONLINE_WINDOW_MS. A connected pet checks in
 * every 30 s while awake and at least every few minutes with its screen off.
 */

export const ONLINE_WINDOW_MS = 5 * 60 * 1000
/** At or under this, the battery shows in red while the pet is offline */
export const LOW_BATTERY_PCT = 20

export type PetStatusInput = {
  last_seen_at?: string | null
  battery_pct?: number | null
  battery_charging?: boolean | null
}

export type PetStatus = {
  online: boolean
  /** "Online", "Last seen 3 h ago" or "Offline" (never seen) */
  label: string
  /** 0-100, or null when unknown (then it's hidden) */
  battery: number | null
  charging: boolean
  /** Offline and at or under LOW_BATTERY_PCT */
  batteryLow: boolean
  /** null when the pet's version or the latest release isn't known */
  update: "up_to_date" | "waiting" | null
}

/** "just now", "12 min ago", "3 h ago", "2 days ago" */
export function seenAgo(lastSeenAt: string, now: Date = new Date()): string | null {
  const t = new Date(lastSeenAt).getTime()
  if (Number.isNaN(t)) return null
  const mins = Math.max(0, Math.floor((now.getTime() - t) / 60000))
  if (mins < 2) return "just now"
  if (mins < 60) return `${mins} min ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.floor(hours / 24)
  return `${days} day${days === 1 ? "" : "s"} ago`
}

export function isPetOnline(lastSeenAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!lastSeenAt) return false
  const t = new Date(lastSeenAt).getTime()
  return !Number.isNaN(t) && now.getTime() - t <= ONLINE_WINDOW_MS
}

export function petStatus(
  device: PetStatusInput,
  updateWaiting: boolean | null | undefined,
  now: Date = new Date(),
): PetStatus {
  const online = isPetOnline(device.last_seen_at, now)
  const ago = device.last_seen_at ? seenAgo(device.last_seen_at, now) : null
  const pct = typeof device.battery_pct === "number" && Number.isFinite(device.battery_pct)
    ? Math.max(0, Math.min(100, Math.round(device.battery_pct)))
    : null
  return {
    online,
    label: online ? "Online" : ago ? `Last seen ${ago}` : "Offline",
    battery: pct,
    charging: online && device.battery_charging === true,
    batteryLow: !online && pct !== null && pct <= LOW_BATTERY_PCT,
    update: updateWaiting === true ? "waiting" : updateWaiting === false ? "up_to_date" : null,
  }
}
