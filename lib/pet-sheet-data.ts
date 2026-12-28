/**
 * What the pet sheet's screen shows that the app doesn't already have
 * (GET /api/device/sheet): the pet drawn with its hat, its best scores, the
 * kid's latest job, and whether a firmware update is waiting.
 *
 * Read-only, with the service role, after the route has checked the caller
 * may see this pet. Each part fails on its own: a part that can't be read is
 * left empty (or null), never guessed.
 */
import type { SupabaseClient } from "@supabase/supabase-js"
import { petHomeSprite, type HomeSprite } from "@/lib/pet-shop/pet-art"
import { getShopItem } from "@/lib/pet-shop/catalog"
import { getWornItem } from "@/lib/pet-shop/device"
import { gameBestsForDevice } from "@/lib/game-bests"
import { isGameReleased, type GameType } from "@/lib/game-types"
import { SITE_GAMES } from "@/app/satoshi-pet/games"
import { approvedGroupIds, listOpenJobPosts, petJobText } from "@/lib/device-jobs"
import { bestFirmwareOffer, firmwareVersionCode, type FirmwareRelease } from "@/lib/firmware"

export type PetScore = { game: GameType; name: string; score: number; rank: number | null }
export type PetJob = { id: string; title: string; reward: number; done: boolean }

export type PetSheetData = {
  sprite: HomeSprite
  /** Up to 3, best rank first */
  scores: PetScore[]
  /** The newest open job the kid can do, else their latest finished one */
  job: PetJob | null
  /** null when the pet's version (or the releases) can't be read */
  updateWaiting: boolean | null
}

/** The pet's latest check-in, read fresh each time the sheet opens */
export type PetTelemetry = {
  last_seen_at: string | null
  battery_pct: number | null
  battery_charging: boolean | null
  firmware_version: string | null
  coins: number | null
  pet_name: string | null
  pet_type: string | null
}

/** GET /api/device/sheet: the extras, tagged with the pet they're for */
export type PetSheetResponse = PetSheetData & { deviceId: string; telemetry: PetTelemetry }

export const SHEET_DEVICE_COLUMNS =
  "id, user_id, pet_type, pet_name, firmware_version, last_seen_at, battery_pct, battery_charging, coins"

export function telemetryOf(d: Partial<PetTelemetry>): PetTelemetry {
  return {
    last_seen_at: d.last_seen_at ?? null,
    battery_pct: d.battery_pct ?? null,
    battery_charging: d.battery_charging ?? null,
    firmware_version: d.firmware_version ?? null,
    coins: d.coins ?? null,
    pet_name: d.pet_name ?? null,
    pet_type: d.pet_type ?? null,
  }
}

export type SheetDevice = {
  id: string
  user_id: string
  pet_type?: string | null
  firmware_version?: string | null
}

/** A worn item the screen draws: a hat (see petHomeSprite) */
function hatFor(itemId: string | null): string | null {
  return itemId && getShopItem(itemId)?.kind === "hat" ? itemId : null
}

export function topScores(bests: Awaited<ReturnType<typeof gameBestsForDevice>>): PetScore[] {
  const rows: PetScore[] = []
  for (const g of SITE_GAMES) {
    const b = bests[g.id]
    if (!isGameReleased(g.id) || !b || b.pb === null || b.pb <= 0) continue
    rows.push({ game: g.id, name: g.name, score: b.pb, rank: b.rank })
  }
  // Best places first; games without a rank after, in site order (stable sort)
  rows.sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity))
  return rows.slice(0, 3)
}

async function latestJob(db: SupabaseClient, userId: string): Promise<PetJob | null> {
  const groups = (await approvedGroupIds(db, userId)) ?? []
  const open = await listOpenJobPosts(db, userId, groups)
  const pick = (p: any, done: boolean): PetJob => ({
    id: String(p.id),
    title: petJobText(p, 60),
    reward: Math.max(0, Number(p.reward) || 0),
    done,
  })
  if (open.length > 0) return pick(open[0], false)
  const { data, error } = await db
    .from("posts")
    .select("id, title, description, reward")
    .eq("fixed_by", userId)
    .eq("fixed", true)
    .is("deleted_at", null)
    .order("fixed_at", { ascending: false })
    .limit(1)
  if (error || !data?.length) return null
  return pick(data[0], true)
}

async function updateWaiting(db: SupabaseClient, device: SheetDevice): Promise<boolean | null> {
  const code = firmwareVersionCode(device.firmware_version || "")
  if (code === null) return null
  const { data, error } = await db
    .from("firmware_releases")
    .select("version, version_code, size, sha256, signature, rollout_percent")
    .gt("version_code", code)
    .order("version_code", { ascending: false })
    .limit(20)
  if (error || !data) return null
  // What the pet itself would be offered: the newest release above its
  // version whose staged rollout includes it
  return bestFirmwareOffer(data as FirmwareRelease[], device.id, code) !== null
}

const settle = async <T,>(p: Promise<T>, fallback: T, what: string): Promise<T> => {
  try {
    return await p
  } catch (error) {
    console.warn(`[pet sheet] ${what}:`, error)
    return fallback
  }
}

export async function loadPetSheetData(db: SupabaseClient, device: SheetDevice): Promise<PetSheetData> {
  const [worn, bests, job, update] = await Promise.all([
    settle(getWornItem(db, device.user_id), null, "worn item"),
    settle(gameBestsForDevice(db, device.id), {}, "best scores"),
    settle(latestJob(db, device.user_id), null, "latest job"),
    settle(updateWaiting(db, device), null, "firmware"),
  ])
  return {
    sprite: petHomeSprite(device.pet_type, hatFor(worn)),
    scores: topScores(bests),
    job,
    updateWaiting: update,
  }
}
