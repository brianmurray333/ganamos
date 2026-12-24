/**
 * "The feed changed": a post was created, or left it. Home keeps a short-lived cache and
 * skips refetching while it's fresh, so a new post could stay hidden for up to
 * five minutes. On this event the dashboard cache marks itself stale and a
 * mounted Home refreshes page 1.
 */
export const POSTS_CHANGED_EVENT = "ganamos:posts-changed"

/** `goneId`: a post that just left the feed (deleted, done, sent for review) */
export type PostsChangedDetail = { goneId?: string }

/**
 * A post left the feed: Home's saved copy drops it at once, so it's already
 * gone when Home shows, and reloads.
 */
export function notifyPostGone(id: string) {
  if (typeof window === "undefined") return
  window.dispatchEvent(new CustomEvent<PostsChangedDetail>(POSTS_CHANGED_EVENT, { detail: { goneId: id } }))
}

export function notifyPostsChanged() {
  if (typeof window === "undefined") return
  window.dispatchEvent(new Event(POSTS_CHANGED_EVENT))
}
