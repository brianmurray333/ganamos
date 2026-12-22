-- Removing a kid deletes the kid's account (a soft delete).
--
-- Before, "remove" in the family only marked the kid's family row declined:
-- the kid stayed the parent's connected account (on the parent's profile, with
-- their pet, sats and jobs) but vanished from everyone else's family view.
--
-- Who: only the parent who created the kid's account, i.e. the one holding
-- the kid's direct link (connected_accounts.via_family IS NULL; the only
-- writer of those is the app's child-account route). A parent linked to the
-- kid only through a family (via_family set), another family's parent, an
-- adult, or a kid can never do it. And only an app-created managed kid
-- account (@ganamos.app, no login of its own) is ever deleted: an account
-- with its own login is never deleted this way and its sats never move.
--
-- The app (lib/remove-kid.ts) first asks remove_kid_account to check, under
-- the row locks (p_check_only), then cancels and refunds the kid's own open
-- posts and jobs sent only to them (the audited post refund path), then runs
-- remove_kid_account for real, which repeats every check under the locks:
--   * a job in a group that was assigned to the kid is unassigned: it stays
--     posted, with its reward, for the rest of the group
--   * the kid's pets are removed (the app then records them as unpaired, so a
--     pet resets to its setup screen and can be paired to someone else);
--     first, since that ends any game room a pet is in and refunds its bets
--   * the kid's sats move to the removing parent (a transactions row each way)
--   * the kid's account is soft-deleted (status 'deleted', deleted_by parent)
--     and recorded in removed_kids, which only this function writes
--   * every parent's link to the kid goes (connected_accounts), and the kid's
--     family rows, so no family adds them back
--
-- Refused while money is moving for the kid: a withdrawal not yet finished, a
-- fix of theirs waiting for review, a fixed job of theirs whose reward hasn't
-- been paid yet (within the last day), or a post of theirs still open (the
-- app cancels those first). A repeat by the same parent returns the first
-- result without moving anything again.
--
-- Sats that reach a removed kid afterwards anyway (a reward paid, a post
-- refunded, a deposit credited, a game bet refunded just after the removal)
-- are handed on to the parent who removed them, in the same transaction
-- (_sweep_removed_kid, called by every function that credits a balance:
-- pay_fix_reward, refund_post_reward, credit_deposit, _game_room_credit), so
-- they never sit in a deleted account. Transfers to a removed account are
-- refused (atomic_transfer). Failed withdrawals credit nothing back (the
-- balance is only taken when a payment succeeds), and removal waits for any
-- withdrawal in flight.
--
-- Locks: every credit takes the kid's row lock before it reads or writes the
-- balance, and the hand-on runs under that same lock, so a credit can't
-- land between the hand-on's read and its write. remove_kid_account takes
-- posts before profiles (as pay_fix_reward and refund_post_reward do) and
-- profiles lowest id first (as atomic_transfer does). Two paths can still
-- take locks in another order: the hand-on (the kid's row is held when the
-- parent's is locked) and removing a pet that's in a game room (the room's
-- other players). Postgres then aborts one of the transactions as a
-- deadlock: the whole transaction rolls back, nothing moves, and the app asks
-- to try again. All of these are safe to retry.
--
-- Server-only: granted to service_role, called by the app after it has
-- checked the signed-in parent; the parent check is repeated here.

-- Who removed which kid: written only by remove_kid_account (nobody else can
-- write it: RLS on with no policies, no grants), so the hand-on of late sats
-- can't be pointed at anyone by a user editing their own profile.
CREATE TABLE IF NOT EXISTS public.removed_kids (
  kid_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  parent_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  removed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.removed_kids ENABLE ROW LEVEL SECURITY;
-- Not even the service role writes it directly (only remove_kid_account,
-- which runs as the table's owner)
REVOKE ALL ON TABLE public.removed_kids FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.removed_kids FROM service_role;

-- And independent of grants (which can be re-granted wholesale): any write
-- is refused unless it runs as the table's owner, the role the SECURITY
-- DEFINER functions run as. Not SECURITY DEFINER itself, so current_user is
-- the caller's role. (Foreign-key cascades run as the owner too.)
CREATE OR REPLACE FUNCTION public._removed_kids_owner_only()
RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user <> (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'public.removed_kids'::regclass) THEN
    RAISE EXCEPTION 'removed_kids is written only by remove_kid_account' USING ERRCODE = '42501';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
DROP TRIGGER IF EXISTS removed_kids_owner_only ON public.removed_kids;
CREATE TRIGGER removed_kids_owner_only
  BEFORE INSERT OR UPDATE OR DELETE ON public.removed_kids
  FOR EACH ROW EXECUTE FUNCTION public._removed_kids_owner_only();
DROP TRIGGER IF EXISTS removed_kids_owner_only_truncate ON public.removed_kids;
CREATE TRIGGER removed_kids_owner_only_truncate
  BEFORE TRUNCATE ON public.removed_kids
  FOR EACH STATEMENT EXECUTE FUNCTION public._removed_kids_owner_only();

-- A user may update their own profile row, but not its status or its
-- deleted_at / deleted_by: only the service role changes those.
CREATE OR REPLACE FUNCTION public.prevent_status_self_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO public, pg_temp
AS $function$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status
     OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
     OR OLD.deleted_by IS DISTINCT FROM NEW.deleted_by THEN
    IF NULLIF(current_setting('request.jwt.claims', true), '')::json->>'role' = 'service_role' THEN
      RETURN NEW;
    END IF;
    NEW.status := OLD.status;
    NEW.deleted_at := OLD.deleted_at;
    NEW.deleted_by := OLD.deleted_by;
  END IF;
  RETURN NEW;
END;
$function$;

-- Hands a removed kid's sats on to the parent who removed them. Called by the
-- functions below right after they credit someone, inside their transaction.
-- Does nothing for an account not in removed_kids, or when the removing
-- parent isn't active (the sats then stay put, as before).
CREATE OR REPLACE FUNCTION public._sweep_removed_kid(p_kid_id UUID)
RETURNS BIGINT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_parent_id UUID;
  v_kid RECORD;
  v_parent RECORD;
  v_amount BIGINT;
  v_after BIGINT;
  v_rows INTEGER;
  v_now TIMESTAMPTZ := NOW();
  v_kid_name TEXT;
  v_parent_tx UUID := gen_random_uuid();
BEGIN
  -- The kid's row first (the caller holds it already), then the marker,
  -- which remove_kid_account writes under that same lock
  SELECT status, balance, name, username INTO v_kid FROM profiles WHERE id = p_kid_id FOR UPDATE;
  SELECT parent_id INTO v_parent_id FROM removed_kids WHERE kid_id = p_kid_id;
  IF v_parent_id IS NULL THEN
    RETURN 0;
  END IF;
  SELECT id, status, balance INTO v_parent FROM profiles WHERE id = v_parent_id FOR UPDATE;
  IF v_parent.id IS NULL OR COALESCE(v_parent.status, 'active') <> 'active' THEN
    RETURN 0;
  END IF;
  v_amount := COALESCE(v_kid.balance, 0);
  IF v_amount <= 0 THEN
    RETURN 0;
  END IF;
  v_kid_name := COALESCE(NULLIF(SPLIT_PART(TRIM(COALESCE(v_kid.name, '')), ' ', 1), ''), v_kid.username, 'your kid');

  UPDATE profiles SET balance = balance - v_amount, updated_at = v_now
  WHERE id = p_kid_id AND balance = v_amount;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 OR (SELECT balance FROM profiles WHERE id = p_kid_id) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION '_sweep_removed_kid: kid balance did not change';
  END IF;
  UPDATE profiles SET balance = COALESCE(balance, 0) + v_amount, updated_at = v_now
  WHERE id = v_parent_id
  RETURNING balance INTO v_after;
  IF v_after IS DISTINCT FROM COALESCE(v_parent.balance, 0) + v_amount THEN
    RAISE EXCEPTION '_sweep_removed_kid: parent balance did not change';
  END IF;

  INSERT INTO transactions (user_id, type, amount, status, memo, created_at, updated_at)
  VALUES (p_kid_id, 'internal', -v_amount, 'completed', 'Sats moved to the parent who removed this account', v_now, v_now);
  INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
  VALUES (v_parent_tx, v_parent_id, 'internal', v_amount, 'completed', v_kid_name || '''s sats (account removed)', v_now, v_now);
  INSERT INTO activities (id, user_id, type, related_id, related_table, timestamp, metadata)
  VALUES (gen_random_uuid(), v_parent_id, 'internal', v_parent_tx, 'transactions', v_now,
          jsonb_build_object('amount', v_amount, 'memo', v_kid_name || '''s sats (account removed)',
                             'from_user_id', p_kid_id, 'from_name', v_kid_name));
  RETURN v_amount;
END;
$$;

REVOKE ALL ON FUNCTION public._sweep_removed_kid(UUID) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.remove_kid_account(
  p_parent_id UUID,
  p_kid_id UUID,
  p_check_only BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_kid RECORD;
  v_parent RECORD;
  v_amount BIGINT;
  v_balance BIGINT;
  v_parent_balance BIGINT;
  v_after BIGINT;
  v_rows INTEGER;
  v_now TIMESTAMPTZ := NOW();
  v_kid_name TEXT;
  v_parent_name TEXT;
  v_kid_tx UUID := gen_random_uuid();
  v_parent_tx UUID := gen_random_uuid();
  v_devices UUID[];
  v_removed_by UUID;
BEGIN
  IF p_parent_id IS NULL OR p_kid_id IS NULL OR p_parent_id = p_kid_id THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_request');
  END IF;

  -- Posts first (pay_fix_reward and refund_post_reward lock a post, then a
  -- profile), then both profiles lowest id first (as atomic_transfer does):
  -- serializes this kid's money with withdrawals, transfers, payouts, refunds
  IF NOT p_check_only THEN
    PERFORM 1 FROM posts
    WHERE deleted_at IS NULL
      AND (user_id = p_kid_id OR assigned_to = p_kid_id OR fixed_by = p_kid_id
           OR submitted_fix_by_id = p_kid_id::text)
    ORDER BY id FOR UPDATE;
  END IF;
  PERFORM 1 FROM profiles WHERE id IN (p_kid_id, p_parent_id) ORDER BY id FOR UPDATE;

  SELECT id, email, status, balance, name, username
    INTO v_kid FROM profiles WHERE id = p_kid_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;
  v_kid_name := COALESCE(NULLIF(SPLIT_PART(TRIM(COALESCE(v_kid.name, '')), ' ', 1), ''), v_kid.username, 'your kid');

  -- Already removed: the same parent's retry gets the first result back
  SELECT parent_id INTO v_removed_by FROM removed_kids WHERE kid_id = p_kid_id;
  IF v_removed_by IS NOT NULL OR v_kid.status = 'deleted' THEN
    IF v_removed_by = p_parent_id THEN
      RETURN jsonb_build_object('ok', TRUE, 'repeat', TRUE, 'moved', 0, 'device_ids', '[]'::jsonb, 'kid_name', v_kid_name);
    END IF;
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;

  SELECT id, email, status, name, balance INTO v_parent FROM profiles WHERE id = p_parent_id;
  IF NOT FOUND OR COALESCE(v_parent.status, 'active') <> 'active'
     OR LOWER(COALESCE(v_parent.email, '')) LIKE '%@ganamos.app' THEN
    -- A kid account can't remove anyone
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_allowed');
  END IF;
  v_parent_name := COALESCE(NULLIF(SPLIT_PART(TRIM(COALESCE(v_parent.name, '')), ' ', 1), ''), 'your parent');

  -- Only the parent who created the kid's account: their direct link (a
  -- family's links have via_family set and never count)
  IF NOT EXISTS (
    SELECT 1 FROM connected_accounts
    WHERE primary_user_id = p_parent_id AND connected_user_id = p_kid_id AND via_family IS NULL
  ) THEN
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
    WHERE deleted_at IS NULL AND COALESCE(under_review, FALSE)
      AND (submitted_fix_by_id = p_kid_id::text OR assigned_to = p_kid_id OR user_id = p_kid_id)
  ) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'fix_in_review');
  END IF;
  -- A job they've just been approved for, its reward not paid yet (the
  -- approval and the payout are two steps). Older unpaid ones are old
  -- records, not a payout in progress.
  IF EXISTS (
    SELECT 1 FROM posts
    WHERE deleted_at IS NULL AND COALESCE(fixed, FALSE) AND fixed_by = p_kid_id
      AND reward_paid_at IS NULL AND anonymous_reward_paid_at IS NULL
      AND COALESCE(reward, 0) > 0
      AND COALESCE(fixed_at, v_now) > v_now - INTERVAL '1 day'
  ) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'reward_pending');
  END IF;

  -- The app's check: all clear, it may now cancel the posts below
  IF p_check_only THEN
    RETURN jsonb_build_object('ok', TRUE, 'check', TRUE, 'kid_name', v_kid_name);
  END IF;

  -- Their own open posts, and jobs sent only to them (no group: nobody else
  -- can see or take one), are cancelled and refunded by the app first
  IF EXISTS (
    SELECT 1 FROM posts
    WHERE deleted_at IS NULL AND NOT COALESCE(fixed, FALSE)
      AND (user_id = p_kid_id OR (assigned_to = p_kid_id AND group_id IS NULL))
  ) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'open_jobs');
  END IF;

  -- A group job assigned to them stays posted, for the rest of the group
  UPDATE posts SET assigned_to = NULL
  WHERE assigned_to = p_kid_id AND group_id IS NOT NULL
    AND deleted_at IS NULL AND NOT COALESCE(fixed, FALSE);

  -- Their pets first: removing one ends any game room it's in, which refunds
  -- the bets (to the kid too), so the balance is read after that. Each pet
  -- goes back to its setup screen.
  WITH gone AS (DELETE FROM devices WHERE user_id = p_kid_id RETURNING id)
  SELECT COALESCE(ARRAY_AGG(id), '{}') INTO v_devices FROM gone;

  -- The kid's sats go to the removing parent
  SELECT balance INTO v_balance FROM profiles WHERE id = p_kid_id;
  SELECT balance INTO v_parent_balance FROM profiles WHERE id = p_parent_id;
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
    IF v_after IS DISTINCT FROM COALESCE(v_parent_balance, 0) + v_amount THEN
      RAISE EXCEPTION 'remove_kid_account: parent balance did not change';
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
  -- From here on, sats that reach the kid go on to this parent
  INSERT INTO removed_kids (kid_id, parent_id, removed_at) VALUES (p_kid_id, p_parent_id, v_now);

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

REVOKE ALL ON FUNCTION public.remove_kid_account(UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.remove_kid_account(UUID, UUID, BOOLEAN) TO service_role;


-- A refund for a removed kid's post reaches the parent who removed them.
-- Unchanged otherwise (once-only, refuses a paid or in-flight reward): the
-- owner is credited as before, then a removed kid's sats are handed on.
CREATE OR REPLACE FUNCTION public.refund_post_reward(p_post_id uuid, p_memo text)
 RETURNS TABLE(transaction_id uuid, amount integer, new_balance integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO public, pg_temp
AS $function$
DECLARE
  v_post RECORD;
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

  PERFORM set_config('ganamos.payout_update', 'on', true);
  UPDATE posts SET reward_refunded_at = NOW() WHERE id = p_post_id;
  PERFORM set_config('ganamos.payout_update', 'off', true);

  UPDATE profiles
  SET balance = COALESCE(balance, 0) + v_post.reward, updated_at = NOW()
  WHERE id = v_post.user_id
  RETURNING balance INTO v_balance;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'owner_not_found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO transactions (user_id, type, amount, status, memo)
  VALUES (v_post.user_id, 'internal', v_post.reward, 'completed', p_memo)
  RETURNING id INTO v_tx_id;

  -- A removed kid's refund goes on to the parent who removed them
  IF public._sweep_removed_kid(v_post.user_id) > 0 THEN
    SELECT balance INTO v_balance FROM profiles WHERE id = v_post.user_id;
  END IF;

  RETURN QUERY SELECT v_tx_id, v_post.reward::integer, v_balance;
END;
$function$;

REVOKE ALL ON FUNCTION public.refund_post_reward(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_post_reward(uuid, text) TO service_role;

-- A reward paid to a kid who was removed meanwhile (approval and payout are
-- two steps) reaches the parent who removed them. Unchanged otherwise.
CREATE OR REPLACE FUNCTION public.pay_fix_reward(p_post_id uuid, p_fixer_id uuid, p_memo text)
 RETURNS TABLE(transaction_id uuid, amount integer, new_balance integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO public, pg_temp
AS $function$
DECLARE
  v_reward INTEGER;
  v_paid_at TIMESTAMPTZ;
  v_anon_paid_at TIMESTAMPTZ;
  v_lock TEXT;
  v_deleted_at TIMESTAMPTZ;
  v_tx_id UUID;
  v_balance INTEGER;
BEGIN
  SELECT p.reward, p.reward_paid_at, p.anonymous_reward_paid_at, p.anonymous_reward_payment_lock::text, p.deleted_at
    INTO v_reward, v_paid_at, v_anon_paid_at, v_lock, v_deleted_at
  FROM posts p
  WHERE p.id = p_post_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'post_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'post_deleted' USING ERRCODE = 'P0001';
  END IF;
  IF v_paid_at IS NOT NULL OR v_anon_paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'reward_already_paid' USING ERRCODE = 'P0001';
  END IF;
  IF v_lock IS NOT NULL THEN
    RAISE EXCEPTION 'reward_payout_in_progress' USING ERRCODE = 'P0001';
  END IF;
  IF v_reward IS NULL OR v_reward <= 0 THEN
    RAISE EXCEPTION 'no_reward' USING ERRCODE = 'P0001';
  END IF;

  UPDATE profiles
  SET balance = COALESCE(balance, 0) + v_reward,
      pet_coins = COALESCE(pet_coins, 0) + v_reward,
      fixed_issues_count = COALESCE(fixed_issues_count, 0) + 1,
      updated_at = NOW()
  WHERE id = p_fixer_id
  RETURNING balance INTO v_balance;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'fixer_not_found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM set_config('ganamos.payout_update', 'on', true);
  UPDATE posts
  SET reward_paid_at = NOW(), reward_paid_to = p_fixer_id
  WHERE id = p_post_id;
  PERFORM set_config('ganamos.payout_update', 'off', true);

  IF (SELECT reward_paid_at FROM posts WHERE id = p_post_id) IS NULL THEN
    RAISE EXCEPTION 'payout_marker_not_set';
  END IF;

  INSERT INTO transactions (user_id, type, amount, status, memo)
  VALUES (p_fixer_id, 'internal', v_reward, 'completed', p_memo)
  RETURNING id INTO v_tx_id;

  -- A removed kid's reward goes on to the parent who removed them
  IF public._sweep_removed_kid(p_fixer_id) > 0 THEN
    SELECT balance INTO v_balance FROM profiles WHERE id = p_fixer_id;
  END IF;

  RETURN QUERY SELECT v_tx_id, v_reward, v_balance;
END;
$function$;

REVOKE ALL ON FUNCTION public.pay_fix_reward(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pay_fix_reward(uuid, uuid, text) TO service_role;

-- Deposits: the owner's row is locked first, so a deposit and a removal (or
-- a hand-on) can't interleave. An owner that isn't active is refused (the
-- deposit stays pending), unless it's a removed kid: then it's credited and
-- handed on to the parent who removed them, under the same lock.
CREATE OR REPLACE FUNCTION public.credit_deposit(p_transaction_id uuid, p_user_id uuid, p_amount integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO public, pg_temp
AS $function$
DECLARE
  v_balance INTEGER;
  v_owner RECORD;
BEGIN
  IF p_amount IS NULL OR p_amount < 0 THEN
    RAISE EXCEPTION 'invalid_amount' USING ERRCODE = 'P0001';
  END IF;

  SELECT status, deleted_at INTO v_owner FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF (COALESCE(v_owner.status, 'active') <> 'active' OR v_owner.deleted_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM removed_kids WHERE kid_id = p_user_id) THEN
    RAISE EXCEPTION 'profile_not_active' USING ERRCODE = 'P0001';
  END IF;

  UPDATE transactions
  SET status = 'completed', amount = p_amount, updated_at = NOW()
  WHERE id = p_transaction_id
    AND user_id = p_user_id
    AND type = 'deposit'
    AND status = 'pending';

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  UPDATE profiles
  SET balance = COALESCE(balance, 0) + p_amount,
      updated_at = NOW()
  WHERE id = p_user_id
  RETURNING balance INTO v_balance;

  IF NOT FOUND THEN
    -- Roll back the status change so the deposit stays retryable.
    RAISE EXCEPTION 'profile_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF public._sweep_removed_kid(p_user_id) > 0 THEN
    SELECT balance INTO v_balance FROM profiles WHERE id = p_user_id;
  END IF;

  RETURN v_balance;
END;
$function$;

REVOKE ALL ON FUNCTION public.credit_deposit(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_deposit(uuid, uuid, integer) TO service_role;

-- Transfers: a removed (deleted) account can't receive sats. Otherwise
-- unchanged. (The wallet transfer route checks too.)
CREATE OR REPLACE FUNCTION public.atomic_transfer(p_sender_id uuid, p_receiver_id uuid, p_amount integer, p_sender_tx_id uuid, p_receiver_tx_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO public, pg_temp
AS $function$
DECLARE
  v_sender_balance INTEGER;
  v_receiver_balance INTEGER;
  v_sender_pet_coins INTEGER;
  v_receiver_pet_coins INTEGER;
  v_sender_pending BIGINT;
  v_sender_new_balance INTEGER;
  v_receiver_new_balance INTEGER;
  v_updated_rows INTEGER;
BEGIN
  IF p_sender_id = p_receiver_id THEN
    RETURN json_build_object('success', false, 'error', 'Cannot transfer to yourself');
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN json_build_object('success', false, 'error', 'Transfer amount must be positive');
  END IF;

  IF p_sender_id < p_receiver_id THEN
    SELECT balance, pet_coins INTO v_sender_balance, v_sender_pet_coins
    FROM profiles WHERE id = p_sender_id FOR UPDATE;
    SELECT balance, pet_coins INTO v_receiver_balance, v_receiver_pet_coins
    FROM profiles WHERE id = p_receiver_id FOR UPDATE;
  ELSE
    SELECT balance, pet_coins INTO v_receiver_balance, v_receiver_pet_coins
    FROM profiles WHERE id = p_receiver_id FOR UPDATE;
    SELECT balance, pet_coins INTO v_sender_balance, v_sender_pet_coins
    FROM profiles WHERE id = p_sender_id FOR UPDATE;
  END IF;

  IF v_sender_balance IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Sender profile not found');
  END IF;
  IF v_receiver_balance IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Receiver profile not found');
  END IF;

  -- A removed (deleted) account can't receive sats. (It may still send what
  -- it has left back to its parent: the wallet transfer route allows only that.)
  IF (SELECT status FROM profiles WHERE id = p_receiver_id) = 'deleted' THEN
    RETURN json_build_object('success', false, 'error', 'Receiver profile not found');
  END IF;

  -- Sats reserved by pending withdrawals are not spendable.
  SELECT COALESCE(SUM(amount), 0) INTO v_sender_pending
  FROM transactions
  WHERE user_id = p_sender_id
    AND type = 'withdrawal'
    AND status IN ('pending', 'pending_approval');

  IF v_sender_balance - v_sender_pending < p_amount THEN
    RETURN json_build_object(
      'success', false,
      'error', 'Insufficient balance',
      'current_balance', v_sender_balance - v_sender_pending,
      'requested_amount', p_amount
    );
  END IF;

  v_sender_new_balance := v_sender_balance - p_amount;
  v_receiver_new_balance := v_receiver_balance + p_amount;

  UPDATE profiles
  SET balance = v_sender_new_balance,
      pet_coins = COALESCE(v_sender_pet_coins, 0) - p_amount,
      updated_at = NOW()
  WHERE id = p_sender_id AND balance >= p_amount;

  GET DIAGNOSTICS v_updated_rows = ROW_COUNT;
  IF v_updated_rows = 0 THEN
    RETURN json_build_object('success', false, 'error', 'Sender balance update failed - concurrent modification detected');
  END IF;

  UPDATE profiles
  SET balance = v_receiver_new_balance,
      pet_coins = COALESCE(v_receiver_pet_coins, 0) + p_amount,
      updated_at = NOW()
  WHERE id = p_receiver_id;

  GET DIAGNOSTICS v_updated_rows = ROW_COUNT;
  IF v_updated_rows = 0 THEN
    RAISE EXCEPTION 'Receiver balance update failed';
  END IF;

  -- The two ledger rows must be this transfer's own pending rows.
  UPDATE transactions
  SET status = 'completed', updated_at = NOW()
  WHERE status = 'pending'
    AND type = 'internal'
    AND ((id = p_sender_tx_id AND user_id = p_sender_id AND amount = -p_amount)
      OR (id = p_receiver_tx_id AND user_id = p_receiver_id AND amount = p_amount));

  GET DIAGNOSTICS v_updated_rows = ROW_COUNT;
  IF v_updated_rows != 2 THEN
    RAISE EXCEPTION 'Transaction update failed - expected 2 updates, got %', v_updated_rows;
  END IF;

  RETURN json_build_object(
    'success', true,
    'sender_new_balance', v_sender_new_balance,
    'receiver_new_balance', v_receiver_new_balance,
    'sender_tx_id', p_sender_tx_id,
    'receiver_tx_id', p_receiver_tx_id
  );
EXCEPTION
  WHEN OTHERS THEN
    RETURN json_build_object('success', false, 'error', 'Database error: ' || SQLERRM);
END;
$function$;

REVOKE ALL ON FUNCTION public.atomic_transfer(uuid, uuid, integer, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_transfer(uuid, uuid, integer, uuid, uuid) TO service_role;

-- Game room payouts and refunds: a removed kid's go on to the parent who
-- removed them. (Removing a kid ends their pets' rooms before the kid is
-- marked removed, so those refunds land in the balance that's moved.)
CREATE OR REPLACE FUNCTION public._game_room_credit(p_user uuid, p_amount integer, p_memo text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO public, pg_temp
AS $function$
DECLARE
  v_tx UUID := gen_random_uuid();
  v_rows INTEGER;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  UPDATE profiles SET balance = balance + p_amount, updated_at = now() WHERE id = p_user;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'profile_not_found';
  END IF;
  INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
  VALUES (v_tx, p_user, 'internal', p_amount, 'completed', p_memo, now(), now());
  PERFORM public._sweep_removed_kid(p_user);
  RETURN v_tx;
END; $function$;

-- _sweep_removed_kid has no grants: its callers (SECURITY DEFINER) reach it
-- as their owner. They must all share its owner, or every payment through
-- them would fail; stop here instead.
DO $$
DECLARE
  v_owner OID;
  v_bad TEXT;
BEGIN
  SELECT proowner INTO v_owner FROM pg_proc WHERE oid = 'public._sweep_removed_kid(uuid)'::regprocedure;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
  FROM pg_proc p
  WHERE p.oid IN (
    'public.pay_fix_reward(uuid, uuid, text)'::regprocedure,
    'public.refund_post_reward(uuid, text)'::regprocedure,
    'public.credit_deposit(uuid, uuid, integer)'::regprocedure,
    'public._game_room_credit(uuid, integer, text)'::regprocedure,
    'public.remove_kid_account(uuid, uuid, boolean)'::regprocedure
  ) AND (p.proowner <> v_owner OR NOT p.prosecdef);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'remove_kid_account migration: % must be SECURITY DEFINER and owned by %, the owner of _sweep_removed_kid',
      v_bad, pg_get_userbyid(v_owner);
  END IF;
END $$;
