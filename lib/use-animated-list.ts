"use client"

import { useEffect, useRef, useState } from "react"

export type ListItemState = "enter" | "idle" | "leave"

/**
 * Keeps a removed item on screen for `ms` so it can fade out (state
 * "leave"), and marks an item that wasn't there before as "enter" for one
 * frame so it can fade in. The first time the list fills (from empty) nothing
 * animates. Items are matched by key; each render gets the latest copy of an
 * item, and a leaving item keeps the copy it last had.
 */
export function useAnimatedList<T>(items: T[], getKey: (item: T) => string, ms = 300) {
  const sig = items.map(getKey).join("\u0000")
  const latest = useRef(new Map<string, T>())
  for (const item of items) latest.current.set(getKey(item), item)

  const [entries, setEntries] = useState<{ key: string; state: ListItemState }[]>(() =>
    items.map((item) => ({ key: getKey(item), state: "idle" as const })),
  )

  useEffect(() => {
    const keys = sig ? sig.split("\u0000") : []
    setEntries((prev) => {
      const live = new Set(prev.filter((e) => e.state !== "leave").map((e) => e.key))
      const firstFill = live.size === 0
      const next: { key: string; state: ListItemState }[] = keys.map((key) => ({
        key,
        state: firstFill || live.has(key) ? "idle" : "enter",
      }))
      // Anything that went away stays where it was, fading out
      prev.forEach((e, i) => {
        if (!keys.includes(e.key)) next.splice(Math.min(i, next.length), 0, { key: e.key, state: "leave" })
      })
      return next
    })
  }, [sig])

  useEffect(() => {
    if (!entries.some((e) => e.state !== "idle")) return
    // Two frames: the "enter" look is painted once before it changes, so it animates
    let raf2 = 0
    const raf = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() =>
        setEntries((es) => (es.some((e) => e.state === "enter") ? es.map((e) => (e.state === "enter" ? { ...e, state: "idle" } : e)) : es)),
      )
    })
    const timer = setTimeout(() => {
      setEntries((es) => {
        const kept = es.filter((e) => e.state !== "leave")
        for (const e of es) if (e.state === "leave") latest.current.delete(e.key)
        return kept
      })
    }, ms)
    return () => {
      cancelAnimationFrame(raf)
      cancelAnimationFrame(raf2)
      clearTimeout(timer)
    }
  }, [entries, ms])

  return entries
    .map((e) => ({ key: e.key, item: latest.current.get(e.key) as T, state: e.state }))
    .filter((e) => e.item !== undefined)
}
