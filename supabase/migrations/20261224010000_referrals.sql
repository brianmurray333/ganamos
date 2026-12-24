-- Satoshi Pet referrals (satoshipet.com/<username>).
--
-- A friend who orders through a kid's referral link pays 10,000 sats less
-- (decided by the server in createPetOrder). When that order is PAID, the
-- referring kid gets 10,000 sats (and 10,000 pet coins, 1:1 like job
-- rewards), the exclusive 'ambassador' accessory, and a notice on their pet.
--
-- All of it happens in ONE function, pet_order_referral_reward(order_id),
-- service role only, idempotent through referral_rewards.order_id (UNIQUE).
-- The function reads everything it decides on from the database (the order's
-- referrer, payment status, amount paid and total; the referrer's account and
-- family), never from its caller, and takes no amount.
--
-- Rules (each order is decided once; the outcome is kept in referral_rewards):
--   rewarded  sats + coins + ambassador + notice
--   skipped   family     the buyer's email is someone in the referrer's family
--                        (approved members of their family group(s), the
--                        referrer, and the parents of all of them)
--             inactive   the referrer's account isn't active at payout time
--             not_kid    the referrer isn't a managed kid account (@ganamos.app)
--             underpaid  the amount paid is less than the order total
--   held      daily_cap  the referrer already had 20 rewards in the last 24 h
--             amount_unknown  the order has no recorded amount paid
--             (held rows pay nothing; a person reviews them)
-- An order that isn't paid, or is cancelled, gets no row and no reward.
--
-- Additive. Apply before deploying the code that reads the new pet_orders
-- columns (lib/pet-orders.ts PET_ORDER_COLUMNS).

-- --------------------------------------------------------------------------
-- 1. pet_orders: who referred the order, the discount given, what was paid
-- --------------------------------------------------------------------------
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS referrer_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS referral_discount_sats INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS amount_paid_sats BIGINT;
ALTER TABLE public.pet_orders DROP CONSTRAINT IF EXISTS pet_orders_referral_discount_check;
ALTER TABLE public.pet_orders ADD CONSTRAINT pet_orders_referral_discount_check
  CHECK (referral_discount_sats >= 0 AND (referral_discount_sats = 0 OR referrer_id IS NOT NULL));
CREATE INDEX IF NOT EXISTS idx_pet_orders_referrer ON public.pet_orders (referrer_id) WHERE referrer_id IS NOT NULL;

COMMENT ON COLUMN public.pet_orders.referrer_id IS 'Kid whose satoshipet.com/<username> link the order came through (validated by the server). Service role only.';
COMMENT ON COLUMN public.pet_orders.referral_discount_sats IS 'Sats taken off the device price for the referral (server-decided).';
COMMENT ON COLUMN public.pet_orders.amount_paid_sats IS 'Amount the node reported paid when the order was marked paid (lib/pet-orders.ts markPetOrderPaid).';
COMMENT ON COLUMN public.pet_orders.is_preorder IS 'Historical: orders placed during pre-orders. New orders write false.';

-- --------------------------------------------------------------------------
-- 2. referral_rewards: one row per referred order once it is decided
--    (server-only: RLS on, no policies, no grants to anon/authenticated)
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.referral_rewards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL UNIQUE REFERENCES public.pet_orders(id) ON DELETE CASCADE,
  referrer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('rewarded', 'skipped', 'held')),
  reason TEXT,
  amount_sats INTEGER NOT NULL DEFAULT 0 CHECK (amount_sats >= 0),
  -- The referrer's count of successful referrals including this one (rewarded only)
  referral_number INTEGER,
  transaction_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
  -- Set when the referrer's pet confirms it showed the notice (X-Referral-Seen)
  notice_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((status = 'rewarded') = (referral_number IS NOT NULL)),
  CHECK (status = 'rewarded' OR amount_sats = 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS referral_rewards_number_uniq
  ON public.referral_rewards (referrer_id, referral_number) WHERE status = 'rewarded';
CREATE INDEX IF NOT EXISTS referral_rewards_referrer_idx
  ON public.referral_rewards (referrer_id, created_at DESC) WHERE status = 'rewarded';

ALTER TABLE public.referral_rewards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.referral_rewards FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.referral_rewards TO service_role;

-- --------------------------------------------------------------------------
-- 3. The ambassador accessory: never sold, only granted here. Its rows are
--    the only ones with price 0, and pet_shop_buy refuses a price <= 0, so
--    the shop can never sell it whatever the app sends.
-- --------------------------------------------------------------------------
ALTER TABLE public.pet_shop_purchases DROP CONSTRAINT IF EXISTS pet_shop_purchases_price_check;
ALTER TABLE public.pet_shop_purchases DROP CONSTRAINT IF EXISTS pet_shop_purchases_price_ambassador_check;
ALTER TABLE public.pet_shop_purchases ADD CONSTRAINT pet_shop_purchases_price_ambassador_check
  CHECK ((item_id = 'ambassador' AND price = 0) OR (item_id <> 'ambassador' AND price > 0));

-- --------------------------------------------------------------------------
-- 4. Email matching for the family rule: lower case, trimmed, "+tag"
--    dropped, and Gmail dots ignored (a.b+x@gmail.com = ab@gmail.com)
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.referral_normalize_email(p_email TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN p_email IS NULL OR position('@' IN btrim(p_email)) < 2 THEN NULL
    ELSE (
      WITH parts AS (
        SELECT split_part(lower(btrim(p_email)), '@', 1) AS local,
               split_part(lower(btrim(p_email)), '@', 2) AS domain
      ), cleaned AS (
        SELECT split_part(local, '+', 1) AS local,
               CASE WHEN domain = 'googlemail.com' THEN 'gmail.com' ELSE domain END AS domain
        FROM parts
      )
      SELECT CASE WHEN domain = 'gmail.com' THEN replace(local, '.', '') ELSE local END || '@' || domain
      FROM cleaned
    )
  END
$$;

-- --------------------------------------------------------------------------
-- 5. The reward
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pet_order_referral_reward(p_order_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  -- Keep in step with lib/pet-order-constants.ts (REFERRAL_REWARD_SATS, REFERRAL_DAILY_CAP)
  c_reward CONSTANT INTEGER := 10000;
  c_daily_cap CONSTANT INTEGER := 20;
  c_memo CONSTANT TEXT := 'Referral reward';
  v_order pet_orders%ROWTYPE;
  v_existing referral_rewards%ROWTYPE;
  v_status TEXT;
  v_email TEXT;
  v_balance INTEGER;
  v_coins INTEGER;
  v_after_balance INTEGER;
  v_after_coins INTEGER;
  v_buyer TEXT;
  v_today INTEGER;
  v_number INTEGER;
  v_tx_id UUID := gen_random_uuid();
  v_rows INTEGER;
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

  IF v_order.amount_paid_sats IS NULL THEN
    INSERT INTO referral_rewards (order_id, referrer_id, status, reason)
    VALUES (p_order_id, v_order.referrer_id, 'held', 'amount_unknown');
    RAISE WARNING 'referral reward held: order % has no recorded amount paid', v_order.order_number;
    RETURN jsonb_build_object('ok', TRUE, 'status', 'held', 'reason', 'amount_unknown');
  END IF;
  IF v_order.amount_paid_sats < v_order.total_price_sats THEN
    INSERT INTO referral_rewards (order_id, referrer_id, status, reason)
    VALUES (p_order_id, v_order.referrer_id, 'skipped', 'underpaid');
    RETURN jsonb_build_object('ok', TRUE, 'status', 'skipped', 'reason', 'underpaid');
  END IF;

  -- Serializes this referrer's rewards (daily cap, referral numbers) and any
  -- other change to their balance
  SELECT status, email, balance, pet_coins INTO v_status, v_email, v_balance, v_coins
  FROM profiles WHERE id = v_order.referrer_id FOR UPDATE;
  IF NOT FOUND OR COALESCE(v_status, 'active') <> 'active' THEN
    INSERT INTO referral_rewards (order_id, referrer_id, status, reason)
    VALUES (p_order_id, v_order.referrer_id, 'skipped', 'inactive');
    RETURN jsonb_build_object('ok', TRUE, 'status', 'skipped', 'reason', 'inactive');
  END IF;
  IF v_email IS NULL OR lower(btrim(v_email)) NOT LIKE '%@ganamos.app' THEN
    INSERT INTO referral_rewards (order_id, referrer_id, status, reason)
    VALUES (p_order_id, v_order.referrer_id, 'skipped', 'not_kid');
    RETURN jsonb_build_object('ok', TRUE, 'status', 'skipped', 'reason', 'not_kid');
  END IF;

  -- The family rule: the buyer is the referrer, an approved member of a
  -- family the referrer is in, or a parent of any of them
  v_buyer := referral_normalize_email(v_order.email);
  IF v_buyer IS NOT NULL AND EXISTS (
    WITH fams AS (
      SELECT gm.group_id FROM group_members gm JOIN groups g ON g.id = gm.group_id
      WHERE gm.user_id = v_order.referrer_id AND gm.status = 'approved' AND g.kind = 'family'
    ), members AS (
      SELECT gm.user_id FROM group_members gm
      WHERE gm.group_id IN (SELECT group_id FROM fams) AND gm.status = 'approved'
      UNION SELECT v_order.referrer_id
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
    INSERT INTO referral_rewards (order_id, referrer_id, status, reason)
    VALUES (p_order_id, v_order.referrer_id, 'skipped', 'family');
    RETURN jsonb_build_object('ok', TRUE, 'status', 'skipped', 'reason', 'family');
  END IF;

  SELECT COUNT(*) INTO v_today FROM referral_rewards
  WHERE referrer_id = v_order.referrer_id AND status = 'rewarded'
    AND created_at > NOW() - INTERVAL '24 hours';
  IF v_today >= c_daily_cap THEN
    INSERT INTO referral_rewards (order_id, referrer_id, status, reason)
    VALUES (p_order_id, v_order.referrer_id, 'held', 'daily_cap');
    RAISE WARNING 'referral reward held: referrer % is over the daily cap (order %)', v_order.referrer_id, v_order.order_number;
    RETURN jsonb_build_object('ok', TRUE, 'status', 'held', 'reason', 'daily_cap');
  END IF;

  UPDATE profiles
  SET balance = COALESCE(balance, 0) + c_reward,
      pet_coins = COALESCE(pet_coins, 0) + c_reward,
      updated_at = NOW()
  WHERE id = v_order.referrer_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RAISE EXCEPTION 'pet_order_referral_reward: balance update failed';
  END IF;
  -- The balance guard trigger silently keeps old values for callers it
  -- doesn't trust: make sure the credit really happened before recording it
  SELECT balance, pet_coins INTO v_after_balance, v_after_coins FROM profiles WHERE id = v_order.referrer_id;
  IF v_after_balance IS DISTINCT FROM COALESCE(v_balance, 0) + c_reward
     OR v_after_coins IS DISTINCT FROM COALESCE(v_coins, 0) + c_reward THEN
    RAISE EXCEPTION 'pet_order_referral_reward: balance did not change';
  END IF;

  INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
  VALUES (v_tx_id, v_order.referrer_id, 'internal', c_reward, 'completed', c_memo, NOW(), NOW());

  INSERT INTO activities (id, user_id, type, related_id, related_table, timestamp, metadata)
  VALUES (gen_random_uuid(), v_order.referrer_id, 'internal', v_tx_id, 'transactions', NOW(),
          jsonb_build_object('amount', c_reward, 'memo', c_memo, 'referral', TRUE));

  SELECT COUNT(*) + 1 INTO v_number FROM referral_rewards
  WHERE referrer_id = v_order.referrer_id AND status = 'rewarded';

  INSERT INTO referral_rewards (order_id, referrer_id, status, amount_sats, referral_number, transaction_id)
  VALUES (p_order_id, v_order.referrer_id, 'rewarded', c_reward, v_number, v_tx_id);

  -- The exclusive accessory (kept if already owned); not worn automatically
  INSERT INTO pet_shop_purchases (user_id, device_id, client_purchase_id, item_id, price)
  VALUES (v_order.referrer_id, NULL, gen_random_uuid(), 'ambassador', 0)
  ON CONFLICT (user_id, item_id) DO NOTHING;

  RETURN jsonb_build_object('ok', TRUE, 'status', 'rewarded', 'amount', c_reward, 'referral_number', v_number);
END;
$$;

-- --------------------------------------------------------------------------
-- 6. Referral leaderboard: pets only (name, kind, what they wear) and counts.
--    No ids, emails or balances. Active kids with at least one reward.
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.referral_leaderboard(p_limit INTEGER)
RETURNS TABLE (pet_name TEXT, pet_type TEXT, wearing TEXT, referrals INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH counts AS (
    SELECT rr.referrer_id, COUNT(*)::INTEGER AS n, MAX(rr.created_at) AS last_at
    FROM referral_rewards rr
    WHERE rr.status = 'rewarded'
    GROUP BY rr.referrer_id
  )
  SELECT d.pet_name::TEXT, d.pet_type::TEXT, o.item_id, c.n
  FROM counts c
  JOIN profiles p ON p.id = c.referrer_id AND COALESCE(p.status, 'active') = 'active'
  LEFT JOIN LATERAL (
    SELECT dv.pet_name, dv.pet_type FROM devices dv
    WHERE dv.user_id = c.referrer_id AND dv.status = 'paired'
    ORDER BY dv.created_at DESC LIMIT 1
  ) d ON TRUE
  LEFT JOIN pet_outfits o ON o.user_id = c.referrer_id
  ORDER BY c.n DESC, c.last_at ASC
  LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 10), 50))
$$;

REVOKE ALL ON FUNCTION public.referral_normalize_email(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pet_order_referral_reward(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.referral_leaderboard(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.referral_normalize_email(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.pet_order_referral_reward(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.referral_leaderboard(INTEGER) TO service_role;

-- --------------------------------------------------------------------------
-- 7. Orders are written by the server only (RLS already allows only the
--    service role); drop the browser roles' write grants as well
-- --------------------------------------------------------------------------
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.pet_orders FROM anon, authenticated;
