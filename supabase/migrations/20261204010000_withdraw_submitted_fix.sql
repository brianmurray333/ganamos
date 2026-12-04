-- The person who submitted a fix can withdraw it while it is still awaiting
-- review. The post reopens exactly as when a reviewer rejects it.
--
-- SECURITY / money safety
-- * Only the submitter: posts.submitted_fix_by_id must be the caller, or the
--   connected child the app is switched to (ganamos_review_actor verifies the
--   link; anything else is refused).
-- * Serialized with approval: the post row is locked FOR UPDATE, the same lock
--   review_submitted_fix_atomic, close_issue_atomic and pay_fix_reward take, so
--   a withdrawal and an approval can't interleave. Whichever commits first
--   wins; the other sees the new state and refuses.
-- * Never after payment starts: refused once the post is fixed, the reward is
--   paid, or an anonymous Lightning payout holds the payment lock.
-- * Anonymous submissions have no account to withdraw them (fixer id is NULL).

CREATE OR REPLACE FUNCTION public.withdraw_submitted_fix(
  p_post_id UUID,
  p_acting_for UUID DEFAULT NULL -- the child account the app is switched to
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_post RECORD;
  v_actor UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Not authenticated';
  END IF;
  v_actor := public.ganamos_review_actor(p_acting_for);
  IF v_actor IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Not allowed to act for that account';
  END IF;

  SELECT * INTO v_post FROM posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Post not found';
  END IF;
  IF v_post.submitted_fix_by_id IS NULL OR v_post.submitted_fix_by_id::text <> v_actor::text THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Only the person who submitted this fix can withdraw it';
  END IF;
  IF v_post.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Post has been deleted';
  END IF;
  IF v_post.fixed OR NOT COALESCE(v_post.under_review, FALSE) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'This fix has already been reviewed';
  END IF;
  IF v_post.reward_paid_at IS NOT NULL
     OR v_post.anonymous_reward_paid_at IS NOT NULL
     OR v_post.anonymous_reward_payment_lock IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'A reward payout for this fix is already in progress';
  END IF;

  -- Same reopening as a rejection (review_submitted_fix_atomic)
  PERFORM set_config('ganamos.trusted_update', 'on', true);
  PERFORM set_config('ganamos.payout_update', 'on', true);
  UPDATE posts SET
    under_review = FALSE,
    submitted_fix_by_id = NULL,
    submitted_fix_by_name = NULL,
    submitted_fix_by_avatar = NULL,
    submitted_fix_at = NULL,
    submitted_fix_image_url = NULL,
    submitted_fix_note = NULL,
    submitted_fix_proof_text = NULL,
    submitted_fix_lightning_address = NULL,
    submitted_fix_payout_invoice = NULL,
    submitted_fix_payment_hash = NULL,
    anonymous_claim_token_hash = NULL
  WHERE id = p_post_id;
  PERFORM set_config('ganamos.payout_update', 'off', true);
  PERFORM set_config('ganamos.trusted_update', 'off', true);

  RETURN jsonb_build_object('success', TRUE, 'post_id', p_post_id);
END;
$$;

-- Signed-in users only; the function authorizes the caller itself.
REVOKE ALL ON FUNCTION public.withdraw_submitted_fix(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.withdraw_submitted_fix(UUID, UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
