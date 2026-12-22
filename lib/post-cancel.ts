/**
 * Server-only: take an open job down and give the poster their sats back.
 *
 * Used when a poster deletes their own post (deletePostAction) and when a
 * kid's account is removed (lib/remove-kid.ts: the kid's open jobs go).
 * Callers check who may do it first; this only does it, safely:
 * - The soft delete is atomic and guarded: only a post still open (not fixed,
 *   not under review, no reward paid or payout in flight) is taken down, and
 *   only the request that takes it down goes on to refund, so a repeat
 *   can't refund twice.
 * - The refund (refund_post_reward) is once-only, and only for a reward that
 *   was really funded (isPostRewardFunded), so an unfunded reward can't mint
 *   sats.
 * - If the refund fails the post is put back, so the reward isn't stranded.
 */
import { v4 as uuidv4 } from "uuid"
import { isPostRewardFunded } from "@/lib/payouts"
import type { createServerSupabaseClient } from "@/lib/supabase"

type SupabaseClient = ReturnType<typeof createServerSupabaseClient>

export type PostToCancel = { id: string; user_id: string | null; title: string | null; reward: number | null }

export type CancelPostResult =
  | { ok: true; refunded: number }
  | { ok: false; code: "not_cancellable" | "refund_failed" | "db_error" }

export async function cancelPostAndRefund(
  admin: SupabaseClient,
  post: PostToCancel,
  opts: { memo?: string; activityUserId?: string | null } = {},
): Promise<CancelPostResult> {
  const nowIso = new Date().toISOString()
  const { data: deletedRows, error: updateError } = await admin
    .from("posts")
    .update({ deleted_at: nowIso })
    .eq("id", post.id)
    .is("deleted_at", null)
    .not("fixed", "is", true)
    .not("under_review", "is", true)
    // fixed / under_review may be NULL (= false), as remove_kid_account reads them
    // Never delete (and refund) while a reward payout is paid or in flight
    .is("reward_paid_at", null)
    .is("anonymous_reward_paid_at", null)
    .is("anonymous_reward_payment_lock", null)
    .select("id")

  if (updateError) {
    console.error("[post-cancel] Error deleting post:", updateError)
    return { ok: false, code: "db_error" }
  }
  if (!deletedRows?.length) return { ok: false, code: "not_cancellable" }

  // Refund only a reward that was funded (an unfunded reward must not mint sats)
  const reward = post.reward && post.reward > 0 ? post.reward : 0
  const rewardFunded = reward > 0 && (await isPostRewardFunded(admin, { id: post.id }))
  if (reward > 0 && !rewardFunded) {
    console.error("SECURITY: Skipping refund for unfunded post reward", { postId: post.id, userId: post.user_id, reward })
  }
  if (rewardFunded) {
    // Atomic, once-only refund (refuses if the reward was paid or is locked)
    const { error: refundError } = await admin.rpc("refund_post_reward", {
      p_post_id: post.id,
      p_memo: opts.memo ?? `Refund for deleted post: ${post.title || "Issue"}`,
    })
    if (refundError) {
      // Don't strand the reward: undo the soft delete so it can be retried
      // (refund_post_reward is once-only, so a retry can't refund twice).
      console.error("[post-cancel] Error refunding post reward; restoring post:", refundError)
      await admin
        .from("posts")
        .update({ deleted_at: null })
        .eq("id", post.id)
        .eq("deleted_at", nowIso)
        .is("reward_refunded_at", null)
      return { ok: false, code: "refund_failed" }
    }
  }

  const activityUser = opts.activityUserId === undefined ? post.user_id : opts.activityUserId
  if (activityUser) {
    await admin.from("activities").insert({
      id: uuidv4(),
      user_id: activityUser,
      type: "post_deleted",
      related_id: post.id,
      related_table: "posts",
      timestamp: nowIso,
      metadata: { title: post.title || "Deleted issue", reward: post.reward || 0 },
    })
  }
  return { ok: true, refunded: rewardFunded ? reward : 0 }
}
