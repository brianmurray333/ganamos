import { describe, expect, it } from "vitest"
import { isPetOnline, petStatus, seenAgo } from "@/lib/pet-device-status"

const now = new Date("2026-12-28T12:00:00Z")
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString()

describe("pet status line", () => {
  it("online within five minutes", () => {
    expect(isPetOnline(ago(4 * 60_000), now)).toBe(true)
    expect(isPetOnline(ago(6 * 60_000), now)).toBe(false)
    expect(isPetOnline(null, now)).toBe(false)
  })
  it("online, charging, up to date", () => {
    expect(petStatus({ last_seen_at: ago(30_000), battery_pct: 82, battery_charging: true }, false, now)).toEqual({
      online: true, label: "Online", battery: 82, charging: true, batteryLow: false, update: "up_to_date",
    })
  })
  it("offline: last seen, low battery, not charging", () => {
    const s = petStatus({ last_seen_at: ago(3 * 3600_000), battery_pct: 14, battery_charging: true }, true, now)
    expect(s).toMatchObject({ online: false, label: "Last seen 3 h ago", battery: 14, charging: false, batteryLow: true, update: "waiting" })
    expect(petStatus({ last_seen_at: ago(3 * 3600_000), battery_pct: 21 }, null, now).batteryLow).toBe(false)
  })
  it("never seen, nothing known", () => {
    expect(petStatus({}, null, now)).toMatchObject({ label: "Offline", battery: null, update: null })
  })
  it("seen ago reads naturally", () => {
    expect(seenAgo(ago(20 * 60_000), now)).toBe("20 min ago")
    expect(seenAgo(ago(26 * 3600_000), now)).toBe("1 day ago")
    expect(seenAgo("nope", now)).toBeNull()
  })
})
