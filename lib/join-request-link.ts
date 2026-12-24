"use client"

/**
 * Opening the place where an admin answers a request to join: the group's
 * sheet on the profile (Members tab), or the Family sheet for a family.
 *
 * The profile page reads ?group= / ?sheet= only when it mounts, so when the
 * profile is already showing, the sheet is opened through an event instead
 * (the page and the open sheets listen for it and load the requests afresh).
 */

import { useEffect, useRef } from "react"

export const OPEN_JOIN_REQUESTS_EVENT = "ganamos:open-join-requests"

/** Someone joined or asked to join: open group lists reload their counts */
export const GROUP_MEMBERS_CHANGED_EVENT = "ganamos:group-members-changed"

export type JoinRequestTarget = { groupId: string; family: boolean }

export function joinRequestHref(t: JoinRequestTarget) {
  return t.family ? "/profile?sheet=family" : `/profile?group=${encodeURIComponent(t.groupId)}`
}

/** Go to the requests: in place on the profile, else by navigating there */
export function openJoinRequests(t: JoinRequestTarget, push: (href: string) => void) {
  if (typeof window !== "undefined" && window.location.pathname === "/profile") {
    window.dispatchEvent(new CustomEvent(OPEN_JOIN_REQUESTS_EVENT, { detail: t }))
  } else {
    push(joinRequestHref(t))
  }
}

/** Call `handler` whenever something asks to open join requests */
export function useJoinRequestOpens(handler: (t: JoinRequestTarget) => void) {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail
      if (d && typeof d.groupId === "string") ref.current({ groupId: d.groupId, family: !!d.family })
    }
    window.addEventListener(OPEN_JOIN_REQUESTS_EVENT, on)
    return () => window.removeEventListener(OPEN_JOIN_REQUESTS_EVENT, on)
  }, [])
}
