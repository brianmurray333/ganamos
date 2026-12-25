-- =============================================================================
-- Pet coins follow sats, but never more than the sender has
-- =============================================================================
-- When a user sends N sats to another user, the pet coins move with them:
--   * the sender loses min(N, sender's coins), so the sender never goes below 0;
--   * the receiver gains exactly that same number, so coins can't be created by
--     sending sats back and forth between accounts.
-- Before this, the sender's coins dropped by N with no floor (going negative)
-- and the receiver gained N.
--
-- Changed (latest definitions, same signatures; only the coin amounts change,
-- the sats and everything else stay as they were):
--   * atomic_transfer           (/api/wallet/transfer: the app's transfer path)
--   * transfer_sats_to_username (legacy, service_role only, unused by the app)
--   * family_transfer_sats      (legacy, service_role only, unused by the app)
-- Each returns one more field, coins_moved.
--
-- The coins to move are read under the row locks each function already takes,
-- in the same order as before: atomic_transfer locks both profiles lowest id
-- first; the legacy functions lock the sender, then the receiver.
--
-- Not changed: job payouts (pay_fix_reward), deposits and referral rewards
-- mint coins on purpose; spends (spend_coins, spend_pet_coins, pet_shop_buy,
-- pet_revive) already never go below 0; game-room bets move sats only.
-- =============================================================================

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
  v_coins_moved INTEGER;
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

  -- Pet coins follow the sats, but only as many as the sender has: the
  -- sender never goes below 0 and the receiver gets exactly what left the
  -- sender (no coins are created). Both rows are locked above.
  v_coins_moved := LEAST(p_amount, GREATEST(COALESCE(v_sender_pet_coins, 0), 0));

  UPDATE profiles
  SET balance = v_sender_new_balance,
      pet_coins = COALESCE(v_sender_pet_coins, 0) - v_coins_moved,
      updated_at = NOW()
  WHERE id = p_sender_id AND balance >= p_amount;

  GET DIAGNOSTICS v_updated_rows = ROW_COUNT;
  IF v_updated_rows = 0 THEN
    RETURN json_build_object('success', false, 'error', 'Sender balance update failed - concurrent modification detected');
  END IF;

  UPDATE profiles
  SET balance = v_receiver_new_balance,
      pet_coins = COALESCE(v_receiver_pet_coins, 0) + v_coins_moved,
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
    'receiver_tx_id', p_receiver_tx_id,
    'coins_moved', v_coins_moved
  );
EXCEPTION
  WHEN OTHERS THEN
    RETURN json_build_object('success', false, 'error', 'Database error: ' || SQLERRM);
END;
$function$;

REVOKE ALL ON FUNCTION public.atomic_transfer(uuid, uuid, integer, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_transfer(uuid, uuid, integer, uuid, uuid) TO service_role;


CREATE OR REPLACE FUNCTION transfer_sats_to_username(
  p_from_user_id UUID,
  p_to_username TEXT,
  p_amount INTEGER,
  p_memo TEXT DEFAULT NULL
) RETURNS JSON AS $$
DECLARE
  v_sender_balance INTEGER;
  v_receiver_balance INTEGER;
  v_receiver_id UUID;
  v_sender_tx_id UUID;
  v_receiver_tx_id UUID;
  v_sender_name TEXT;
  v_receiver_name TEXT;
  v_sender_activity_id UUID;
  v_receiver_activity_id UUID;
  v_coins_moved INTEGER;
  v_calculated_balance BIGINT;
BEGIN
  -- Debug logging
  RAISE NOTICE 'transfer_sats_to_username called with: auth.uid()=%, p_from_user_id=%, p_to_username=%', auth.uid(), p_from_user_id, p_to_username;
  
  -- Verify the calling user is authorized to make this transfer
  -- Allow if it's their own account OR if they're the primary user of a connected account
  IF auth.uid() != p_from_user_id AND NOT EXISTS (
    SELECT 1 FROM connected_accounts 
    WHERE primary_user_id = auth.uid() 
    AND connected_user_id = p_from_user_id
  ) THEN
    RAISE EXCEPTION 'Unauthorized: You can only transfer from your own account or connected accounts';
  END IF;

  -- Find the receiver by username
  SELECT id, balance, name INTO v_receiver_id, v_receiver_balance, v_receiver_name
  FROM profiles 
  WHERE username = p_to_username;

  IF v_receiver_id IS NULL THEN
    RAISE EXCEPTION 'User not found: No user with username "%"', p_to_username;
  END IF;

  -- Prevent self-transfers
  IF v_receiver_id = p_from_user_id THEN
    RAISE EXCEPTION 'Cannot transfer to yourself';
  END IF;

  -- Get sender balance and name
  SELECT balance, name INTO v_sender_balance, v_sender_name
  FROM profiles 
  WHERE id = p_from_user_id;

  -- Check sufficient balance
  IF v_sender_balance < p_amount THEN
    RAISE EXCEPTION 'Insufficient balance';
  END IF;

  -- ==========================================================================
  -- SECURITY: Reconciliation check - verify stored balance matches transactions
  -- ==========================================================================
  SELECT COALESCE(SUM(
    CASE 
      WHEN type = 'deposit' AND status = 'completed' THEN amount
      WHEN type = 'withdrawal' AND status = 'completed' THEN -amount
      WHEN type = 'internal' AND status = 'completed' THEN amount
      ELSE 0
    END
  ), 0)
  INTO v_calculated_balance
  FROM transactions
  WHERE user_id = p_from_user_id;

  IF v_sender_balance != v_calculated_balance THEN
    RAISE EXCEPTION 'SECURITY: Balance reconciliation failed. Stored: %, Calculated: %, Discrepancy: %', 
      v_sender_balance, v_calculated_balance, (v_sender_balance - v_calculated_balance);
  END IF;
  -- ==========================================================================

  -- Create transaction IDs
  v_sender_tx_id := gen_random_uuid();
  v_receiver_tx_id := gen_random_uuid();
  v_sender_activity_id := gen_random_uuid();
  v_receiver_activity_id := gen_random_uuid();

  -- Create sender transaction (negative amount)
  INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
  VALUES (v_sender_tx_id, p_from_user_id, 'internal', -p_amount, 'completed', 
          COALESCE(p_memo, 'Transfer to ' || v_receiver_name), NOW(), NOW());

  -- Create receiver transaction (positive amount)
  INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
  VALUES (v_receiver_tx_id, v_receiver_id, 'internal', p_amount, 'completed',
          COALESCE(p_memo, 'Transfer from ' || v_sender_name), NOW(), NOW());

  -- Create sender activity
  INSERT INTO activities (id, user_id, type, related_id, related_table, timestamp, metadata)
  VALUES (v_sender_activity_id, p_from_user_id, 'internal', v_sender_tx_id, 'transactions', NOW(),
          json_build_object('amount', -p_amount, 'memo', COALESCE(p_memo, 'Transfer to ' || v_receiver_name), 
                          'to_user_id', v_receiver_id, 'to_name', v_receiver_name));

  -- Create receiver activity
  INSERT INTO activities (id, user_id, type, related_id, related_table, timestamp, metadata)
  VALUES (v_receiver_activity_id, v_receiver_id, 'internal', v_receiver_tx_id, 'transactions', NOW(),
          json_build_object('amount', p_amount, 'memo', COALESCE(p_memo, 'Transfer from ' || v_sender_name),
                          'from_user_id', p_from_user_id, 'from_name', v_sender_name));

  -- Pet coins follow the sats, but only as many as the sender has: the
  -- sender never goes below 0 and the receiver gets exactly what left the
  -- sender. Locking the sender row here keeps the lock order as it was (the
  -- sender UPDATE below used to take it first): sender, then receiver.
  SELECT LEAST(p_amount, GREATEST(COALESCE(pet_coins, 0), 0)) INTO v_coins_moved
  FROM profiles
  WHERE id = p_from_user_id
  FOR NO KEY UPDATE;
  v_coins_moved := COALESCE(v_coins_moved, 0);

  -- Update sender balance AND pet_coins
  UPDATE profiles 
  SET balance = balance - p_amount,
      pet_coins = pet_coins - v_coins_moved,
      updated_at = NOW()
  WHERE id = p_from_user_id;

  -- Update receiver balance AND pet_coins
  UPDATE profiles 
  SET balance = balance + p_amount,
      pet_coins = pet_coins + v_coins_moved,
      updated_at = NOW()
  WHERE id = v_receiver_id;

  RETURN json_build_object(
    'success', true,
    'sender_transaction_id', v_sender_tx_id,
    'receiver_transaction_id', v_receiver_tx_id,
    'sender_activity_id', v_sender_activity_id,
    'receiver_activity_id', v_receiver_activity_id,
    'new_sender_balance', v_sender_balance - p_amount,
    'new_receiver_balance', v_receiver_balance + p_amount,
    'receiver_name', v_receiver_name,
    'receiver_id', v_receiver_id,
    'coins_moved', v_coins_moved
  );

EXCEPTION
  WHEN OTHERS THEN
    RETURN json_build_object('success', false, 'error', SQLERRM);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION public.family_transfer_sats(p_from_user_id uuid, p_to_user_id uuid, p_amount integer, p_memo text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_sender_balance INTEGER;
  v_receiver_balance INTEGER;
  v_sender_tx_id UUID;
  v_receiver_tx_id UUID;
  v_sender_name TEXT;
  v_receiver_name TEXT;
  v_sender_activity_id UUID;
  v_receiver_activity_id UUID;
  v_coins_moved INTEGER;
BEGIN
  -- Verify the calling user is authorized to make this transfer
  -- Allow if it's their own account OR if they're the primary user of a connected account
  IF auth.uid() != p_from_user_id AND NOT EXISTS (
    SELECT 1 FROM connected_accounts 
    WHERE primary_user_id = auth.uid() 
    AND connected_user_id = p_from_user_id
  ) THEN
    RAISE EXCEPTION 'Unauthorized: You can only transfer from your own account or connected accounts';
  END IF;

  -- Verify that the recipient is in the same family (connected accounts)
  IF NOT EXISTS (
    SELECT 1 FROM connected_accounts 
    WHERE (primary_user_id = p_from_user_id AND connected_user_id = p_to_user_id)
       OR (primary_user_id = p_to_user_id AND connected_user_id = p_from_user_id)
       OR (primary_user_id IN (SELECT primary_user_id FROM connected_accounts WHERE connected_user_id = p_from_user_id) 
           AND connected_user_id = p_to_user_id)
  ) THEN
    RAISE EXCEPTION 'Unauthorized: Can only transfer to family members';
  END IF;

  -- Get sender balance and name
  SELECT balance, name INTO v_sender_balance, v_sender_name
  FROM profiles 
  WHERE id = p_from_user_id;

  -- Get receiver balance and name
  SELECT balance, name INTO v_receiver_balance, v_receiver_name
  FROM profiles 
  WHERE id = p_to_user_id;

  -- Check sufficient balance
  IF v_sender_balance < p_amount THEN
    RAISE EXCEPTION 'Insufficient balance';
  END IF;

  -- Create transaction IDs
  v_sender_tx_id := gen_random_uuid();
  v_receiver_tx_id := gen_random_uuid();
  v_sender_activity_id := gen_random_uuid();
  v_receiver_activity_id := gen_random_uuid();

  -- Create sender transaction (negative amount)
  INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
  VALUES (v_sender_tx_id, p_from_user_id, 'internal', -p_amount, 'completed',
          COALESCE(p_memo, 'Transfer to ' || v_receiver_name), NOW(), NOW());

  -- Create receiver transaction (positive amount)
  INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
  VALUES (v_receiver_tx_id, p_to_user_id, 'internal', p_amount, 'completed',
          COALESCE(p_memo, 'Transfer from ' || v_sender_name), NOW(), NOW());

  -- Create sender activity
  INSERT INTO activities (id, user_id, type, related_id, related_table, timestamp, metadata)
  VALUES (v_sender_activity_id, p_from_user_id, 'internal', v_sender_tx_id, 'transactions', NOW(),
          json_build_object('amount', -p_amount, 'memo', COALESCE(p_memo, 'Transfer to ' || v_receiver_name),
                          'to_user_id', p_to_user_id, 'to_name', v_receiver_name));

  -- Create receiver activity
  INSERT INTO activities (id, user_id, type, related_id, related_table, timestamp, metadata)
  VALUES (v_receiver_activity_id, p_to_user_id, 'internal', v_receiver_tx_id, 'transactions', NOW(),
          json_build_object('amount', p_amount, 'memo', COALESCE(p_memo, 'Transfer from ' || v_sender_name),
                          'from_user_id', p_from_user_id, 'from_name', v_sender_name));

  -- Pet coins follow the sats, but only as many as the sender has: the
  -- sender never goes below 0 and the receiver gets exactly what left the
  -- sender. Locking the sender row here keeps the lock order as it was (the
  -- sender UPDATE below used to take it first): sender, then receiver.
  SELECT LEAST(p_amount, GREATEST(COALESCE(pet_coins, 0), 0)) INTO v_coins_moved
  FROM profiles
  WHERE id = p_from_user_id
  FOR NO KEY UPDATE;
  v_coins_moved := COALESCE(v_coins_moved, 0);

  -- Update sender balance AND pet_coins
  UPDATE profiles 
  SET balance = balance - p_amount,
      pet_coins = pet_coins - v_coins_moved,
      updated_at = NOW()
  WHERE id = p_from_user_id;

  -- Update receiver balance AND pet_coins
  UPDATE profiles 
  SET balance = balance + p_amount,
      pet_coins = pet_coins + v_coins_moved,
      updated_at = NOW()
  WHERE id = p_to_user_id;

  RETURN json_build_object(
    'success', true,
    'sender_transaction_id', v_sender_tx_id,
    'receiver_transaction_id', v_receiver_tx_id,
    'sender_activity_id', v_sender_activity_id,
    'receiver_activity_id', v_receiver_activity_id,
    'new_sender_balance', v_sender_balance - p_amount,
    'new_receiver_balance', v_receiver_balance + p_amount,
    'receiver_name', v_receiver_name,
    'coins_moved', v_coins_moved
  );

EXCEPTION
  WHEN OTHERS THEN
    RETURN json_build_object('success', false, 'error', SQLERRM);
END;
$function$;


-- Grants unchanged (CREATE OR REPLACE keeps them; restated as they were).
REVOKE ALL ON FUNCTION public.transfer_sats_to_username(uuid, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transfer_sats_to_username(uuid, text, integer, text) TO service_role;
REVOKE ALL ON FUNCTION public.family_transfer_sats(uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.family_transfer_sats(uuid, uuid, integer, text) TO service_role;

-- -----------------------------------------------------------------------------
-- Coins can't go below 0.
-- Added NOT VALID (enforced on every new write right away, no full-table scan
-- under a heavy lock), then validated against the existing rows separately.
-- A NOT VALID check still applies to any later UPDATE of a row, so if some
-- profile already had negative coins, every update of that row (a deposit, a
-- transfer) would fail. So the constraint is only added when no row is
-- negative; otherwise this skips it with a warning, and the negative rows
-- need fixing first. (Check beforehand with:
--   SELECT count(*) FROM profiles WHERE pet_coins < 0;)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass AND conname = 'profiles_pet_coins_nonnegative'
  ) THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE pet_coins < 0) THEN
    RAISE WARNING 'profiles has rows with pet_coins < 0: not adding profiles_pet_coins_nonnegative';
    RETURN;
  END IF;
  ALTER TABLE public.profiles
    ADD CONSTRAINT profiles_pet_coins_nonnegative CHECK (pet_coins >= 0) NOT VALID;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass
      AND conname = 'profiles_pet_coins_nonnegative'
      AND NOT convalidated
  ) THEN
    ALTER TABLE public.profiles VALIDATE CONSTRAINT profiles_pet_coins_nonnegative;
  END IF;
END $$;
