-- Coin rules.
--
-- 1. Only an active account spends pet coins. Every coin spend checks, under
--    the same profile row lock it spends under, that the account is active
--    (status NULL or 'active', and not soft-deleted), and refuses with
--    'account_inactive' otherwise. Coins never go below zero.
--      * spend_coins (device economy sync): now locks the profile row first,
--        and raises 'account_inactive' (nothing is recorded or deducted).
--        Its floor at zero stays: it records spends the pet already made
--        while offline, so a short balance is settled at 0, never negative.
--      * spend_pet_coins (new; /api/device/spend-coins): a strict spend,
--        refused ('insufficient') when the coins aren't there. Replaces the
--        route's read-then-write, which had no lock and no status check.
--      * pet_shop_buy, pet_revive: already locked and balance-checked; the
--        status check now also covers soft-deleted accounts, and the reason
--        is 'account_inactive' (the routes accept the old 'inactive' too).
--
-- 2. Fixing your own job doesn't create coins. Pet coins are earned 1:1 with
--    the sats of a fix reward. When the fixer is the job's poster (or the
--    account that funded it), the reward is their own escrow coming back:
--    pay_fix_reward still credits the sats, but no coins.
--
-- Signatures, grants and revokes are unchanged.

-- ---------------------------------------------------------------------------
-- 1a. spend_coins
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION spend_coins(
  p_spend_id VARCHAR(36),
  p_device_id UUID,
  p_user_id UUID,
  p_amount INTEGER,
  p_action VARCHAR(64),
  p_timestamp TIMESTAMPTZ
)
RETURNS TABLE (
  new_balance INTEGER,
  already_processed BOOLEAN,
  success BOOLEAN
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_row_count INTEGER;
  v_new_balance INTEGER;
  v_status TEXT;
  v_deleted_at TIMESTAMPTZ;
BEGIN
  -- Validate amount
  IF p_amount < 0 OR p_amount > 10000 THEN
    RETURN QUERY SELECT 0::INTEGER, FALSE, FALSE;
    RETURN;
  END IF;

  -- Serializes this account's coin changes; only an active account spends
  SELECT p.status, p.deleted_at INTO v_status, v_deleted_at
  FROM profiles p WHERE p.id = p_user_id FOR UPDATE;
  IF FOUND AND (COALESCE(v_status, 'active') <> 'active' OR v_deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'account_inactive' USING ERRCODE = 'P0001';
  END IF;

  -- Try to insert the spend record (idempotency check via UNIQUE constraint on spend_id + device_id)
  INSERT INTO pending_spends (spend_id, device_id, user_id, amount, action, timestamp)
  VALUES (p_spend_id, p_device_id, p_user_id, p_amount, p_action, p_timestamp)
  ON CONFLICT (spend_id, device_id) DO NOTHING;

  -- Check if we actually inserted (or if it was a duplicate)
  GET DIAGNOSTICS v_row_count = ROW_COUNT;

  IF v_row_count = 0 THEN
    -- Already processed - return current balance
    SELECT COALESCE(p.pet_coins, 0) INTO v_new_balance
    FROM profiles p
    WHERE p.id = p_user_id;

    RETURN QUERY SELECT COALESCE(v_new_balance, 0), TRUE, TRUE;
    RETURN;
  END IF;

  -- Deduct coins (never go below 0)
  UPDATE profiles p
  SET pet_coins = GREATEST(0, COALESCE(p.pet_coins, 0) - p_amount)
  WHERE p.id = p_user_id
  RETURNING p.pet_coins INTO v_new_balance;

  RETURN QUERY SELECT COALESCE(v_new_balance, 0), FALSE, TRUE;
END;
$$;

REVOKE ALL ON FUNCTION spend_coins(VARCHAR(36), UUID, UUID, INTEGER, VARCHAR(64), TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION spend_coins(VARCHAR(36), UUID, UUID, INTEGER, VARCHAR(64), TIMESTAMPTZ) TO service_role;

-- ---------------------------------------------------------------------------
-- 1b. spend_pet_coins: a strict, immediate spend (feed / heal / game)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.spend_pet_coins(
  p_user_id UUID,
  p_device_id UUID,
  p_amount INTEGER,
  p_action TEXT
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_coins INTEGER;
  v_status TEXT;
  v_deleted_at TIMESTAMPTZ;
  v_after INTEGER;
  v_rows INTEGER;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_request');
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 10000 THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_amount');
  END IF;

  -- Serializes this account's coin changes
  SELECT pet_coins, status, deleted_at INTO v_coins, v_status, v_deleted_at
  FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'no_profile');
  END IF;
  IF COALESCE(v_status, 'active') <> 'active' OR v_deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'account_inactive');
  END IF;

  v_coins := COALESCE(v_coins, 0);
  IF v_coins < p_amount THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'insufficient', 'coins', v_coins);
  END IF;

  UPDATE profiles SET pet_coins = pet_coins - p_amount, updated_at = NOW()
  WHERE id = p_user_id AND pet_coins >= p_amount;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RAISE EXCEPTION 'spend_pet_coins: coin update failed';
  END IF;
  -- The balance guard trigger silently keeps old values for callers it
  -- doesn't trust: make sure the coins really came off
  SELECT pet_coins INTO v_after FROM profiles WHERE id = p_user_id;
  IF v_after IS DISTINCT FROM v_coins - p_amount THEN
    RAISE EXCEPTION 'spend_pet_coins: coins did not change';
  END IF;

  -- Same history as the device sync's spends
  INSERT INTO pending_spends (spend_id, device_id, user_id, amount, action, timestamp)
  VALUES (gen_random_uuid()::text, p_device_id, p_user_id, p_amount,
          LEFT(COALESCE(NULLIF(BTRIM(p_action), ''), 'spend'), 64), NOW());

  RETURN jsonb_build_object('ok', TRUE, 'coins', v_after, 'spent', p_amount);
END;
$$;

REVOKE ALL ON FUNCTION public.spend_pet_coins(UUID, UUID, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.spend_pet_coins(UUID, UUID, INTEGER, TEXT) TO service_role;

-- ---------------------------------------------------------------------------
-- 1c. pet_shop_buy (as in 20261221020000; status check now covers
--     soft-deleted accounts, reason 'account_inactive')
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pet_shop_buy(
  p_user_id UUID,
  p_device_id UUID,
  p_item_id TEXT,
  p_price INTEGER,
  p_memo TEXT,
  p_client_purchase_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_coins INTEGER;
  v_status TEXT;
  v_deleted_at TIMESTAMPTZ;
  v_after INTEGER;
  v_existing pet_shop_purchases%ROWTYPE;
  v_rows INTEGER;
BEGIN
  IF p_user_id IS NULL OR p_item_id IS NULL OR p_client_purchase_id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_request');
  END IF;
  IF p_price IS NULL OR p_price <= 0 THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_price');
  END IF;

  -- Serializes this kid's purchases (and any other change to the row)
  SELECT pet_coins, status, deleted_at INTO v_coins, v_status, v_deleted_at
  FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'no_profile');
  END IF;
  IF COALESCE(v_status, 'active') <> 'active' OR v_deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'account_inactive');
  END IF;

  SELECT * INTO v_existing FROM pet_shop_purchases
  WHERE user_id = p_user_id AND client_purchase_id = p_client_purchase_id;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', TRUE, 'repeat', TRUE, 'item_id', v_existing.item_id, 'coins', v_coins);
  END IF;

  IF EXISTS (SELECT 1 FROM pet_shop_purchases WHERE user_id = p_user_id AND item_id = p_item_id) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'owned', 'coins', v_coins);
  END IF;

  IF COALESCE(v_coins, 0) < p_price THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'insufficient', 'coins', COALESCE(v_coins, 0));
  END IF;

  UPDATE profiles SET pet_coins = pet_coins - p_price, updated_at = NOW()
  WHERE id = p_user_id AND pet_coins >= p_price;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RAISE EXCEPTION 'pet_shop_buy: coin update failed';
  END IF;
  -- The balance guard trigger silently keeps old values for callers it
  -- doesn't trust: make sure the coins really came off
  SELECT pet_coins INTO v_after FROM profiles WHERE id = p_user_id;
  IF v_after IS DISTINCT FROM v_coins - p_price THEN
    RAISE EXCEPTION 'pet_shop_buy: coins did not change';
  END IF;

  INSERT INTO pet_shop_purchases (user_id, device_id, client_purchase_id, item_id, price)
  VALUES (p_user_id, p_device_id, p_client_purchase_id, p_item_id, p_price);

  INSERT INTO pet_outfits (user_id, item_id, updated_at)
  VALUES (p_user_id, p_item_id, NOW())
  ON CONFLICT (user_id) DO UPDATE SET item_id = EXCLUDED.item_id, updated_at = NOW();

  RETURN jsonb_build_object('ok', TRUE, 'repeat', FALSE, 'item_id', p_item_id, 'coins', v_coins - p_price);
END;
$$;

REVOKE ALL ON FUNCTION public.pet_shop_buy(UUID, UUID, TEXT, INTEGER, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pet_shop_buy(UUID, UUID, TEXT, INTEGER, TEXT, UUID) TO service_role;

-- ---------------------------------------------------------------------------
-- 1d. pet_revive (as in 20261222000000; same status change as pet_shop_buy)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pet_revive(
  p_user_id UUID,
  p_device_id UUID,
  p_client_revive_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  c_cost CONSTANT INTEGER := 100;
  v_coins INTEGER;
  v_status TEXT;
  v_deleted_at TIMESTAMPTZ;
  v_after INTEGER;
  v_rows INTEGER;
BEGIN
  IF p_user_id IS NULL OR p_client_revive_id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_request');
  END IF;

  -- Serializes this kid's coin changes
  SELECT pet_coins, status, deleted_at INTO v_coins, v_status, v_deleted_at
  FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'no_profile');
  END IF;
  IF COALESCE(v_status, 'active') <> 'active' OR v_deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'account_inactive');
  END IF;

  IF EXISTS (SELECT 1 FROM pet_revives WHERE user_id = p_user_id AND client_revive_id = p_client_revive_id) THEN
    RETURN jsonb_build_object('ok', TRUE, 'repeat', TRUE, 'coins', COALESCE(v_coins, 0), 'cost', c_cost);
  END IF;

  IF COALESCE(v_coins, 0) < c_cost THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'insufficient', 'coins', COALESCE(v_coins, 0), 'cost', c_cost);
  END IF;

  UPDATE profiles SET pet_coins = pet_coins - c_cost, updated_at = NOW()
  WHERE id = p_user_id AND pet_coins >= c_cost;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RAISE EXCEPTION 'pet_revive: coin update failed';
  END IF;
  -- The balance guard trigger silently keeps old values for callers it
  -- doesn't trust: make sure the coins really came off
  SELECT pet_coins INTO v_after FROM profiles WHERE id = p_user_id;
  IF v_after IS DISTINCT FROM v_coins - c_cost THEN
    RAISE EXCEPTION 'pet_revive: coins did not change';
  END IF;

  INSERT INTO pet_revives (user_id, device_id, client_revive_id, cost)
  VALUES (p_user_id, p_device_id, p_client_revive_id, c_cost);

  RETURN jsonb_build_object('ok', TRUE, 'repeat', FALSE, 'coins', v_coins - c_cost, 'cost', c_cost);
END;
$$;

REVOKE ALL ON FUNCTION public.pet_revive(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pet_revive(UUID, UUID, UUID) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. pay_fix_reward (as in 20261222020000; no coins for your own job)
-- ---------------------------------------------------------------------------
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
  v_poster UUID;
  v_funding_tx UUID;
  v_funder UUID;
  v_coins INTEGER;
  v_tx_id UUID;
  v_balance INTEGER;
BEGIN
  SELECT p.reward, p.reward_paid_at, p.anonymous_reward_paid_at, p.anonymous_reward_payment_lock::text, p.deleted_at,
         p.user_id, p.funding_transaction_id
    INTO v_reward, v_paid_at, v_anon_paid_at, v_lock, v_deleted_at, v_poster, v_funding_tx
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

  -- Coins are earned with sats from someone else. A fixer paid their own
  -- escrow back (they posted or funded the job) gets the sats, no coins.
  IF v_funding_tx IS NOT NULL THEN
    SELECT t.user_id INTO v_funder FROM transactions t WHERE t.id = v_funding_tx;
  END IF;
  v_coins := CASE
    WHEN p_fixer_id = v_poster OR p_fixer_id = v_funder THEN 0
    ELSE v_reward
  END;

  UPDATE profiles
  SET balance = COALESCE(balance, 0) + v_reward,
      pet_coins = COALESCE(pet_coins, 0) + v_coins,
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
