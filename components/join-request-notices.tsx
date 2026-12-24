"use client"

/**
 * "<Name> wants to join <group>" toasts for a group's admins, with Review,
 * which opens the group's sheet on Members (or the Family sheet). And
 * "<Name> joined <group>", with View, when another admin let someone in or
 * they accepted an invite.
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
import { GROUP_MEMBERS_CHANGED_EVENT, openJoinRequests } from "@/lib/join-request-link"

export const JOIN_REQUEST_POLL_MS = 45_000

export type JoinRequestNotice = {
  id: string
  groupId: string
  groupName: string
  family: boolean
  requesterName: string
  createdAt: string
}

export type GroupJoinedNotice = { id: string; groupId: string; groupName: string; family: boolean; memberName: string }

const first = (name: string) => (name || "").trim().split(/\s+/)[0]

export function joinRequestTitle(requesterName: string, groupName: string, others = 0) {
  const who = first(requesterName) || "Someone"
  const group = (groupName || "").trim() || "your group"
  if (others > 0) return `${who} and ${others} more want to join ${group}`
  return `${who} wants to join ${group}`
}

export function groupJoinedTitle(memberName: string, groupName: string, others = 0) {
  const who = first(memberName) || "Someone"
  const group = (groupName || "").trim() || "your group"
  return `${who}${others > 0 ? ` and ${others} more` : ""} joined ${group}`
}

/** By group, in the server's order (newest first) */
function perGroup<T extends { groupId: string }>(list: T[]) {
  const m = new Map<string, T[]>()
  for (const x of list) m.set(x.groupId, [...(m.get(x.groupId) || []), x])
  return m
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
      const data = (await res.json()) as { requests?: JoinRequestNotice[]; joined?: GroupJoinedNotice[] }
      if (gen !== generation.current) return
      const unshown = <T extends { id: string }>(list?: T[]) =>
        (Array.isArray(list) ? list : []).filter((r) => r?.id && !shown.current.has(r.id))
      const fresh = unshown(data.requests)
      const joined = unshown(data.joined)
      const ids = [...fresh, ...joined].map((r) => r.id)
      if (!ids.length) return
      ids.forEach((id) => shown.current.add(id))
      window.dispatchEvent(new Event(GROUP_MEMBERS_CHANGED_EVENT))

      // One toast per group for each kind
      for (const [groupId, list] of perGroup(joined)) {
        const j = list[0]
        toast.success(groupJoinedTitle(j.memberName, j.groupName, list.length - 1), {
          id: `group-joined-${groupId}`,
          duration: 6_000,
          action: {
            label: "View",
            onClick: () => openJoinRequests({ groupId, family: !!j.family }, router.push),
          },
        })
      }
      for (const [groupId, list] of perGroup(fresh)) {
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
