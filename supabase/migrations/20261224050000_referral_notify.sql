-- Referrals: notify, don't block.
--
-- Owner decision: a referral reward is never held. Every referred, paid order
-- that passes the rules in 20261224010000_referrals.sql (not the buyer's own
-- family, an active kid referrer, a recorded payment covering the total) is
-- paid as before. Instead:
--
--   * when a referrer passes REFERRAL_DAILY_CAP (20) rewards in 24 hours the
--     admin is emailed, at most once per referrer per day (referral_alerts,
--     claimed by the server before it sends);
--   * an order with no recorded amount paid is NOT paid: it is skipped
--     ('amount_unknown') and the admin is told (no reward without a recorded
--     payment);
--   * any refund of a pet order (a paid order cancelled by the admin) emails
--     the admin once (pet_orders.refund_alerted_at, claimed before sending).
--     A refund never claws back a referral reward.
--
-- Rewards held before this migration stay 'held' and can be released (paid)
-- or declined from the admin Referrals section through
-- admin_resolve_referral_reward, service role only.
--
-- Eligibility and the credit live in two internal helpers that both the
-- automatic payout and the admin release call, so they can't drift:
--   _referral_ineligible_reason(order)  amount_unknown / underpaid / inactive /
--                                       not_kid / family
--   _referral_credit(referrer)          sats + coins, ledger, activity,
--                                       referral number, ambassador rosette
-- A legacy hold that turns out ineligible is marked 'skipped' with the reason
-- on release, and nothing is paid.
--
-- referral_rewards.rewarded_at is when a reward was actually paid (backfilled
-- from created_at); the pet's notice window counts from it, so a reward
-- released late still buzzes the pet.
--
-- Replaces pet_order_referral_reward: the daily-cap hold is removed, a missing
-- amount paid is skipped ('amount_unknown') instead of held, and it returns the
-- referrer's 24-hour count; the rules are otherwise unchanged.

-- --------------------------------------------------------------------------
-- 1. referral_rewards: payout time, who resolved an old hold, 'declined'
-- --------------------------------------------------------------------------
ALTER TABLE public.referral_rewards ADD COLUMN IF NOT EXISTS rewarded_at TIMESTAMPTZ;
ALTER TABLE public.referral_rewards ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;
ALTER TABLE public.referral_rewards ADD COLUMN IF NOT EXISTS resolved_by TEXT;
COMMENT ON COLUMN public.referral_rewards.rewarded_at IS 'When the reward was paid (automatic payout or admin release). The pet notice window counts from it.';
COMMENT ON COLUMN public.referral_rewards.resolved_at IS 'When an admin released or declined this (previously held) reward.';
COMMENT ON COLUMN public.referral_rewards.resolved_by IS 'The admin (email) who released or declined this (previously held) reward.';
UPDATE public.referral_rewards SET rewarded_at = created_at WHERE status = 'rewarded' AND rewarded_at IS NULL;

ALTER TABLE public.referral_rewards DROP CONSTRAINT IF EXISTS referral_rewards_status_check;
ALTER TABLE public.referral_rewards ADD CONSTRAINT referral_rewards_status_check
  CHECK (status IN ('rewarded', 'skipped', 'held', 'declined'));

-- --------------------------------------------------------------------------
-- 2. referral_alerts: one "over the daily threshold" email per referrer per
--    day. The server inserts the row before it sends (ON CONFLICT DO NOTHING:
--    only the inserter sends) and deletes it if the send fails.
--    Server-only: RLS on, no policies, no grants to anon/authenticated.
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.referral_alerts (
  referrer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  -- Calendar day in America/New_York (as the daily admin email)
  alert_day DATE NOT NULL,
  reward_count INTEGER NOT NULL CHECK (reward_count > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (referrer_id, alert_day)
);
CREATE INDEX IF NOT EXISTS referral_alerts_created_idx ON public.referral_alerts (created_at DESC);
ALTER TABLE public.referral_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.referral_alerts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.referral_alerts TO service_role;

-- --------------------------------------------------------------------------
-- 3. pet_orders: when the admin was emailed about a refund (once per order)
-- --------------------------------------------------------------------------
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS refund_alerted_at TIMESTAMPTZ;
COMMENT ON COLUMN public.pet_orders.refund_alerted_at IS 'When the admin was emailed that this paid order was cancelled (refund). Claimed before sending, so it is sent once.';

-- --------------------------------------------------------------------------
-- 4. Shared helpers (internal: called only by the two functions below,
--    which hold the order and the referrer's profile locked)
-- --------------------------------------------------------------------------

-- Why this paid order's referrer may not be rewarded, or NULL if they may:
-- the rules of 20261224010000_referrals.sql, in the same order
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

-- Pay one referral reward to the (locked) referrer: 10,000 sats and 10,000
-- pet coins, a completed 'internal' transaction 'Referral reward', its
-- activity, the next referral number, and the ambassador rosette. The caller
-- records the referral_rewards row with the returned ids, in the same
-- transaction. Keep the amount in step with lib/pet-order-constants.ts.
CREATE OR REPLACE FUNCTION public._referral_credit(p_referrer_id UUID, OUT tx_id UUID, OUT referral_number INTEGER)
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  c_reward CONSTANT INTEGER := 10000;
  c_memo CONSTANT TEXT := 'Referral reward';
  v_balance INTEGER;
  v_coins INTEGER;
  v_after_balance INTEGER;
  v_after_coins INTEGER;
  v_rows INTEGER;
BEGIN
  tx_id := gen_random_uuid();
  SELECT balance, pet_coins INTO v_balance, v_coins FROM profiles WHERE id = p_referrer_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '_referral_credit: no profile';
  END IF;

  UPDATE profiles
  SET balance = COALESCE(balance, 0) + c_reward,
      pet_coins = COALESCE(pet_coins, 0) + c_reward,
      updated_at = NOW()
  WHERE id = p_referrer_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RAISE EXCEPTION '_referral_credit: balance update failed';
  END IF;
  -- The balance guard trigger silently keeps old values for callers it
  -- doesn't trust: make sure the credit really happened before recording it
  SELECT balance, pet_coins INTO v_after_balance, v_after_coins FROM profiles WHERE id = p_referrer_id;
  IF v_after_balance IS DISTINCT FROM COALESCE(v_balance, 0) + c_reward
     OR v_after_coins IS DISTINCT FROM COALESCE(v_coins, 0) + c_reward THEN
    RAISE EXCEPTION '_referral_credit: balance did not change';
  END IF;

  INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
  VALUES (tx_id, p_referrer_id, 'internal', c_reward, 'completed', c_memo, NOW(), NOW());

  INSERT INTO activities (id, user_id, type, related_id, related_table, timestamp, metadata)
  VALUES (gen_random_uuid(), p_referrer_id, 'internal', tx_id, 'transactions', NOW(),
          jsonb_build_object('amount', c_reward, 'memo', c_memo, 'referral', TRUE));

  SELECT COUNT(*) + 1 INTO referral_number FROM referral_rewards rr
  WHERE rr.referrer_id = p_referrer_id AND rr.status = 'rewarded';

  -- The exclusive accessory (kept if already owned); not worn automatically
  INSERT INTO pet_shop_purchases (user_id, device_id, client_purchase_id, item_id, price)
  VALUES (p_referrer_id, NULL, gen_random_uuid(), 'ambassador', 0)
  ON CONFLICT (user_id, item_id) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public._referral_ineligible_reason(pet_orders) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._referral_credit(UUID) FROM PUBLIC, anon, authenticated;

-- --------------------------------------------------------------------------
-- 5. The reward, without holds
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pet_order_referral_reward(p_order_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_reward CONSTANT INTEGER := 10000;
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

  SELECT c.tx_id, c.referral_number INTO v_tx_id, v_number FROM _referral_credit(v_order.referrer_id) c;

  INSERT INTO referral_rewards (order_id, referrer_id, status, amount_sats, referral_number, transaction_id, rewarded_at)
  VALUES (p_order_id, v_order.referrer_id, 'rewarded', c_reward, v_number, v_tx_id, NOW());

  RETURN jsonb_build_object('ok', TRUE, 'status', 'rewarded', 'amount', c_reward, 'referral_number', v_number,
                            'today', v_today);
END;
$$;

REVOKE ALL ON FUNCTION public.pet_order_referral_reward(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pet_order_referral_reward(UUID) TO service_role;

-- --------------------------------------------------------------------------
-- 6. Release or decline a reward held before this migration
--
-- Release applies every rule of the automatic payout (the same helper) under
-- the locks, then pays through the same helper. An ineligible hold is marked
-- 'skipped' with the reason and nothing is paid.
--
-- Never twice: the order and then the reward row are locked FOR UPDATE (the
-- order pet_order_referral_reward locks in), the reward must still be 'held'
-- under that lock, and the referrer's profile is locked before the checks and
-- the credit. A second release (double click, two admins) waits on the lock,
-- then sees 'rewarded' and returns repeat without paying.
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_resolve_referral_reward(p_reward_id UUID, p_action TEXT, p_admin TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_reward CONSTANT INTEGER := 10000;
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

  SELECT c.tx_id, c.referral_number INTO v_tx_id, v_number FROM _referral_credit(v_reward.referrer_id) c;

  UPDATE referral_rewards
  SET status = 'rewarded', amount_sats = c_reward, referral_number = v_number, transaction_id = v_tx_id,
      rewarded_at = NOW(), resolved_at = NOW(), resolved_by = v_admin
  WHERE id = p_reward_id AND status = 'held';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'admin_resolve_referral_reward: reward changed under the lock';
  END IF;

  RETURN jsonb_build_object('ok', TRUE, 'status', 'rewarded', 'amount', c_reward, 'referral_number', v_number);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_resolve_referral_reward(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_resolve_referral_reward(UUID, TEXT, TEXT) TO service_role;
