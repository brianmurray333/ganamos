/**
 * Who may review a post's fix (approve & pay, or send it back), and close it.
 *
 * The rule, mirrored in SQL by public.ganamos_can_review_post:
 *   1. the post's owner,
 *   2. an approved admin of the post's group,
 *   3. a parent who has switched to a connected child's account (the app
 *      sends that child as `actingForUserId`) and the child is (1) or (2).
 *
 * A parent's own account gets only its own rights: they don't review their
 * children's posts unless they switch to that child first. While switched,
 * they get only the child's rights, not their own.
 *
 * SECURITY
 * - `userId` must be the id of the *verified session user* (auth.getUser()),
 *   never an id supplied by the client (e.g. the account the app is "viewing
 *   as"). The child is derived server-side from connected_accounts, which only
 *   the service role can write (rows are created when a parent creates a
 *   child account), so a user can't link themselves to someone else.
 *   `actingForUserId` comes from the client but is only honoured when it is
 *   one of those children; anything else is denied, never ignored.
 * - Only direct children count (one hop); a child's own children don't.
 * - Children whose profile is suspended / deleted don't count (NULL status
 *   counts as active, as in close_issue_atomic).
 * - `admin` must be a service-role client so these reads aren't narrowed by
 *   RLS; any query error denies (fails closed).
 */

import type { SupabaseClient } from "@supabase/supabase-js"

export type PostReviewAccess =
  | { allowed: false }
  | {
      allowed: true
      via: "owner" | "group_admin" | "parent_of_owner" | "parent_of_group_admin"
      /** The child account the parent is acting for (parent_* only) */
      actingForUserId?: string
    }

const DENY: PostReviewAccess = { allowed: false }

/**
 * Is `childId` a direct, active connected child of `parentId`? Fails closed.
 * NULL status counts as active (same as close_issue_atomic).
 */
async function isActiveChildOf(admin: SupabaseClient, parentId: string, childId: string): Promise<boolean> {
  if (!childId || childId === parentId) return false
  const { data: links, error: linksError } = await admin
    .from("connected_accounts")
    .select("connected_user_id")
    .eq("primary_user_id", parentId)
    .eq("connected_user_id", childId)
    .limit(1)
  if (linksError || !links?.length) return false
  const { data: child, error: childError } = await admin
    .from("profiles")
    .select("id")
    .eq("id", childId)
    .or("status.is.null,status.eq.active")
    .limit(1)
  return !childError && !!child?.length
}

async function isApprovedGroupAdmin(admin: SupabaseClient, groupId: string, userId: string): Promise<boolean | null> {
  const { data, error } = await admin
    .from("group_members")
    .select("role")
    .eq("group_id", groupId)
    .eq("user_id", userId)
    .eq("status", "approved")
    .eq("role", "admin")
    .limit(1)
  if (error) return null
  return !!data?.length
}

/**
 * @param userId the verified session user
 * @param actingForUserId the account the app is switched to, if not the
 *   session user's own (a parent viewing as a child). Untrusted.
 */
export async function authorizePostReview(
  admin: SupabaseClient,
  userId: string | null | undefined,
  post: { user_id: string | null; group_id: string | null },
  actingForUserId?: string | null
): Promise<PostReviewAccess> {
  if (!userId) return DENY

  // Switched to a child: only that child's rights, and only if it really is
  // this user's active child
  if (actingForUserId && actingForUserId !== userId) {
    if (!(await isActiveChildOf(admin, userId, actingForUserId))) return DENY
    if (post.user_id && post.user_id === actingForUserId) {
      return { allowed: true, via: "parent_of_owner", actingForUserId }
    }
    if (post.group_id) {
      const childIsAdmin = await isApprovedGroupAdmin(admin, post.group_id, actingForUserId)
      if (childIsAdmin) return { allowed: true, via: "parent_of_group_admin", actingForUserId }
    }
    return DENY
  }

  if (post.user_id && post.user_id === userId) return { allowed: true, via: "owner" }
  if (post.group_id) {
    const isAdmin = await isApprovedGroupAdmin(admin, post.group_id, userId)
    if (isAdmin) return { allowed: true, via: "group_admin" }
  }
  return DENY
}

/** Audit trail when a parent reviews/closes a post on a child's behalf. */
export function logParentReview(
  sessionUserId: string,
  access: PostReviewAccess,
  post: { id?: string; user_id: string | null; group_id: string | null }
) {
  if (!access.allowed || (access.via !== "parent_of_owner" && access.via !== "parent_of_group_admin")) return
  console.log("AUDIT: Parent reviewing post on behalf of connected account", {
    action: "PARENT_REVIEW_FOR_CHILD",
    via: access.via,
    parentUserId: sessionUserId,
    childUserId: access.actingForUserId,
    postId: post.id,
    postOwnerId: post.user_id,
    postGroupId: post.group_id,
    timestamp: new Date().toISOString(),
  })
}

/**
 * Self-dealing guard: a reviewer whose authority comes from administering the
 * group (directly, or while switched to an admin child) must not pay a post
 * owner's reward to themselves or to one of their own children. Owners (and
 * parents switched to the owning child) are spending their own family's
 * reward, so they may approve anyone. An anonymous fix (no fixer account) counts as a conflict
 * for admin-derived reviewers, since they could have submitted it logged out.
 * Mirrored in SQL by public.ganamos_review_is_self_dealing.
 *
 * This blocks the obvious self-payment; it can't stop an admin using a second,
 * unlinked account. Group admins are trusted with their group's posts.
 * Fails closed: returns true (conflict) on any lookup error.
 */
export async function isSelfDealingReview(
  admin: SupabaseClient,
  sessionUserId: string,
  access: PostReviewAccess,
  fixerId: string | null | undefined
): Promise<boolean> {
  if (!access.allowed) return true
  if (access.via === "owner" || access.via === "parent_of_owner") return false
  // An anonymous fix could have been submitted by the reviewer logged out
  if (!fixerId) return true
  if (fixerId === sessionUserId) return true
  const { data, error } = await admin
    .from("connected_accounts")
    .select("connected_user_id")
    .eq("primary_user_id", sessionUserId)
    .eq("connected_user_id", fixerId)
    .limit(1)
  if (error) return true
  return !!data?.length
}
