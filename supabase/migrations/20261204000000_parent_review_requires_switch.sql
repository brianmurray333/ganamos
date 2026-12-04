-- A parent reviews (approves & pays, sends back, closes) a child's posts only
-- while switched to that child's account, and then with only the child's
-- rights. On their own account a parent has only their own rights (owner /
-- group admin), so the self-dealing guard applies to them like anyone else:
-- a parent who is a group admin can't approve their own fix on a post their
-- child made.
--
-- The app says which child it is switched to with p_acting_for. It is
-- untrusted: it only counts when it is a direct, active connected child of
-- auth.uid() (connected_accounts is service-role-written); anything else
-- denies. Replaces 20261122000000's "any parent of the owner / of an admin".
-- Web server actions apply the same rule in lib/post-review-auth.ts.

-- The account whose rights a review uses: the caller, or the child they are
-- switched to. NULL (deny) for an unknown, suspended or someone else's child.
CREATE OR REPLACE FUNCTION public.ganamos_review_actor(p_acting_for UUID)
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN NULL
    WHEN p_acting_for IS NULL OR p_acting_for = auth.uid() THEN auth.uid()
    WHEN EXISTS (
      SELECT 1 FROM connected_accounts ca
      JOIN profiles child ON child.id = ca.connected_user_id
      WHERE ca.primary_user_id = auth.uid()
        AND ca.connected_user_id = p_acting_for
        AND COALESCE(child.status, 'active') = 'active'
    ) THEN p_acting_for
    ELSE NULL
  END
$$;
REVOKE ALL ON FUNCTION public.ganamos_review_actor(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ganamos_review_actor(UUID) TO service_role;

DROP FUNCTION IF EXISTS public.ganamos_can_review_post(UUID, UUID);
CREATE OR REPLACE FUNCTION public.ganamos_can_review_post(p_user_id UUID, p_group_id UUID, p_acting_for UUID DEFAULT NULL)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH a AS (SELECT public.ganamos_review_actor(p_acting_for) AS id)
  SELECT COALESCE((
    SELECT a.id IS NOT NULL AND (
      -- the post's owner
      p_user_id = a.id
      -- an approved admin of the post's group
      OR (p_group_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM group_members gm
        WHERE gm.group_id = p_group_id AND gm.user_id = a.id
          AND gm.role = 'admin' AND gm.status = 'approved'
      ))
    ) FROM a
  ), FALSE)
$$;
REVOKE ALL ON FUNCTION public.ganamos_can_review_post(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ganamos_can_review_post(UUID, UUID, UUID) TO service_role;

-- Self-dealing guard (web: isSelfDealingReview). The owner, or a parent
-- switched to the owning child, spends their own family's reward and may pay
-- anyone. Anyone whose authority comes from administering the group must not
-- pay it to themselves (the caller or the child they're switched to) or the
-- caller's own children, nor approve an anonymous fix (they could have
-- submitted it logged out). Anything indeterminate counts as a conflict.
DROP FUNCTION IF EXISTS public.ganamos_review_is_self_dealing(UUID, UUID);
CREATE OR REPLACE FUNCTION public.ganamos_review_is_self_dealing(p_owner_id UUID, p_fixer_id UUID, p_acting_for UUID DEFAULT NULL)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH a AS (SELECT public.ganamos_review_actor(p_acting_for) AS id)
  SELECT COALESCE((
    SELECT CASE
      WHEN a.id IS NULL THEN TRUE
      WHEN p_owner_id IS NOT NULL AND p_owner_id = a.id THEN FALSE
      ELSE (
        p_fixer_id IS NULL
        OR p_fixer_id = auth.uid()
        OR p_fixer_id = a.id
        OR EXISTS (
          SELECT 1 FROM connected_accounts ca
          WHERE ca.primary_user_id = auth.uid() AND ca.connected_user_id = p_fixer_id
        )
      )
    END FROM a
  ), TRUE)
$$;
REVOKE ALL ON FUNCTION public.ganamos_review_is_self_dealing(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ganamos_review_is_self_dealing(UUID, UUID, UUID) TO service_role;

-- Same as 20261122000000, passing p_acting_for to the self-dealing guard.
DROP FUNCTION IF EXISTS public.ganamos_complete_post_fix(UUID, UUID, BOOLEAN);
CREATE OR REPLACE FUNCTION public.ganamos_complete_post_fix(
  p_post_id UUID,
  p_fixer_id UUID,
  p_from_submission BOOLEAN,
  p_acting_for UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_post RECORD;
  v_tx UUID;
  v_amount INTEGER;
  v_balance INTEGER;
BEGIN
  SELECT * INTO v_post FROM posts WHERE id = p_post_id FOR UPDATE;

  -- An admin (or a parent switched to an admin child) can't pay someone
  -- else's reward to themselves or their own child, or approve an anonymous
  -- fix on it.
  IF auth.uid() IS NOT NULL
     AND public.ganamos_review_is_self_dealing(v_post.user_id, p_fixer_id, p_acting_for) THEN
    RAISE EXCEPTION USING ERRCODE = '42501',
      MESSAGE = CASE WHEN p_fixer_id IS NULL
        THEN 'Only the post owner can approve an anonymous fix on this post'
        ELSE 'You can''t approve your own fix (or your child''s) on someone else''s post' END;
  END IF;

  IF v_post.reward IS NOT NULL AND v_post.reward > 0 AND NOT public.post_reward_is_funded(p_post_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'This post''s reward was never funded. Cannot issue reward.';
  END IF;
  IF v_post.reward_paid_at IS NOT NULL OR v_post.anonymous_reward_paid_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'This reward has already been paid.';
  END IF;
  IF v_post.anonymous_reward_payment_lock IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'A reward payout for this post is already in progress.';
  END IF;

  PERFORM set_config('ganamos.trusted_update', 'on', true);
  UPDATE posts SET
    fixed = TRUE,
    fixed_at = NOW(),
    fixed_by = p_fixer_id,
    fixed_by_is_anonymous = (p_fixer_id IS NULL),
    fixed_image_url = CASE WHEN p_from_submission THEN submitted_fix_image_url ELSE fixed_image_url END,
    fixer_note = CASE WHEN p_from_submission THEN submitted_fix_note ELSE fixer_note END,
    fix_proof_text = CASE WHEN p_from_submission THEN submitted_fix_proof_text ELSE fix_proof_text END,
    under_review = FALSE
  WHERE id = p_post_id;
  PERFORM set_config('ganamos.trusted_update', 'off', true);

  -- Anonymous / agent fixers claim later with their claim token or L402 token.
  IF p_fixer_id IS NOT NULL AND v_post.reward IS NOT NULL AND v_post.reward > 0 THEN
    SELECT r.transaction_id, r.amount, r.new_balance INTO v_tx, v_amount, v_balance
    FROM public.pay_fix_reward(p_post_id, p_fixer_id, 'Fix reward earned: ' || COALESCE(v_post.title, 'Issue fixed')) r;

    INSERT INTO activities (user_id, type, related_id, related_table, timestamp, metadata)
    VALUES (p_fixer_id, 'fix', p_post_id, 'posts', NOW(),
      jsonb_build_object('title', COALESCE(v_post.title, 'Issue fixed'), 'reward', v_amount, 'transaction_id', v_tx));
    IF v_post.user_id IS NOT NULL AND v_post.user_id <> p_fixer_id THEN
      INSERT INTO activities (user_id, type, related_id, related_table, timestamp, metadata)
      VALUES (v_post.user_id, 'fix_completed', p_post_id, 'posts', NOW(),
        jsonb_build_object('title', COALESCE(v_post.title, 'Your issue'), 'reward', v_amount, 'fixer_id', p_fixer_id));
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', TRUE,
    'approved', TRUE,
    'post_id', p_post_id,
    'transaction_id', v_tx,
    -- Only reveal a balance to its owner
    'new_balance', CASE WHEN p_fixer_id = auth.uid() THEN v_balance ELSE NULL END
  );
END;
$$;
REVOKE ALL ON FUNCTION public.ganamos_complete_post_fix(UUID, UUID, BOOLEAN, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ganamos_complete_post_fix(UUID, UUID, BOOLEAN, UUID) TO service_role;

-- Same as 20261109000000, plus p_acting_for.
DROP FUNCTION IF EXISTS public.review_submitted_fix_atomic(UUID, BOOLEAN, TEXT);
CREATE OR REPLACE FUNCTION public.review_submitted_fix_atomic(
  p_post_id UUID,
  p_approve BOOLEAN,
  p_rejection_reason TEXT DEFAULT NULL, -- accepted for the iOS client; not stored
  p_acting_for UUID DEFAULT NULL         -- the child account the app is switched to
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_post RECORD;
  v_fixer UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Not authenticated';
  END IF;

  SELECT * INTO v_post FROM posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Post not found';
  END IF;
  IF NOT public.ganamos_can_review_post(v_post.user_id, v_post.group_id, p_acting_for) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Only the post owner or a group admin can review this fix';
  END IF;
  IF v_post.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Post has been deleted';
  END IF;
  IF v_post.fixed OR NOT COALESCE(v_post.under_review, FALSE) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'There is no fix awaiting review on this post';
  END IF;

  IF NOT COALESCE(p_approve, FALSE) THEN
    IF v_post.anonymous_reward_payment_lock IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'A reward payout for this fix is in progress';
    END IF;
    -- Reopen the post; the rejected fixer's credentials no longer apply.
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

    RETURN jsonb_build_object('success', TRUE, 'approved', FALSE, 'post_id', p_post_id,
                              'transaction_id', NULL, 'new_balance', NULL);
  END IF;

  IF v_post.submitted_fix_by_id IS NOT NULL THEN
    BEGIN
      v_fixer := v_post.submitted_fix_by_id::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'The fix submitter is not a valid account';
    END;
    IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = v_fixer) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'The fix submitter is not a valid account';
    END IF;
  ELSIF v_post.anonymous_claim_token_hash IS NULL AND v_post.submitted_fix_payment_hash IS NULL THEN
    -- Nobody could ever claim this reward
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'This anonymous fix has no claim credential';
  END IF;

  RETURN public.ganamos_complete_post_fix(p_post_id, v_fixer, TRUE, p_acting_for);
END;
$$;

DROP FUNCTION IF EXISTS public.close_issue_atomic(UUID, TEXT);
CREATE OR REPLACE FUNCTION public.close_issue_atomic(
  p_post_id UUID,
  p_fixer_username TEXT,
  p_acting_for UUID DEFAULT NULL -- the child account the app is switched to
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_post RECORD;
  v_fixer UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Not authenticated';
  END IF;

  SELECT * INTO v_post FROM posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Post not found';
  END IF;
  IF NOT public.ganamos_can_review_post(v_post.user_id, v_post.group_id, p_acting_for) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Only the original poster or a group admin can close this issue';
  END IF;
  IF v_post.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Post has been deleted';
  END IF;
  IF v_post.fixed THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Post is already marked as fixed';
  END IF;

  SELECT id INTO v_fixer FROM profiles
  WHERE username = BTRIM(p_fixer_username) AND COALESCE(status, 'active') = 'active';
  IF v_fixer IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = format('User "%s" not found', BTRIM(p_fixer_username));
  END IF;

  RETURN public.ganamos_complete_post_fix(p_post_id, v_fixer, FALSE, p_acting_for);
END;
$$;

-- Signed-in users only; each function authorizes the caller itself.
REVOKE ALL ON FUNCTION public.review_submitted_fix_atomic(UUID, BOOLEAN, TEXT, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.close_issue_atomic(UUID, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_submitted_fix_atomic(UUID, BOOLEAN, TEXT, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.close_issue_atomic(UUID, TEXT, UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
