-- Satoshi Pet: priced in US dollars, paid in bitcoin at the live rate.
--
-- Owner decision: the device is $50 list, $45 paid in bitcoin, $40 in bitcoin
-- through a friend's referral link; shipping $6 (US) or $11 (Alaska/Hawaii)
-- is added at checkout. createPetOrder (app/actions/pet-order-actions.ts)
-- converts the dollars to sats at the cached BTC/USD rate when the order is
-- created (lib/pet-pricing.ts) and refuses the order without a usable rate.
-- The invoice stays in sats; an order keeps its sats once created.
--
-- The referrer's reward is now $5 worth of sats at the order's rate, worked
-- out when the order is created and stored on it (referral_reward_sats). The
-- payout pays that stored amount instead of a fixed 10,000. Every rule of
-- 20261224050000_referral_notify.sql is kept (eligibility, no reward without
-- a recorded payment, the locks, the grants); a missing or not-sane stored
-- amount (outside 1,000..50,000 sats) is skipped as 'reward_unknown' and
-- nothing is paid.
--
-- Existing orders: their sats amounts are untouched (an unpaid order's
-- renewed invoice is for the same sats). Referred orders created before this
-- migration were promised 10,000 sats; they get referral_reward_sats = 10000
-- (step 2), so an undecided or held reward on them is paid as before.
--
-- Additive. Apply before deploying the code (PET_ORDER_COLUMNS reads the new
-- columns). Between the migration and the deploy, the old code still creates
-- sats-priced referred orders without a reward amount: the trigger in step 2b
-- gives each of them the 10,000 sats it was promised, so none can be skipped.
-- Re-running step 2 after the deploy is harmless but not needed.

-- --------------------------------------------------------------------------
-- 1. pet_orders: the dollar amounts and the reward, decided at order creation.
--    The BTC/USD rate used is the existing bitcoin_price_usd column.
-- --------------------------------------------------------------------------
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS price_usd_cents INTEGER;
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS shipping_usd_cents INTEGER;
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS referral_reward_sats INTEGER;

ALTER TABLE public.pet_orders DROP CONSTRAINT IF EXISTS pet_orders_usd_cents_check;
ALTER TABLE public.pet_orders ADD CONSTRAINT pet_orders_usd_cents_check
  CHECK ((price_usd_cents IS NULL OR price_usd_cents >= 0) AND (shipping_usd_cents IS NULL OR shipping_usd_cents >= 0));
ALTER TABLE public.pet_orders DROP CONSTRAINT IF EXISTS pet_orders_referral_reward_check;
ALTER TABLE public.pet_orders ADD CONSTRAINT pet_orders_referral_reward_check
  CHECK (referral_reward_sats IS NULL OR referral_reward_sats > 0);

COMMENT ON COLUMN public.pet_orders.price_usd_cents IS 'Device price charged, in US cents (bitcoin price, less any friend discount). NULL for orders priced in sats.';
COMMENT ON COLUMN public.pet_orders.shipping_usd_cents IS 'Shipping charged, in US cents. NULL for orders priced in sats.';
COMMENT ON COLUMN public.pet_orders.referral_reward_sats IS 'The referrer''s reward for this order in sats ($5 at the order''s rate), decided at order creation. Paid by pet_order_referral_reward.';
COMMENT ON COLUMN public.pet_orders.bitcoin_price_usd IS 'BTC/USD rate used to price the order (USD-priced orders: the rate the sats were computed from).';

-- --------------------------------------------------------------------------
-- 2. Orders from before USD pricing keep the 10,000-sat reward they were
--    promised (idempotent: only referred orders with no stored reward)
-- --------------------------------------------------------------------------
UPDATE public.pet_orders
SET referral_reward_sats = 10000
WHERE referrer_id IS NOT NULL AND referral_reward_sats IS NULL AND price_usd_cents IS NULL;

-- --------------------------------------------------------------------------
-- 2b. Orders still created by the pre-USD code (in the window between this
--     migration and the deploy) get their promised 10,000 sats. A row from
--     the old code is referred, has no reward and no price_usd_cents; the new
--     code always sets price_usd_cents, so a USD-priced order with no reward
--     is left alone and refused at payout ('reward_unknown').
--     SECURITY INVOKER: it only edits the row being inserted.
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pet_orders_legacy_referral_reward()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.referrer_id IS NOT NULL AND NEW.referral_reward_sats IS NULL AND NEW.price_usd_cents IS NULL THEN
    NEW.referral_reward_sats := 10000;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.pet_orders_legacy_referral_reward() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS pet_orders_legacy_referral_reward ON public.pet_orders;
CREATE TRIGGER pet_orders_legacy_referral_reward
  BEFORE INSERT ON public.pet_orders
  FOR EACH ROW EXECUTE FUNCTION public.pet_orders_legacy_referral_reward();

-- --------------------------------------------------------------------------
-- 3. Helpers (internal). _referral_credit takes the amount now: the
--    one-argument version is dropped (both callers are replaced below).
-- --------------------------------------------------------------------------

-- Why this paid order's referrer may not be rewarded, or NULL if they may:
-- as 20261224050000_referral_notify.sql, plus 'reward_unknown'
CREATE OR REPLACE FUNCTION public._referral_ineligible_reason(p_order pet_orders)
RETURNS TEXT
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status TEXT;
  v_email TEXT;
  v_buyer TEXT;
BEGIN
  -- No reward without a recorded payment that covers the order total. (The
  -- app emails the admin about an order with no recorded payment.)
  IF p_order.amount_paid_sats IS NULL THEN
    RETURN 'amount_unknown';
  END IF;
  IF p_order.amount_paid_sats < p_order.total_price_sats THEN
    RETURN 'underpaid';
  END IF;

  -- The reward is the amount stored on the order when it was priced ($5 in
  -- sats at the order's rate). Missing or outside the sane range: no reward.
  IF p_order.referral_reward_sats IS NULL
     OR p_order.referral_reward_sats NOT BETWEEN 1000 AND 50000 THEN
    RETURN 'reward_unknown';
  END IF;

  SELECT status, email INTO v_status, v_email FROM profiles WHERE id = p_order.referrer_id;
  IF NOT FOUND OR COALESCE(v_status, 'active') <> 'active' THEN
    RETURN 'inactive';
  END IF;
  IF v_email IS NULL OR lower(btrim(v_email)) NOT LIKE '%@ganamos.app' THEN
    RETURN 'not_kid';
  END IF;

  -- The family rule: the buyer is the referrer, an approved member of a
  -- family the referrer is in, or a parent of any of them
  v_buyer := referral_normalize_email(p_order.email);
  IF v_buyer IS NOT NULL AND EXISTS (
    WITH fams AS (
      SELECT gm.group_id FROM group_members gm JOIN groups g ON g.id = gm.group_id
      WHERE gm.user_id = p_order.referrer_id AND gm.status = 'approved' AND g.kind = 'family'
    ), members AS (
      SELECT gm.user_id FROM group_members gm
      WHERE gm.group_id IN (SELECT group_id FROM fams) AND gm.status = 'approved'
      UNION SELECT p_order.referrer_id
    ), people AS (
      SELECT user_id FROM members
      UNION SELECT ca.primary_user_id FROM connected_accounts ca
            WHERE ca.connected_user_id IN (SELECT user_id FROM members)
    )
    SELECT 1 FROM people pe
    LEFT JOIN profiles p ON p.id = pe.user_id
    LEFT JOIN auth.users u ON u.id = pe.user_id
    WHERE referral_normalize_email(p.email) = v_buyer
       OR referral_normalize_email(u.email) = v_buyer
  ) THEN
    RETURN 'family';
  END IF;

  RETURN NULL;
END;
$$;

-- Pay one referral reward of p_amount sats to the (locked) referrer: as many
-- pet coins, a completed 'internal' transaction 'Referral reward', its
-- activity, the next referral number, and the ambassador rosette. The caller
-- records the referral_rewards row with the returned ids, in the same
-- transaction.
DROP FUNCTION IF EXISTS public._referral_credit(UUID);
CREATE OR REPLACE FUNCTION public._referral_credit(p_referrer_id UUID, p_amount INTEGER, OUT tx_id UUID, OUT referral_number INTEGER)
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  c_memo CONSTANT TEXT := 'Referral reward';
  v_balance INTEGER;
  v_coins INTEGER;
  v_after_balance INTEGER;
  v_after_coins INTEGER;
  v_rows INTEGER;
BEGIN
  -- The callers check the stored amount first; this is the last line
  IF p_amount IS NULL OR p_amount NOT BETWEEN 1000 AND 50000 THEN
    RAISE EXCEPTION '_referral_credit: reward amount out of range';
  END IF;
  tx_id := gen_random_uuid();
  SELECT balance, pet_coins INTO v_balance, v_coins FROM profiles WHERE id = p_referrer_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '_referral_credit: no profile';
  END IF;

  UPDATE profiles
  SET balance = COALESCE(balance, 0) + p_amount,
      pet_coins = COALESCE(pet_coins, 0) + p_amount,
      updated_at = NOW()
  WHERE id = p_referrer_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RAISE EXCEPTION '_referral_credit: balance update failed';
  END IF;
  -- The balance guard trigger silently keeps old values for callers it
  -- doesn't trust: make sure the credit really happened before recording it
  SELECT balance, pet_coins INTO v_after_balance, v_after_coins FROM profiles WHERE id = p_referrer_id;
  IF v_after_balance IS DISTINCT FROM COALESCE(v_balance, 0) + p_amount
     OR v_after_coins IS DISTINCT FROM COALESCE(v_coins, 0) + p_amount THEN
    RAISE EXCEPTION '_referral_credit: balance did not change';
  END IF;

  INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
  VALUES (tx_id, p_referrer_id, 'internal', p_amount, 'completed', c_memo, NOW(), NOW());

  INSERT INTO activities (id, user_id, type, related_id, related_table, timestamp, metadata)
  VALUES (gen_random_uuid(), p_referrer_id, 'internal', tx_id, 'transactions', NOW(),
          jsonb_build_object('amount', p_amount, 'memo', c_memo, 'referral', TRUE));

  SELECT COUNT(*) + 1 INTO referral_number FROM referral_rewards rr
  WHERE rr.referrer_id = p_referrer_id AND rr.status = 'rewarded';

  -- The exclusive accessory (kept if already owned); not worn automatically
  INSERT INTO pet_shop_purchases (user_id, device_id, client_purchase_id, item_id, price)
  VALUES (p_referrer_id, NULL, gen_random_uuid(), 'ambassador', 0)
  ON CONFLICT (user_id, item_id) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public._referral_ineligible_reason(pet_orders) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._referral_credit(UUID, INTEGER) FROM PUBLIC, anon, authenticated;

-- --------------------------------------------------------------------------
-- 4. The automatic payout: the stored amount
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pet_order_referral_reward(p_order_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order pet_orders%ROWTYPE;
  v_existing referral_rewards%ROWTYPE;
  v_skip TEXT;
  v_today INTEGER;
  v_tx_id UUID;
  v_number INTEGER;
BEGIN
  IF p_order_id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_request');
  END IF;

  -- Serializes every decision about this order
  SELECT * INTO v_order FROM pet_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'no_order');
  END IF;
  IF v_order.referrer_id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'no_referrer');
  END IF;

  SELECT * INTO v_existing FROM referral_rewards WHERE order_id = p_order_id;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', TRUE, 'repeat', TRUE, 'status', v_existing.status, 'reason', v_existing.reason);
  END IF;

  -- Not decided yet: no row, so a later call (once paid) can still decide it
  IF v_order.payment_status IS DISTINCT FROM 'paid' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_paid');
  END IF;
  IF v_order.order_status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'cancelled');
  END IF;

  -- Serializes this referrer's rewards (24-hour count, referral numbers) and
  -- any other change to their balance
  PERFORM 1 FROM profiles WHERE id = v_order.referrer_id FOR UPDATE;

  v_skip := _referral_ineligible_reason(v_order);
  IF v_skip IS NOT NULL THEN
    INSERT INTO referral_rewards (order_id, referrer_id, status, reason)
    VALUES (p_order_id, v_order.referrer_id, 'skipped', v_skip);
    RETURN jsonb_build_object('ok', TRUE, 'status', 'skipped', 'reason', v_skip);
  END IF;

  -- Rewards in the last 24 hours, this one included: the app emails the admin
  -- once a referrer passes the alert threshold. Nothing is held.
  SELECT COUNT(*) + 1 INTO v_today FROM referral_rewards
  WHERE referrer_id = v_order.referrer_id AND status = 'rewarded'
    AND created_at > NOW() - INTERVAL '24 hours';

  SELECT c.tx_id, c.referral_number INTO v_tx_id, v_number FROM _referral_credit(v_order.referrer_id, v_order.referral_reward_sats) c;

  INSERT INTO referral_rewards (order_id, referrer_id, status, amount_sats, referral_number, transaction_id, rewarded_at)
  VALUES (p_order_id, v_order.referrer_id, 'rewarded', v_order.referral_reward_sats, v_number, v_tx_id, NOW());

  RETURN jsonb_build_object('ok', TRUE, 'status', 'rewarded', 'amount', v_order.referral_reward_sats, 'referral_number', v_number,
                            'today', v_today);
END;
$$;

REVOKE ALL ON FUNCTION public.pet_order_referral_reward(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pet_order_referral_reward(UUID) TO service_role;

-- --------------------------------------------------------------------------
-- 5. Admin release of a held reward: the stored amount
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_resolve_referral_reward(p_reward_id UUID, p_action TEXT, p_admin TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order_id UUID;
  v_order pet_orders%ROWTYPE;
  v_reward referral_rewards%ROWTYPE;
  v_skip TEXT;
  v_tx_id UUID;
  v_number INTEGER;
  v_rows INTEGER;
  v_admin TEXT := NULLIF(left(btrim(COALESCE(p_admin, '')), 320), '');
BEGIN
  IF p_reward_id IS NULL OR p_action IS NULL OR p_action NOT IN ('release', 'decline') THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_request');
  END IF;

  SELECT order_id INTO v_order_id FROM referral_rewards WHERE id = p_reward_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;

  -- Same lock order as pet_order_referral_reward: the order, then the reward
  SELECT * INTO v_order FROM pet_orders WHERE id = v_order_id FOR UPDATE;
  SELECT * INTO v_reward FROM referral_rewards WHERE id = p_reward_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;

  -- Re-checked under the lock: only a held reward can be released or declined
  IF v_reward.status <> 'held' THEN
    IF (p_action = 'release' AND v_reward.status = 'rewarded' AND v_reward.resolved_at IS NOT NULL)
       OR (p_action = 'decline' AND v_reward.status = 'declined') THEN
      RETURN jsonb_build_object('ok', TRUE, 'repeat', TRUE, 'status', v_reward.status);
    END IF;
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_held', 'status', v_reward.status);
  END IF;

  IF p_action = 'decline' THEN
    UPDATE referral_rewards
    SET status = 'declined', resolved_at = NOW(), resolved_by = v_admin
    WHERE id = p_reward_id;
    RETURN jsonb_build_object('ok', TRUE, 'status', 'declined');
  END IF;

  -- Release. A cancelled or unpaid order has no reward to release (decline it)
  IF v_order.id IS NULL OR v_order.order_status = 'cancelled' OR v_order.payment_status IS DISTINCT FROM 'paid' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'order_not_paid');
  END IF;

  PERFORM 1 FROM profiles WHERE id = v_reward.referrer_id FOR UPDATE;

  -- Every rule of the automatic payout, as of now
  v_skip := _referral_ineligible_reason(v_order);
  IF v_skip IS NOT NULL THEN
    UPDATE referral_rewards
    SET status = 'skipped', reason = v_skip, resolved_at = NOW(), resolved_by = v_admin
    WHERE id = p_reward_id;
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'ineligible', 'skip_reason', v_skip, 'status', 'skipped');
  END IF;

  SELECT c.tx_id, c.referral_number INTO v_tx_id, v_number FROM _referral_credit(v_reward.referrer_id, v_order.referral_reward_sats) c;

  UPDATE referral_rewards
  SET status = 'rewarded', amount_sats = v_order.referral_reward_sats, referral_number = v_number, transaction_id = v_tx_id,
      rewarded_at = NOW(), resolved_at = NOW(), resolved_by = v_admin
  WHERE id = p_reward_id AND status = 'held';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'admin_resolve_referral_reward: reward changed under the lock';
  END IF;

  RETURN jsonb_build_object('ok', TRUE, 'status', 'rewarded', 'amount', v_order.referral_reward_sats, 'referral_number', v_number);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_resolve_referral_reward(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_resolve_referral_reward(UUID, TEXT, TEXT) TO service_role;
