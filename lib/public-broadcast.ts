/**
 * May a post be broadcast outside Ganamos (Nostr, the Sphinx community)?
 *
 * The publish routes (app/api/nostr/publish-post, app/api/sphinx/publish-post)
 * take a post id from the client, so the decision is made here, on the
 * server, from the stored post, never from what the request says:
 *   - the post exists and isn't deleted;
 *   - it's public: no group and no assignee;
 *   - its poster isn't a kid account. A kid's post is never sent off the
 *     platform, including one a parent made while acting as the kid (the
 *     post belongs to the kid's account then).
 * Anonymous posts (no poster) are public and may be broadcast.
 *
 * Fails closed: a lookup error refuses.
 */
import type { SupabaseClient } from "@supabase/supabase-js"
import { createServerSupabaseClient } from "@/lib/supabase"
import { isKidAccountEmail } from "@/lib/kid-account"

export type BroadcastDecision =
  | { allowed: true }
  | { allowed: false; status: number; reason: "not_found" | "not_public" | "kid_account" | "lookup_failed" }

export async function checkPostBroadcastable(
  postId: unknown,
  db: SupabaseClient = createServerSupabaseClient() as unknown as SupabaseClient
): Promise<BroadcastDecision> {
  if (typeof postId !== "string" || !postId) return { allowed: false, status: 404, reason: "not_found" }
  try {
    const { data: post, error } = await db
      .from("posts")
      .select("id, user_id, group_id, assigned_to, deleted_at")
      .eq("id", postId)
      .maybeSingle()
    if (error) return { allowed: false, status: 500, reason: "lookup_failed" }
    if (!post || post.deleted_at) return { allowed: false, status: 404, reason: "not_found" }
    if (post.group_id || post.assigned_to) return { allowed: false, status: 403, reason: "not_public" }
    // Sent to people (post_assignees): private, even if assigned_to was cleared
    const { data: assignees, error: assigneesError } = await db
      .from("post_assignees")
      .select("user_id")
      .eq("post_id", postId)
      .limit(1)
    if (assigneesError) return { allowed: false, status: 500, reason: "lookup_failed" }
    if (assignees && assignees.length > 0) return { allowed: false, status: 403, reason: "not_public" }
    if (!post.user_id) return { allowed: true }

    const { data: poster, error: posterError } = await db
      .from("profiles")
      .select("email")
      .eq("id", post.user_id)
      .maybeSingle()
    // No profile to check: refuse rather than guess
    if (posterError || !poster) return { allowed: false, status: 500, reason: "lookup_failed" }
    if (isKidAccountEmail(poster.email)) return { allowed: false, status: 403, reason: "kid_account" }
    return { allowed: true }
  } catch {
    return { allowed: false, status: 500, reason: "lookup_failed" }
  }
}
