-- Allow smaller referral rewards: the stored referral_reward_sats range the
-- payout accepts goes from 1,000..50,000 sats to 500..50,000 sats.
--
-- The referral reward is now $3 in sats at the order's rate
-- (lib/pet-order-constants.ts). Orders are priced at rates up to $500,000
-- (MAX_ORDER_BTC_USD_RATE), where $3 is 600 sats, below the old minimum.
-- The maximum is unchanged, so orders that already store a larger reward
-- still pay. Mirrors MIN/MAX_REFERRAL_REWARD_SATS in lib/pet-pricing.ts.
--
-- Only the bound changes. Both bodies are the live definitions
-- (pg_get_functiondef) with BETWEEN 1000 AND 50000 -> BETWEEN 500 AND 50000.
-- CREATE OR REPLACE keeps the owner (postgres) and the grants (EXECUTE for
-- postgres and service_role only); the REVOKEs below restate them. Neither
-- function is SECURITY DEFINER, and both keep search_path public, pg_temp.
--
-- Rollback: run this file again with BETWEEN 500 AND 50000 changed back to
-- BETWEEN 1000 AND 50000 in both functions (the bodies are otherwise the
-- same as 20261226000000_card_payments.sql and 20261225040000_usd_pricing.sql).

CREATE OR REPLACE FUNCTION public._referral_ineligible_reason(p_order pet_orders)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_status TEXT;
  v_email TEXT;
  v_buyer TEXT;
BEGIN
  IF p_order.payment_method = 'card' THEN
    -- No reward without a recorded card payment that covers the order total
    IF p_order.amount_paid_usd_cents IS NULL THEN
      RETURN 'amount_unknown';
    END IF;
    IF p_order.price_usd_cents IS NULL OR p_order.shipping_usd_cents IS NULL
       OR p_order.amount_paid_usd_cents < p_order.price_usd_cents + p_order.shipping_usd_cents THEN
      RETURN 'underpaid';
    END IF;
    IF p_order.refunded_at IS NOT NULL OR COALESCE(p_order.refunded_usd_cents, 0) > 0 THEN
      RETURN 'refunded';
    END IF;
    IF p_order.dispute_status IS NOT NULL OR p_order.disputed_at IS NOT NULL THEN
      RETURN 'disputed';
    END IF;
    -- Undecided until it ships (the callers write no row)
    IF p_order.shipped_at IS NULL THEN
      RETURN 'not_shipped';
    END IF;
  ELSE
    -- No reward without a recorded payment that covers the order total. (The
    -- app emails the admin about an order with no recorded payment.)
    IF p_order.amount_paid_sats IS NULL THEN
      RETURN 'amount_unknown';
    END IF;
    IF p_order.amount_paid_sats < p_order.total_price_sats THEN
      RETURN 'underpaid';
    END IF;
  END IF;

  -- The reward is the amount stored on the order ($5 in sats at the order's
  -- rate). Missing or outside the sane range: no reward.
  IF p_order.referral_reward_sats IS NULL
     OR p_order.referral_reward_sats NOT BETWEEN 500 AND 50000 THEN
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
$function$;

CREATE OR REPLACE FUNCTION public._referral_credit(p_referrer_id uuid, p_amount integer, OUT tx_id uuid, OUT referral_number integer)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_memo CONSTANT TEXT := 'Referral reward';
  v_balance INTEGER;
  v_coins INTEGER;
  v_after_balance INTEGER;
  v_after_coins INTEGER;
  v_rows INTEGER;
BEGIN
  -- The callers check the stored amount first; this is the last line
  IF p_amount IS NULL OR p_amount NOT BETWEEN 500 AND 50000 THEN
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
$function$;

REVOKE ALL ON FUNCTION public._referral_ineligible_reason(pet_orders) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._referral_credit(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
