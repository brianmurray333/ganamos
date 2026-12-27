/**
 * Server-only: create a post and reserve its reward from the poster's balance.
 *
 * NOT a "use server" module: nothing here is callable from the browser.
 * Callers authenticate and authorize first, then pass the client to use:
 *  - the signed-in session client (createPostWithRewardAction): the RPC
 *    checks auth.uid() is the poster or their connected account;
 *  - the service-role client (inbound text/email chores): the caller has
 *    already identified the poster from a verified phone or email.
 *
 * One money path for every way a job is posted: create_post_atomic locks the
 * balance, leaves sats reserved by pending withdrawals alone, applies the
 * live-posts and reward caps, writes the ledger entry and links it to the post
 * (funding_transaction_id), all in one transaction.
 */
import type { SupabaseClient } from "@supabase/supabase-js"
import { alertLargePostBounty } from "@/lib/sms-alerts"

export interface CreateFundedPostParams {
  postId: string
  userId: string
  title: string
  description: string
  imageUrl?: string | null
  hasImage?: boolean
  location?: string | null
  latitude?: number | null
  longitude?: number | null
  reward: number
  groupId?: string | null
  /** Legacy single assignee; merged with `assignees` by the RPC */
  assignedTo?: string | null
  /** Who the job is for (up to 10); the RPC checks each one */
  assignees?: string[] | null
  city?: string | null
  createdBy?: string | null
  createdByAvatar?: string | null
  expiresAt?: string | null
  memo?: string | null
}

export type CreateFundedPostResult =
  | { success: true; transactionId?: string; newBalance?: number }
  | { success: false; error: string; insufficientBalance: boolean }

export const isInsufficientBalanceError = (message: string | null | undefined) =>
  /insufficient balance/i.test(message || "")

export async function createFundedPost(
  supabase: SupabaseClient | any,
  params: CreateFundedPostParams,
): Promise<CreateFundedPostResult> {
  const { data, error } = await supabase.rpc("create_post_atomic", {
    p_post_id: params.postId,
    p_user_id: params.userId,
    p_title: params.title,
    p_description: params.description,
    p_image_url: params.imageUrl ?? null,
    p_has_image: params.hasImage ?? Boolean(params.imageUrl),
    p_location: params.location ?? null,
    p_latitude: params.latitude ?? null,
    p_longitude: params.longitude ?? null,
    p_reward: params.reward,
    p_group_id: params.groupId ?? null,
    p_assigned_to: params.assignedTo ?? null,
    p_city: params.city ?? null,
    p_created_by: params.createdBy ?? null,
    p_created_by_avatar: params.createdByAvatar ?? null,
    p_expires_at: params.expiresAt ?? null,
    p_memo: params.memo ?? null,
    // Only sent when there are any, so callers that never pass it work the same
    ...(params.assignees && params.assignees.length > 0 ? { p_assignees: params.assignees } : {}),
  })

  if (error) {
    console.error("Atomic post creation failed:", error)
    const message = error.message || "Failed to create post"
    return { success: false, error: message, insufficientBalance: isInsufficientBalanceError(message) }
  }

  const result = (data ?? {}) as { success?: boolean; transaction_id?: string | null; new_balance?: number }
  if (result.success === false) {
    return { success: false, error: "Failed to create post", insufficientBalance: false }
  }

  // SECURITY: SMS alert for large post bounties
  if (params.reward > 0) {
    alertLargePostBounty(params.userId, params.reward, params.memo ?? undefined).catch((err) =>
      console.error("[Security Alert] SMS for large bounty failed:", err),
    )
  }

  return { success: true, transactionId: result.transaction_id ?? undefined, newBalance: result.new_balance }
}
