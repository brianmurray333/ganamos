/**
 * Is an account a parent's connected child, and is that child still active?
 *
 * The one place this rule lives: server routes/actions that act for a child
 * (the app sends the "viewing as" account id), post-review auth
 * (lib/post-review-auth.ts) and the client account switcher all use it.
 *
 * SECURITY
 * - `parentId` must be the *verified session user* (auth.getUser() on the
 *   server, the signed-in user on the client), never a client-supplied id.
 *   `childId` is untrusted.
 * - Only direct children count (one row in connected_accounts).
 * - A soft-deleted (or suspended) child is "inactive": soft-delete
 *   (app/api/soft-delete-child-account) marks the profile deleted but may
 *   leave the connected_accounts row (and the child's balance) in place.
 *   NULL status counts as active (as in close_issue_atomic and
 *   public.ganamos_can_review_post).
 * - Fails closed: any query error, or a missing profile, is "not_linked".
 *   On the server pass a service-role client where one is at hand so reads
 *   aren't narrowed by RLS; with an RLS client a hidden row also denies.
 */

import type { SupabaseClient } from "@supabase/supabase-js"

export type ChildLinkState = "active" | "inactive" | "not_linked"

export async function getChildLinkState(
  db: SupabaseClient,
  parentId: string | null | undefined,
  childId: string | null | undefined
): Promise<ChildLinkState> {
  if (!parentId || !childId || childId === parentId) return "not_linked"
  try {
    const { data: links, error: linksError } = await db
      .from("connected_accounts")
      .select("connected_user_id")
      .eq("primary_user_id", parentId)
      .eq("connected_user_id", childId)
      .limit(1)
    if (linksError || !links?.length) return "not_linked"
    const { data: child, error: childError } = await db
      .from("profiles")
      .select("id, status")
      .eq("id", childId)
      .limit(1)
    if (childError || !child?.length) return "not_linked"
    return isActiveProfileStatus((child[0] as { status?: string | null }).status) ? "active" : "inactive"
  } catch {
    return "not_linked"
  }
}

/** Is `childId` a direct, active connected child of `parentId`? Fails closed. */
export async function isActiveChildOf(
  db: SupabaseClient,
  parentId: string | null | undefined,
  childId: string | null | undefined
): Promise<boolean> {
  return (await getChildLinkState(db, parentId, childId)) === "active"
}

/** Profile statuses the app treats as a live account (NULL = active). */
export function isActiveProfileStatus(status: string | null | undefined): boolean {
  return status === null || status === undefined || status === "active"
}
