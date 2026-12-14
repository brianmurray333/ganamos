/**
 * "The feed changed": a post was created. Home keeps a short-lived cache and
 * skips refetching while it's fresh, so a new post could stay hidden for up to
 * five minutes. On this event the dashboard cache marks itself stale and a
 * mounted Home refreshes page 1.
 */
export const POSTS_CHANGED_EVENT = "ganamos:posts-changed"

export function notifyPostsChanged() {
  if (typeof window === "undefined") return
  window.dispatchEvent(new Event(POSTS_CHANGED_EVENT))
}
