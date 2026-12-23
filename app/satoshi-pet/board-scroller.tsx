"use client"

/**
 * The homepage's high score boards when more than three games are released:
 * still one row of three, scrolled sideways. A native scroller (swipe on
 * touch, arrow keys once focused, scroll snap), with Prev / Next buttons on
 * its edges that hide when the row can't scroll further that way.
 */
import React, { useCallback, useEffect, useRef, useState } from "react"

/** Which arrows to show for a scroll position (1 px slack for rounding) */
export function scrollArrows({ scrollLeft, scrollWidth, clientWidth }: { scrollLeft: number; scrollWidth: number; clientWidth: number }) {
  return {
    prev: scrollLeft > 1,
    next: scrollLeft + clientWidth < scrollWidth - 1,
  }
}

const ARROW: React.CSSProperties = {
  position: "absolute",
  top: "50%",
  zIndex: 1,
  width: "44px",
  height: "44px",
  display: "grid",
  placeItems: "center",
  border: "3px solid #f7931a",
  borderRadius: "50%",
  background: "#1F1A3D",
  color: "#fff",
  cursor: "pointer",
  boxShadow: "0 4px 14px rgba(0, 0, 0, 0.45)",
  padding: 0,
}

export function BoardScroller({ label, children }: { label: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [arrows, setArrows] = useState({ prev: false, next: false })

  const update = useCallback(() => {
    const el = ref.current
    if (el) setArrows(scrollArrows(el))
  }, [])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    update()
    el.addEventListener("scroll", update, { passive: true })
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null
    ro?.observe(el)
    window.addEventListener("resize", update)
    return () => {
      el.removeEventListener("scroll", update)
      ro?.disconnect()
      window.removeEventListener("resize", update)
    }
  }, [update])

  // One screenful at a time (the snap points line the boards up)
  const go = (dir: -1 | 1) => {
    const el = ref.current
    if (!el) return
    const smooth = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    el.scrollBy({ left: dir * el.clientWidth, behavior: smooth ? "smooth" : "auto" })
  }

  return (
    <div style={{ position: "relative" }}>
      <div
        ref={ref}
        className="spv-board-row"
        role="region"
        aria-label={label}
        tabIndex={0}
        style={{
          display: "flex",
          gap: "20px",
          overflowX: "auto",
          scrollSnapType: "x mandatory",
          overscrollBehaviorX: "contain",
          scrollbarWidth: "none",
        }}
      >
        {children}
      </div>
      <button
        type="button"
        aria-label="Previous games"
        hidden={!arrows.prev}
        onClick={() => go(-1)}
        data-arrow="prev"
        style={{ ...ARROW, left: 0, transform: "translate(-50%, -50%)", display: arrows.prev ? "grid" : "none" }}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
      </button>
      <button
        type="button"
        aria-label="More games"
        hidden={!arrows.next}
        onClick={() => go(1)}
        data-arrow="next"
        style={{ ...ARROW, right: 0, transform: "translate(50%, -50%)", display: arrows.next ? "grid" : "none" }}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg>
      </button>
    </div>
  )
}
