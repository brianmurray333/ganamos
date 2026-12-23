"use client"

/**
 * "<Kid> wants more jobs" toasts for parents, when a kid taps "Ask for more
 * jobs" on their Satoshi Pet (the parent also gets an email).
 *
 * Checks /api/job-asks when the app opens, when it comes back to the
 * foreground, and every 45 s while visible (job_asks is server-only, so no
 * realtime). Each ask is shown once: it's marked seen on the server as soon
 * as its toast appears, so it doesn't come back here or on another device.
 * Asks older than 24 h are never shown. Several asks from one kid make one
 * toast. Nothing shows while a parent is viewing as a kid; those asks wait
 * until they switch back.
 */

import { useCallback, useEffect, useRef } from "react"
import { useRouter } from "next/navigation"
import { useAuth } from "@/components/auth-provider"
import { toast } from "@/components/ui/toast"

export const JOB_ASK_POLL_MS = 45_000

export type JobAsk = { id: string; childId: string; childName: string; createdAt: string }

export function jobAskTitle(childName: string) {
  const first = (childName || "").trim().split(/\s+/)[0]
  return `${first || "Your kid"} wants more jobs`
}

export function JobAskNotices() {
  const { user, isConnectedAccount, accountResolved } = useAuth()
  const router = useRouter()
  const userId = user?.id ?? null
  // Only once a saved "viewing as" account has been restored (or not): until
  // then the parent can look like themselves while really viewing as a kid
  const active = !!userId && accountResolved && !isConnectedAccount
  const shown = useRef<Set<string>>(new Set())
  const busy = useRef(false)
  // Bumped whenever who's signed in or viewing changes: a check that was
  // already under way then shows nothing and marks nothing
  const generation = useRef(0)

  // A different account signing in starts from scratch
  useEffect(() => {
    shown.current = new Set()
  }, [userId])
  useEffect(() => {
    generation.current++
    busy.current = false
  }, [userId, active])

  const check = useCallback(async () => {
    if (!active || busy.current) return
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return
    const gen = generation.current
    busy.current = true
    try {
      const res = await fetch("/api/job-asks", { cache: "no-store", credentials: "same-origin" })
      if (!res.ok || gen !== generation.current) return
      const data = (await res.json()) as { asks?: JobAsk[] }
      if (gen !== generation.current) return
      const fresh = (Array.isArray(data.asks) ? data.asks : []).filter((a) => a?.id && !shown.current.has(a.id))
      if (!fresh.length) return
      fresh.forEach((a) => shown.current.add(a.id))

      // One toast per kid (newest first from the server)
      const byKid = new Map<string, JobAsk>()
      for (const a of fresh) if (!byKid.has(a.childId)) byKid.set(a.childId, a)
      for (const a of byKid.values()) {
        toast(jobAskTitle(a.childName), {
          id: `job-ask-${a.childId}`,
          duration: 10_000,
          action: {
            label: "Post a job",
            onClick: () => router.push(`/post/new?for=${encodeURIComponent(a.childId)}`),
          },
        })
      }

      // Mark every one of them seen, 20 at a time (the route's limit)
      const ids = fresh.map((a) => a.id)
      for (let i = 0; i < ids.length; i += 20) {
        await fetch("/api/job-asks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ askIds: ids.slice(i, i + 20) }),
        }).catch(() => {})
      }
    } catch {
      // Try again on the next check
    } finally {
      if (gen === generation.current) busy.current = false
    }
  }, [active, router])

  useEffect(() => {
    if (!active) return
    check()
    const timer = setInterval(check, JOB_ASK_POLL_MS)
    const onVisible = () => {
      if (document.visibilityState === "visible") check()
    }
    window.addEventListener("focus", check)
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      clearInterval(timer)
      window.removeEventListener("focus", check)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [active, check])

  return null
}
