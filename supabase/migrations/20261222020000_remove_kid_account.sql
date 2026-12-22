-- Removing a kid from the family deletes the kid's account (a soft delete).
--
-- Before, "remove" in the family only marked the kid's family row declined:
-- the kid stayed the parent's connected account (on the parent's profile, with
-- their pet, sats and jobs) but vanished from everyone else's family view.
-- Now a parent removing a kid (a managed @ganamos.app child account) runs this
-- once, after the app has cancelled the kid's open jobs and refunded them
-- (lib/remove-kid.ts, which reuses the audited post refund path):
--   * the kid's sats move to the removing parent (a transactions row each way)
--   * the kid's account is soft-deleted (status 'deleted', deleted_by parent)
--   * every parent's link to the kid goes (connected_accounts), and the kid's
--     family rows, so no family adds them back
--   * the kid's pets are removed (the app then records them as unpaired, so a
--     pet resets to its setup screen and can be paired to someone else);
--     first, since that ends any game room a pet is in and refunds its bets
--
-- Refused while money is moving for the kid: a withdrawal not yet finished, a
-- fix of theirs waiting for review, or a job of theirs still open (the app
-- cancels those first). A repeat by the same parent returns the first result
-- without moving anything again (the account is already deleted under the
-- same row lock).
--
-- Server-only: granted to service_role, called by the app after it has
-- checked the signed-in parent; the parent check is repeated here.
CREATE OR REPLACE FUNCTION public.remove_kid_account(
  p_parent_id UUID,
  p_kid_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_kid RECORD;
  v_parent RECORD;
  v_allowed BOOLEAN;
  v_amount BIGINT;
  v_balance BIGINT;
  v_after BIGINT;
  v_rows INTEGER;
  v_now TIMESTAMPTZ := NOW();
  v_kid_name TEXT;
  v_parent_name TEXT;
  v_kid_tx UUID := gen_random_uuid();
  v_parent_tx UUID := gen_random_uuid();
  v_devices UUID[];
BEGIN
  IF p_parent_id IS NULL OR p_kid_id IS NULL OR p_parent_id = p_kid_id THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_request');
  END IF;

  -- The kid's row first, then the parent's: serializes this kid's money with
  -- withdrawals and transfers (they lock the same rows)
  SELECT id, email, status, balance, name, username, deleted_by
    INTO v_kid FROM profiles WHERE id = p_kid_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;
  v_kid_name := COALESCE(NULLIF(SPLIT_PART(TRIM(COALESCE(v_kid.name, '')), ' ', 1), ''), v_kid.username, 'your kid');

  -- Already removed: the same parent's retry gets the first result back
  IF v_kid.status = 'deleted' THEN
    IF v_kid.deleted_by = p_parent_id THEN
      RETURN jsonb_build_object('ok', TRUE, 'repeat', TRUE, 'moved', 0, 'device_ids', '[]'::jsonb, 'kid_name', v_kid_name);
    END IF;
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;

  SELECT id, email, status, name INTO v_parent FROM profiles WHERE id = p_parent_id FOR UPDATE;
  IF NOT FOUND OR COALESCE(v_parent.status, 'active') <> 'active'
     OR LOWER(COALESCE(v_parent.email, '')) LIKE '%@ganamos.app' THEN
    -- A kid account can't remove anyone
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_allowed');
  END IF;
  v_parent_name := COALESCE(NULLIF(SPLIT_PART(TRIM(COALESCE(v_parent.name, '')), ' ', 1), ''), 'your parent');

  -- A parent of this kid: linked to them, or an approved parent (admin) of a
  -- family the kid is in, where the kid is one of that family's members' kids
  v_allowed := EXISTS (
      SELECT 1 FROM connected_accounts
      WHERE primary_user_id = p_parent_id AND connected_user_id = p_kid_id
    ) OR EXISTS (
      SELECT 1
      FROM group_members a
      JOIN groups g ON g.id = a.group_id AND g.kind = 'family'
      JOIN group_members k ON k.group_id = a.group_id AND k.user_id = p_kid_id AND k.status = 'approved'
      WHERE a.user_id = p_parent_id AND a.status = 'approved' AND a.role = 'admin'
        AND EXISTS (
          SELECT 1 FROM connected_accounts ca
          JOIN group_members m ON m.group_id = a.group_id AND m.user_id = ca.primary_user_id AND m.status = 'approved'
          WHERE ca.connected_user_id = p_kid_id
        )
    );
  IF NOT v_allowed THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_allowed');
  END IF;

  -- Only a managed kid account (no login of its own) is deleted this way
  IF LOWER(COALESCE(v_kid.email, '')) NOT LIKE '%@ganamos.app' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_a_kid_account');
  END IF;
  IF COALESCE(v_kid.status, 'active') <> 'active' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_active');
  END IF;
  IF COALESCE(v_kid.balance, 0) < 0 THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'negative_balance');
  END IF;

  -- Money still moving for the kid: wait until it's settled
  IF EXISTS (
    SELECT 1 FROM transactions
    WHERE user_id = p_kid_id AND type = 'withdrawal'
      AND status IN ('pending', 'pending_approval', 'processing')
  ) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'payout_in_flight');
  END IF;
  IF EXISTS (
    SELECT 1 FROM posts
    WHERE deleted_at IS NULL AND under_review
      AND (submitted_fix_by_id = p_kid_id::text OR assigned_to = p_kid_id OR user_id = p_kid_id)
  ) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'fix_in_review');
  END IF;
  IF EXISTS (
    SELECT 1 FROM posts
    WHERE deleted_at IS NULL AND NOT COALESCE(fixed, FALSE)
      AND (assigned_to = p_kid_id OR user_id = p_kid_id)
  ) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'open_jobs');
  END IF;

  -- Their pets first: removing one ends any game room it's in, which refunds
  -- the bets (to the kid too), so the balance is read after that. Each pet
  -- goes back to its setup screen.
  WITH gone AS (DELETE FROM devices WHERE user_id = p_kid_id RETURNING id)
  SELECT COALESCE(ARRAY_AGG(id), '{}') INTO v_devices FROM gone;

  -- The kid's sats go to the removing parent
  SELECT balance INTO v_balance FROM profiles WHERE id = p_kid_id;
  IF COALESCE(v_balance, 0) < 0 THEN
    RAISE EXCEPTION 'remove_kid_account: negative balance';
  END IF;
  v_amount := COALESCE(v_balance, 0);
  IF v_amount > 0 THEN
    UPDATE profiles SET balance = balance - v_amount, updated_at = v_now
    WHERE id = p_kid_id AND balance = v_balance;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'remove_kid_account: kid balance update failed';
    END IF;
    SELECT balance INTO v_after FROM profiles WHERE id = p_kid_id;
    IF v_after IS DISTINCT FROM 0 THEN
      -- The balance guard trigger keeps old values for callers it doesn't trust
      RAISE EXCEPTION 'remove_kid_account: kid balance did not change';
    END IF;

    UPDATE profiles SET balance = COALESCE(balance, 0) + v_amount, updated_at = v_now
    WHERE id = p_parent_id
    RETURNING balance INTO v_after;
    IF v_after IS NULL THEN
      RAISE EXCEPTION 'remove_kid_account: parent balance update failed';
    END IF;

    INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
    VALUES (v_kid_tx, p_kid_id, 'internal', -v_amount, 'completed',
            'Sats moved to ' || v_parent_name || ' (account removed)', v_now, v_now);
    INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
    VALUES (v_parent_tx, p_parent_id, 'internal', v_amount, 'completed',
            v_kid_name || '''s sats (account removed)', v_now, v_now);

    INSERT INTO activities (id, user_id, type, related_id, related_table, timestamp, metadata)
    VALUES (gen_random_uuid(), p_parent_id, 'internal', v_parent_tx, 'transactions', v_now,
            jsonb_build_object('amount', v_amount, 'memo', v_kid_name || '''s sats (account removed)',
                               'from_user_id', p_kid_id, 'from_name', v_kid_name));
  END IF;

  -- Soft delete: the auth user and history stay, so it can be restored
  UPDATE profiles
  SET status = 'deleted', deleted_at = v_now, deleted_by = p_parent_id, updated_at = v_now
  WHERE id = p_kid_id;
  IF (SELECT status FROM profiles WHERE id = p_kid_id) IS DISTINCT FROM 'deleted' THEN
    -- The status guard trigger keeps the old status for callers it doesn't trust
    RAISE EXCEPTION 'remove_kid_account: status did not change';
  END IF;

  -- Off every parent's account and out of every family
  DELETE FROM connected_accounts WHERE connected_user_id = p_kid_id;
  DELETE FROM group_members gm USING groups g
  WHERE gm.group_id = g.id AND g.kind = 'family' AND gm.user_id = p_kid_id;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'repeat', FALSE,
    'moved', v_amount,
    'device_ids', to_jsonb(v_devices),
    'kid_name', v_kid_name
  );
END;
$$;

REVOKE ALL ON FUNCTION public.remove_kid_account(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.remove_kid_account(UUID, UUID) TO service_role;

-- A refund for a removed kid's post goes to the parent who removed them.
--
-- Removing a kid cancels the kid's own open posts and refunds each one to the
-- kid before the sweep above. Two removals at once (or a poster's delete
-- racing a removal) could take a post down, then refund it only after the
-- sweep had run: the sats would land in a deleted account. So the refund now
-- locks the owner's row and, if the owner has been removed, credits the
-- parent who removed them (deleted_by) instead; with no such parent it
-- refuses, and the post stays as it was for a retry. Otherwise unchanged
-- (once-only, refuses a paid or in-flight reward).
CREATE OR REPLACE FUNCTION public.refund_post_reward(p_post_id uuid, p_memo text)
 RETURNS TABLE(transaction_id uuid, amount integer, new_balance integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_post RECORD;
  v_owner RECORD;
  v_to UUID;
  v_tx_id UUID;
  v_balance INTEGER;
BEGIN
  SELECT p.user_id, p.reward, p.deleted_at, p.fixed, p.reward_paid_at, p.reward_refunded_at,
         p.anonymous_reward_paid_at, p.anonymous_reward_payment_lock
    INTO v_post
  FROM posts p
  WHERE p.id = p_post_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'post_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_post.deleted_at IS NULL THEN
    RAISE EXCEPTION 'post_not_deleted' USING ERRCODE = 'P0001';
  END IF;
  IF v_post.reward_refunded_at IS NOT NULL THEN
    RAISE EXCEPTION 'reward_already_refunded' USING ERRCODE = 'P0001';
  END IF;
  IF v_post.fixed OR v_post.reward_paid_at IS NOT NULL OR v_post.anonymous_reward_paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'reward_already_paid' USING ERRCODE = 'P0001';
  END IF;
  IF v_post.anonymous_reward_payment_lock IS NOT NULL THEN
    RAISE EXCEPTION 'reward_payout_in_progress' USING ERRCODE = 'P0001';
  END IF;
  IF v_post.user_id IS NULL THEN
    RAISE EXCEPTION 'no_owner' USING ERRCODE = 'P0001';
  END IF;
  IF v_post.reward IS NULL OR v_post.reward <= 0 THEN
    RAISE EXCEPTION 'no_reward' USING ERRCODE = 'P0001';
  END IF;

  -- The owner's row, locked: a kid removal (remove_kid_account) holds the
  -- same lock, so this runs wholly before or after it
  SELECT id, status, deleted_by INTO v_owner FROM profiles WHERE id = v_post.user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'owner_not_found' USING ERRCODE = 'P0002';
  END IF;
  v_to := v_post.user_id;
  IF v_owner.status = 'deleted' THEN
    IF v_owner.deleted_by IS NULL OR NOT EXISTS (
      SELECT 1 FROM profiles WHERE id = v_owner.deleted_by AND COALESCE(status, 'active') = 'active'
    ) THEN
      RAISE EXCEPTION 'owner_deleted' USING ERRCODE = 'P0001';
    END IF;
    v_to := v_owner.deleted_by;
  END IF;

  PERFORM set_config('ganamos.payout_update', 'on', true);
  UPDATE posts SET reward_refunded_at = NOW() WHERE id = p_post_id;
  PERFORM set_config('ganamos.payout_update', 'off', true);

  UPDATE profiles
  SET balance = COALESCE(balance, 0) + v_post.reward, updated_at = NOW()
  WHERE id = v_to
  RETURNING balance INTO v_balance;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'owner_not_found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO transactions (user_id, type, amount, status, memo)
  VALUES (v_to, 'internal', v_post.reward, 'completed', p_memo)
  RETURNING id INTO v_tx_id;

  RETURN QUERY SELECT v_tx_id, v_post.reward::integer, v_balance;
END;
$function$;

REVOKE ALL ON FUNCTION public.refund_post_reward(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_post_reward(uuid, text) TO service_role;
