/**
 * While pet setup is open for a pet's code, tell the server so the pet shows
 * its "Hatching! Finish on the phone" egg; when setup closes (or the phone
 * leaves the page), tell it to stop, so the pet goes back to its QR code
 * within one check-in. The mark lapses on its own after
 * PAIRING_SCAN_WINDOW_SECONDS (lib/pet-sightings.ts) if the clear is lost.
 */
import { useEffect } from "react"

/** How often an open setup refreshes its mark (the server keeps it 45 s). */
export const PAIRING_SCAN_HEARTBEAT_SECONDS = 15

const URL_ = "/api/device/scanned"

function send(code: string, open: boolean) {
  const body = JSON.stringify({ code, open })
  // Leaving the page: a beacon still goes out as the page unloads
  if (!open && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
    try {
      if (navigator.sendBeacon(URL_, new Blob([body], { type: "application/json" }))) return
    } catch {
      // fall through to fetch
    }
  }
  try {
    void fetch(URL_, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {})
  } catch {
    // offline: the mark lapses by itself
  }
}

/** Keep `code` marked as being set up while `active`; clear it after. */
export function usePetScanHeartbeat(code: string | null | undefined, active: boolean) {
  const live = active && !!code && /^[A-Z0-9]{6}$/.test(code)
  useEffect(() => {
    if (!live || !code) return
    let timer: ReturnType<typeof setInterval> | null = null
    let marked = false
    const start = () => {
      if (marked) return
      marked = true
      send(code, true)
      timer = setInterval(() => send(code, true), PAIRING_SCAN_HEARTBEAT_SECONDS * 1000)
    }
    const stop = () => {
      if (timer) clearInterval(timer)
      timer = null
      if (!marked) return
      marked = false
      send(code, false)
    }
    // Switching apps or locking the phone counts as leaving; coming back marks again
    const onVisibility = () => (document.visibilityState === "hidden" ? stop() : start())
    if (document.visibilityState !== "hidden") start()
    document.addEventListener("visibilitychange", onVisibility)
    window.addEventListener("pagehide", stop)
    return () => {
      document.removeEventListener("visibilitychange", onVisibility)
      window.removeEventListener("pagehide", stop)
      stop()
    }
  }, [live, code])
}
