"use client"

/**
 * Links that open one of the profile's sheets (/profile?sheet=groups).
 *
 * The profile page reads ?sheet= once, when it mounts. A link to it from a
 * sheet that is already open over the profile (e.g. an Activity row) would
 * only change the URL, so on the profile those links open the sheet through
 * an event the page listens for instead.
 */

import { useEffect } from "react"

export const PROFILE_SHEETS = ["family", "settings", "groups", "activity"] as const
export type ProfileSheet = (typeof PROFILE_SHEETS)[number]

export const OPEN_PROFILE_SHEET_EVENT = "ganamos:open-profile-sheet"

/** The sheet a /profile?sheet=<name> link opens, if it's one */
export function profileSheetOf(href: string | undefined): ProfileSheet | null {
  if (!href) return null
  try {
    const url = new URL(href, "http://x")
    if (url.pathname !== "/profile") return null
    const sheet = url.searchParams.get("sheet")
    return sheet && (PROFILE_SHEETS as readonly string[]).includes(sheet) ? (sheet as ProfileSheet) : null
  } catch {
    return null
  }
}

/** Open a profile sheet on the profile page (no-op elsewhere) */
export function openProfileSheet(sheet: ProfileSheet) {
  window.dispatchEvent(new CustomEvent(OPEN_PROFILE_SHEET_EVENT, { detail: sheet }))
}

/** The profile page: open a sheet when asked */
export function useProfileSheetRequests(open: (sheet: ProfileSheet) => void) {
  useEffect(() => {
    const onOpen = (e: Event) => {
      const sheet = (e as CustomEvent).detail
      if ((PROFILE_SHEETS as readonly string[]).includes(sheet)) open(sheet as ProfileSheet)
    }
    window.addEventListener(OPEN_PROFILE_SHEET_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_PROFILE_SHEET_EVENT, onOpen)
  }, [open])
}
