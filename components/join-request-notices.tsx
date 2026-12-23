"use client"

/**
 * "<Name> wants to join <group>" toasts for a group's admins, with Review,
 * which opens the group's sheet on Members (or the Family sheet).
 *
 * Checks /api/group-join-requests when the app opens, when it comes back to
 * the foreground, and every 45 s while visible. Each request is shown once:
 * it's marked seen on the server as soon as its toast appears, so it doesn't
 * come back here or on another device. Requests older than 24 h are never
 * shown. Several requests for one group make one toast. Nothing shows while
 * a parent is viewing as a kid; those wait until they switch back.
 */

import { useCallback, useEffect, useRef } from "react"
import { useRouter } from "next/navigation"
import { useAuth } from "@/components/auth-provider"
import { toast } from "@/components/ui/toast"
import { openJoinRequests } from "@/lib/join-request-link"

export const JOIN_REQUEST_POLL_MS = 45_000

export type JoinRequestNotice = {
  id: string
  groupId: string
  groupName: string
  family: boolean
  requesterName: string
  createdAt: string
}

const first = (name: string) => (name || "").trim().split(/\s+/)[0]

export function joinRequestTitle(requesterName: string, groupName: string, others = 0) {
  const who = first(requesterName) || "Someone"
  const group = (groupName || "").trim() || "your group"
  if (others > 0) return `${who} and ${others} more want to join ${group}`
  return `${who} wants to join ${group}`
}

export function JoinRequestNotices() {
  const { user, isConnectedAccount, accountResolved } = useAuth()
  const router = useRouter()
  const userId = user?.id ?? null
  // Only once a saved "viewing as" account has been restored (or not)
  const active = !!userId && accountResolved && !isConnectedAccount
  const shown = useRef<Set<string>>(new Set())
  const busy = useRef(false)
  // Bumped whenever who's signed in or viewing changes: a check that was
  // already under way then shows nothing and marks nothing
  const generation = useRef(0)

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
      const res = await fetch("/api/group-join-requests", { cache: "no-store", credentials: "same-origin" })
      if (!res.ok || gen !== generation.current) return
      const data = (await res.json()) as { requests?: JoinRequestNotice[] }
      if (gen !== generation.current) return
      const fresh = (Array.isArray(data.requests) ? data.requests : []).filter((r) => r?.id && !shown.current.has(r.id))
      if (!fresh.length) return
      fresh.forEach((r) => shown.current.add(r.id))

      // One toast per group (newest first from the server)
      const byGroup = new Map<string, JoinRequestNotice[]>()
      for (const r of fresh) byGroup.set(r.groupId, [...(byGroup.get(r.groupId) || []), r])
      for (const [groupId, list] of byGroup) {
        const r = list[0]
        toast(joinRequestTitle(r.requesterName, r.groupName, list.length - 1), {
          id: `join-request-${groupId}`,
          duration: 10_000,
          action: {
            label: "Review",
            onClick: () => openJoinRequests({ groupId, family: !!r.family }, router.push),
          },
        })
      }

      const ids = fresh.map((r) => r.id)
      for (let i = 0; i < ids.length; i += 20) {
        await fetch("/api/group-join-requests", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ ids: ids.slice(i, i + 20) }),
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
    const timer = setInterval(check, JOIN_REQUEST_POLL_MS)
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
