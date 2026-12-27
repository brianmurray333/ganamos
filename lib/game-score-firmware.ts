import { firmwareVersionCode } from "@/lib/firmware"
import type { GameType } from "@/lib/game-types"

/**
 * Sat Fighter scores points from firmware 0.1.30 on; older firmware sent its
 * win streak, which isn't comparable, so those are turned away.
 */
export const SATFIGHTER_POINTS_MIN_FIRMWARE = 130

/** Whether a pet on this firmware may post a score for this game */
export function acceptsScoreFrom(game: GameType, firmwareVersion: string | null): boolean {
  if (game !== "satfighter") return true
  const code = firmwareVersionCode(firmwareVersion ?? "")
  return code !== null && code >= SATFIGHTER_POINTS_MIN_FIRMWARE
}
