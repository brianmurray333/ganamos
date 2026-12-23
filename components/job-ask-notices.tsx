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
  const { user, isConnectedAccount } = useAuth()
  const router = useRouter()
  const userId = user?.id ?? null
  const shown = useRef<Set<string>>(new Set())
  const busy = useRef(false)

  // A different account signing in starts from scratch
  useEffect(() => {
    shown.current = new Set()
  }, [userId])

  const check = useCallback(async () => {
    if (!userId || isConnectedAccount || busy.current) return
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return
    busy.current = true
    try {
      const res = await fetch("/api/job-asks", { cache: "no-store", credentials: "same-origin" })
      if (!res.ok) return
      const data = (await res.json()) as { asks?: JobAsk[] }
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

      await fetch("/api/job-asks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ askIds: fresh.map((a) => a.id).slice(0, 20) }),
      }).catch(() => {})
    } catch {
      // Try again on the next check
    } finally {
      busy.current = false
    }
  }, [userId, isConnectedAccount, router])

  useEffect(() => {
    if (!userId || isConnectedAccount) return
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
  }, [userId, isConnectedAccount, check])

  return null
}
