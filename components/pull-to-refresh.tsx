"use client"

/**
 * Pull to refresh for pages that scroll the window (the home feed on phones).
 *
 * Pull down from the top: the page follows your finger with some resistance,
 * a bitcoin coin rolls in and fills a ring as you pull, and the hint grows
 * from "Pull to refresh" to "Release to refresh" at the threshold (with a
 * tap of haptics where the phone supports it). Let go past it: the coin spins
 * while `onRefresh` runs, then says how it went.
 */

import { useCallback, useEffect, useRef, useState } from "react"

const THRESHOLD = 72 // px of (dampened) pull that triggers a refresh
const MAX_PULL = 130
const HOLD = 64 // where the page rests while refreshing
const MIN_SPIN_MS = 700

type Phase = "idle" | "pulling" | "ready" | "refreshing" | "done"

/** Rubber band: easy at first, stiffer the further you pull */
function damp(dy: number) {
  return MAX_PULL * (1 - Math.exp(-dy / (MAX_PULL * 1.4)))
}

export function PullToRefresh({
  onRefresh,
  children,
  disabled = false,
}: {
  /** Resolves when the refresh is done; may return a short message ("2 new jobs") */
  onRefresh: () => Promise<string | void>
  children: React.ReactNode
  disabled?: boolean
}) {
  const [pull, setPull] = useState(0)
  const [phase, setPhase] = useState<Phase>("idle")
  const [message, setMessage] = useState<string | null>(null)
  const startY = useRef<number | null>(null)
  const pullRef = useRef(0)
  const phaseRef = useRef<Phase>("idle")
  const onRefreshRef = useRef(onRefresh)
  onRefreshRef.current = onRefresh

  const setBoth = (p: Phase) => {
    phaseRef.current = p
    setPhase(p)
  }

  const finish = useCallback(async () => {
    setBoth("refreshing")
    setPull(HOLD)
    const started = Date.now()
    let msg: string | void = undefined
    try {
      msg = await onRefreshRef.current()
    } catch {
      msg = "Couldn't refresh"
    }
    const wait = MIN_SPIN_MS - (Date.now() - started)
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    setMessage(msg || "You're all caught up")
    setBoth("done")
    await new Promise((r) => setTimeout(r, 900))
    setPull(0)
    pullRef.current = 0
    setTimeout(() => {
      setBoth("idle")
      setMessage(null)
    }, 300)
  }, [])

  useEffect(() => {
    if (disabled) return
    const onStart = (e: TouchEvent) => {
      if (phaseRef.current === "refreshing" || phaseRef.current === "done") return
      if (e.touches.length !== 1 || window.scrollY > 0) return
      startY.current = e.touches[0].clientY
    }
    const onMove = (e: TouchEvent) => {
      if (startY.current == null) return
      const dy = e.touches[0].clientY - startY.current
      if (dy <= 0 || window.scrollY > 0) {
        if (pullRef.current !== 0) {
          pullRef.current = 0
          setPull(0)
          setBoth("idle")
        }
        if (window.scrollY > 0) startY.current = null
        return
      }
      // We own this gesture: no page scroll or iOS bounce underneath
      if (e.cancelable) e.preventDefault()
      const d = damp(dy)
      const wasReady = phaseRef.current === "ready"
      const ready = d >= THRESHOLD
      if (ready && !wasReady) {
        try {
          navigator.vibrate?.(10)
        } catch {}
      }
      pullRef.current = d
      setPull(d)
      setBoth(ready ? "ready" : "pulling")
    }
    const onEnd = () => {
      if (startY.current == null) return
      startY.current = null
      if (phaseRef.current === "ready") {
        void finish()
      } else if (pullRef.current > 0) {
        pullRef.current = 0
        setPull(0)
        setBoth("idle")
      }
    }
    window.addEventListener("touchstart", onStart, { passive: true })
    window.addEventListener("touchmove", onMove, { passive: false })
    window.addEventListener("touchend", onEnd)
    window.addEventListener("touchcancel", onEnd)
    return () => {
      window.removeEventListener("touchstart", onStart)
      window.removeEventListener("touchmove", onMove)
      window.removeEventListener("touchend", onEnd)
      window.removeEventListener("touchcancel", onEnd)
    }
  }, [disabled, finish])

  const progress = Math.min(1, pull / THRESHOLD)
  const dragging = phase === "pulling" || phase === "ready"
  const label =
    phase === "refreshing" ? "Refreshing…" : phase === "done" ? message : phase === "ready" ? "Release to refresh" : "Pull to refresh"
  const R = 20
  const C = 2 * Math.PI * R
  const visible = pull > 2 || phase === "refreshing" || phase === "done"

  return (
    <div className="relative">
      {/* The indicator sits in the space the page leaves as it's pulled down */}
      <div
        aria-hidden={!visible}
        className="pointer-events-none absolute inset-x-0 top-0 z-20 flex flex-col items-center justify-end overflow-hidden"
        style={{
          height: pull,
          transition: dragging ? "none" : "height 0.3s cubic-bezier(.2,.8,.2,1)",
        }}
      >
        <div
          className="flex flex-col items-center pb-2"
          style={{ opacity: visible ? Math.max(0.25, progress) : 0, transition: "opacity 0.15s" }}
        >
          <div
            className={phase === "refreshing" ? "ptr-spin" : phase === "done" ? "ptr-pop" : ""}
            style={{
              transform: dragging ? `rotate(${progress * 270}deg) scale(${0.6 + 0.4 * progress})` : undefined,
            }}
          >
            <svg width="44" height="44" viewBox="0 0 48 48" aria-hidden="true">
              <circle cx="24" cy="24" r={R} fill="none" stroke="currentColor" strokeOpacity="0.15" strokeWidth="3" className="text-foreground" />
              <circle
                cx="24"
                cy="24"
                r={R}
                fill="none"
                stroke={phase === "done" ? "#16a34a" : "#f7931a"}
                strokeWidth="3"
                strokeLinecap="round"
                strokeDasharray={C}
                strokeDashoffset={phase === "refreshing" || phase === "done" ? 0 : C * (1 - progress)}
                transform="rotate(-90 24 24)"
              />
              {phase === "done" ? (
                <path d="M16 24.5l5.5 5.5L32 19" fill="none" stroke="#16a34a" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
              ) : (
                <>
                  <circle cx="24" cy="24" r="14" fill="#f7931a" />
                  <text x="24" y="30" textAnchor="middle" fontSize="17" fontWeight="800" fill="#ffffff" fontFamily="system-ui, sans-serif">
                    ₿
                  </text>
                </>
              )}
            </svg>
          </div>
          <span
            className="mt-1 whitespace-nowrap text-xs font-semibold text-muted-foreground"
            style={{
              transform: `scale(${phase === "ready" ? 1.12 : 0.9 + 0.1 * progress})`,
              transition: "transform 0.15s",
              color: phase === "ready" ? "#f7931a" : undefined,
            }}
          >
            {label}
          </span>
        </div>
      </div>
      <div role="status" className="sr-only">
        {phase === "refreshing" ? "Refreshing" : phase === "done" && message ? message : ""}
      </div>

      <div
        style={{
          transform: pull ? `translate3d(0, ${pull}px, 0)` : undefined,
          transition: dragging ? "none" : "transform 0.3s cubic-bezier(.2,.8,.2,1)",
        }}
      >
        {children}
      </div>

      <style jsx>{`
        @keyframes ptr-spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        @keyframes ptr-pop {
          0% { transform: scale(0.7); }
          60% { transform: scale(1.15); }
          100% { transform: scale(1); }
        }
        .ptr-spin { animation: ptr-spin 0.8s linear infinite; }
        .ptr-pop { animation: ptr-pop 0.35s cubic-bezier(.2,.9,.3,1.3) both; }
        @media (prefers-reduced-motion: reduce) {
          .ptr-spin, .ptr-pop { animation: none; }
        }
      `}</style>
    </div>
  )
}
