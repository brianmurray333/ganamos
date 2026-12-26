-- Satoshi Pet: card payments (Stripe Checkout) next to Lightning.
--
-- Additive. Apply before deploying the code: PET_ORDER_COLUMNS reads the new
-- columns. Every existing row becomes a Lightning order (the default) and
-- behaves exactly as before.
--
-- A card order is priced in US cents only, using the columns from
-- 20261225040000_usd_pricing.sql: price_usd_cents (device, the list price less
-- any friend discount) and shipping_usd_cents. Its sats columns are 0: it was
-- not paid in sats, and nothing that adds up or checks sats (the daily summary,
-- the Lightning payment checks) should count it. Its referral_reward_sats is
-- $5 in sats at the rate when it was created, or, when no usable rate was
-- available then, filled in by the server at the rate when it ships.
--
-- The referral reward for a card order is decided when the order is marked
-- shipped (not when it is paid), and is skipped if the payment was refunded or
-- disputed first. Lightning orders are unchanged.

-- --------------------------------------------------------------------------
-- 1. pet_orders: payment method, card amounts, Stripe ids, refund and dispute
-- --------------------------------------------------------------------------
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'lightning';
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS referral_discount_usd_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS amount_paid_usd_cents INTEGER;
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS tax_usd_cents INTEGER;
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS stripe_checkout_session_id TEXT;
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS stripe_payment_intent_id TEXT;
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS refunded_usd_cents INTEGER;
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ;
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS dispute_status TEXT;
ALTER TABLE public.pet_orders ADD COLUMN IF NOT EXISTS disputed_at TIMESTAMPTZ;

-- One Stripe payment can never mark two orders
CREATE UNIQUE INDEX IF NOT EXISTS pet_orders_stripe_checkout_session_id_key
  ON public.pet_orders (stripe_checkout_session_id) WHERE stripe_checkout_session_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS pet_orders_stripe_payment_intent_id_key
  ON public.pet_orders (stripe_payment_intent_id) WHERE stripe_payment_intent_id IS NOT NULL;
-- The reconcile cron's pending card sessions
CREATE INDEX IF NOT EXISTS idx_pet_orders_pending_card
  ON public.pet_orders (created_at) WHERE payment_method = 'card' AND payment_status = 'pending';

ALTER TABLE public.pet_orders DROP CONSTRAINT IF EXISTS pet_orders_payment_method_check;
ALTER TABLE public.pet_orders ADD CONSTRAINT pet_orders_payment_method_check
  CHECK (payment_method IN ('lightning', 'card'));

ALTER TABLE public.pet_orders DROP CONSTRAINT IF EXISTS pet_orders_card_amounts_check;
ALTER TABLE public.pet_orders ADD CONSTRAINT pet_orders_card_amounts_check
  CHECK (referral_discount_usd_cents >= 0
     AND (amount_paid_usd_cents IS NULL OR amount_paid_usd_cents >= 0)
     AND (tax_usd_cents IS NULL OR tax_usd_cents >= 0)
     AND (refunded_usd_cents IS NULL OR refunded_usd_cents >= 0));

-- Each method's own fields. A card order: priced in cents (price and shipping
-- set, no sats), created with its Checkout Session, no Lightning invoice, no
-- sats recorded as paid. A Lightning order: no Stripe or card fields.
ALTER TABLE public.pet_orders DROP CONSTRAINT IF EXISTS pet_orders_payment_method_fields_check;
ALTER TABLE public.pet_orders ADD CONSTRAINT pet_orders_payment_method_fields_check
  CHECK (
    CASE payment_method
      WHEN 'card' THEN
        price_usd_cents IS NOT NULL AND shipping_usd_cents IS NOT NULL
        AND stripe_checkout_session_id IS NOT NULL
        AND payment_hash IS NULL AND payment_request IS NULL
        AND device_price_sats = 0 AND shipping_price_sats = 0 AND total_price_sats = 0
        AND amount_paid_sats IS NULL
      ELSE
        stripe_checkout_session_id IS NULL AND stripe_payment_intent_id IS NULL
        AND amount_paid_usd_cents IS NULL AND tax_usd_cents IS NULL
        AND refunded_usd_cents IS NULL AND refunded_at IS NULL
        AND dispute_status IS NULL AND disputed_at IS NULL
        AND referral_discount_usd_cents = 0
    END
  );

-- A Lightning order has its invoice's payment hash. Added NOT VALID, then
-- validated only if every existing row passes: an old row without a hash
-- (if there is one) is left as it is, and every new or changed row must pass.
ALTER TABLE public.pet_orders DROP CONSTRAINT IF EXISTS pet_orders_lightning_hash_check;
ALTER TABLE public.pet_orders ADD CONSTRAINT pet_orders_lightning_hash_check
  CHECK (payment_method <> 'lightning' OR payment_hash IS NOT NULL) NOT VALID;
DO $$
BEGIN
  ALTER TABLE public.pet_orders VALIDATE CONSTRAINT pet_orders_lightning_hash_check;
EXCEPTION WHEN check_violation THEN
  RAISE NOTICE 'pet_orders_lightning_hash_check left NOT VALID: an existing Lightning order has no payment_hash';
END $$;

COMMENT ON COLUMN public.pet_orders.payment_method IS 'lightning (a sats invoice) or card (Stripe Checkout, priced in US cents).';
COMMENT ON COLUMN public.pet_orders.referral_discount_usd_cents IS 'Card orders: the friend discount in US cents (0 when none).';
COMMENT ON COLUMN public.pet_orders.amount_paid_usd_cents IS 'Card orders: what Stripe reports paid for the order (price and shipping, tax excluded), in US cents.';
COMMENT ON COLUMN public.pet_orders.tax_usd_cents IS 'Card orders: sales tax collected by Stripe Tax, in US cents (kept apart from the price).';
COMMENT ON COLUMN public.pet_orders.stripe_checkout_session_id IS 'Card orders: the Stripe Checkout Session (cs_...). Unique.';
COMMENT ON COLUMN public.pet_orders.stripe_payment_intent_id IS 'Card orders: the Stripe PaymentIntent (pi_...), recorded with the payment. Unique.';
COMMENT ON COLUMN public.pet_orders.refunded_usd_cents IS 'Card orders: total refunded in Stripe, in US cents.';
COMMENT ON COLUMN public.pet_orders.refunded_at IS 'Card orders: when the first refund was recorded.';
COMMENT ON COLUMN public.pet_orders.dispute_status IS 'Card orders: the Stripe dispute status (set when a dispute is opened; kept after it closes).';
COMMENT ON COLUMN public.pet_orders.disputed_at IS 'Card orders: when a dispute was first recorded.';

-- --------------------------------------------------------------------------
-- 2. stripe_events: the webhook's event log (idempotency). Server-only: RLS
--    on, no policies, no grants to anon/authenticated.
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.stripe_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  CHECK (id ~ '^evt_[A-Za-z0-9_]{1,250}$')
);
ALTER TABLE public.stripe_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stripe_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.stripe_events TO service_role;
COMMENT ON TABLE public.stripe_events IS 'Stripe webhook events seen (id) and processed (processed_at). Service role only.';

-- --------------------------------------------------------------------------
-- 3. The reward rule: one rule, branching on the payment method. A card
--    order needs a recorded USD payment covering its total, no refund, no
--    dispute, and to have shipped. 'not_shipped' means undecided: the callers
--    write no row, so the decision is made when the order ships.
-- --------------------------------------------------------------------------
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
REVOKE ALL ON FUNCTION public._referral_ineligible_reason(pet_orders) FROM PUBLIC, anon, authenticated;

-- --------------------------------------------------------------------------
-- 4. The automatic payout: as 20261225040000_usd_pricing.sql, plus
--    'not_shipped' (a card order that hasn't shipped) is undecided, no row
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
  -- A card order that hasn't shipped: not decided yet, no row
  IF v_skip = 'not_shipped' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_shipped');
  END IF;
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
-- 5. Admin release of a held reward: as 20261225040000_usd_pricing.sql, plus
--    a card order that hasn't shipped can't be released yet (left held)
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
  IF v_skip = 'not_shipped' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_shipped');
  END IF;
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
