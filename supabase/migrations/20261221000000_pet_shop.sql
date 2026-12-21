-- The Satoshi Pet shop: hats and accessories bought with a kid's real sats.
-- Every purchase is a donation to bitcoin developers (OpenSats General
-- Fund): it is recorded here as 'owed' and paid over Lightning by the server
-- (lib/pet-shop/donations.ts) once a Lightning address is configured.
--
-- Server-only: written by the device API through the functions below
-- (service role). A kid and their linked parents can read the kid's
-- purchases; nobody can write them from a user session.

-- What a kid owns: one row per item (an item is bought once)
CREATE TABLE IF NOT EXISTS public.pet_shop_purchases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  device_id UUID REFERENCES devices(id) ON DELETE SET NULL,
  -- The pet's own id for this purchase: a retried request returns the first result
  client_purchase_id UUID NOT NULL,
  item_id TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0),
  transaction_id UUID REFERENCES transactions(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, item_id),
  UNIQUE (user_id, client_purchase_id)
);
CREATE INDEX IF NOT EXISTS pet_shop_purchases_user_idx ON public.pet_shop_purchases (user_id, created_at DESC);

-- The donation each purchase owes. status: owed → paying → paid, or
-- back to owed (retry later) / failed (gave up; needs a person). A row left
-- in 'paying' (the server stopped mid-payment) is never retried
-- automatically, so a payment can't go out twice; it needs a person to check.
CREATE TABLE IF NOT EXISTS public.pet_shop_donations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_id UUID NOT NULL UNIQUE REFERENCES pet_shop_purchases(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK (amount > 0),
  recipient TEXT NOT NULL DEFAULT 'opensats_general_fund',
  status TEXT NOT NULL DEFAULT 'owed' CHECK (status IN ('owed', 'paying', 'paid', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  claimed_at TIMESTAMPTZ,
  lightning_address TEXT,
  payment_request TEXT,
  payment_hash TEXT,
  payment_preimage TEXT,
  last_error TEXT,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pet_shop_donations_due_idx ON public.pet_shop_donations (status, next_attempt_at, created_at);

-- What a kid's pet wears (one item at a time; null = nothing)
CREATE TABLE IF NOT EXISTS public.pet_outfits (
  user_id UUID PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  item_id TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.pet_shop_purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pet_shop_donations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pet_outfits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pet_shop_purchases FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.pet_shop_donations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.pet_outfits FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.pet_shop_purchases TO service_role;
GRANT ALL ON public.pet_shop_donations TO service_role;
GRANT ALL ON public.pet_outfits TO service_role;

-- The kid and the kid's linked parents can read the kid's purchases
GRANT SELECT ON public.pet_shop_purchases TO authenticated;
DROP POLICY IF EXISTS pet_shop_purchases_select_own_or_child ON public.pet_shop_purchases;
CREATE POLICY pet_shop_purchases_select_own_or_child ON public.pet_shop_purchases
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM connected_accounts ca
      WHERE ca.primary_user_id = auth.uid() AND ca.connected_user_id = pet_shop_purchases.user_id
    )
  );

-- Buys an item for a kid, all at once: locks the kid's balance, checks the
-- sats are there (less any pending withdrawals), takes them, and records the
-- purchase, the owed donation, the transaction the parents see, and the
-- outfit (a new item is worn right away). The price comes from the server's
-- catalog (lib/pet-shop/catalog.ts), never from the device. A repeat of the
-- same client purchase id returns the first result without charging again.
-- Coins (pet_coins) go down with the sats, as on a transfer, but not below 0.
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
  v_balance INTEGER;
  v_status TEXT;
  v_after INTEGER;
  v_pending BIGINT;
  v_existing pet_shop_purchases%ROWTYPE;
  v_tx_id UUID := gen_random_uuid();
  v_purchase_id UUID;
  v_rows INTEGER;
BEGIN
  IF p_user_id IS NULL OR p_item_id IS NULL OR p_client_purchase_id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_request');
  END IF;
  IF p_price IS NULL OR p_price <= 0 THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_price');
  END IF;

  -- Serializes every purchase for this kid (and any other balance change)
  SELECT balance, status INTO v_balance, v_status FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'no_profile');
  END IF;
  -- A suspended or deleted account can't spend
  IF COALESCE(v_status, 'active') <> 'active' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'inactive');
  END IF;

  SELECT * INTO v_existing FROM pet_shop_purchases
  WHERE user_id = p_user_id AND client_purchase_id = p_client_purchase_id;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', TRUE, 'repeat', TRUE, 'item_id', v_existing.item_id, 'balance', v_balance);
  END IF;

  IF EXISTS (SELECT 1 FROM pet_shop_purchases WHERE user_id = p_user_id AND item_id = p_item_id) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'owned', 'balance', v_balance);
  END IF;

  SELECT COALESCE(SUM(amount), 0) INTO v_pending
  FROM transactions
  WHERE user_id = p_user_id AND type = 'withdrawal' AND status IN ('pending', 'pending_approval');

  IF COALESCE(v_balance, 0) - v_pending < p_price THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'insufficient', 'balance', COALESCE(v_balance, 0) - v_pending);
  END IF;

  UPDATE profiles
  SET balance = balance - p_price,
      pet_coins = GREATEST(COALESCE(pet_coins, 0) - p_price, 0),
      updated_at = NOW()
  WHERE id = p_user_id AND balance >= p_price;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RAISE EXCEPTION 'pet_shop_buy: balance update failed';
  END IF;
  -- The balance guard trigger silently keeps the old balance for callers it
  -- doesn't trust: make sure the sats really came off before recording anything
  SELECT balance INTO v_after FROM profiles WHERE id = p_user_id;
  IF v_after IS DISTINCT FROM v_balance - p_price THEN
    RAISE EXCEPTION 'pet_shop_buy: balance did not change';
  END IF;

  INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
  VALUES (v_tx_id, p_user_id, 'internal', -p_price, 'completed', p_memo, NOW(), NOW());

  INSERT INTO activities (id, user_id, type, related_id, related_table, timestamp, metadata)
  VALUES (gen_random_uuid(), p_user_id, 'internal', v_tx_id, 'transactions', NOW(),
          jsonb_build_object('amount', -p_price, 'memo', p_memo, 'shop_item', p_item_id));

  INSERT INTO pet_shop_purchases (user_id, device_id, client_purchase_id, item_id, price, transaction_id)
  VALUES (p_user_id, p_device_id, p_client_purchase_id, p_item_id, p_price, v_tx_id)
  RETURNING id INTO v_purchase_id;

  INSERT INTO pet_shop_donations (purchase_id, user_id, amount)
  VALUES (v_purchase_id, p_user_id, p_price);

  INSERT INTO pet_outfits (user_id, item_id, updated_at)
  VALUES (p_user_id, p_item_id, NOW())
  ON CONFLICT (user_id) DO UPDATE SET item_id = EXCLUDED.item_id, updated_at = NOW();

  RETURN jsonb_build_object('ok', TRUE, 'repeat', FALSE, 'item_id', p_item_id, 'balance', v_balance - p_price);
END;
$$;

-- Claims up to p_limit owed donations that are due (oldest first) for one
-- payment run: owed → paying. Rows claimed by a concurrent run are skipped.
CREATE OR REPLACE FUNCTION public.pet_shop_claim_donations(p_limit INTEGER)
RETURNS SETOF pet_shop_donations
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  UPDATE pet_shop_donations d
  SET status = 'paying', claimed_at = NOW(), attempts = d.attempts + 1
  WHERE d.id IN (
    SELECT id FROM pet_shop_donations
    WHERE status = 'owed' AND next_attempt_at <= NOW()
    ORDER BY created_at
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 10), 50))
    FOR UPDATE SKIP LOCKED
  )
  RETURNING d.*;
END;
$$;

-- Ends a claimed donation: paid (with the payment's proof), back to owed
-- (try again at p_next_attempt_at), or failed. Only a 'paying' row changes.
CREATE OR REPLACE FUNCTION public.pet_shop_finish_donation(
  p_id UUID,
  p_status TEXT,
  p_lightning_address TEXT DEFAULT NULL,
  p_payment_request TEXT DEFAULT NULL,
  p_payment_hash TEXT DEFAULT NULL,
  p_payment_preimage TEXT DEFAULT NULL,
  p_error TEXT DEFAULT NULL,
  p_next_attempt_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_rows INTEGER;
BEGIN
  IF p_status NOT IN ('paid', 'owed', 'failed') THEN
    RAISE EXCEPTION 'pet_shop_finish_donation: bad status %', p_status;
  END IF;
  UPDATE pet_shop_donations
  SET status = p_status,
      lightning_address = COALESCE(p_lightning_address, lightning_address),
      payment_request = COALESCE(p_payment_request, payment_request),
      payment_hash = COALESCE(p_payment_hash, payment_hash),
      payment_preimage = COALESCE(p_payment_preimage, payment_preimage),
      last_error = p_error,
      next_attempt_at = COALESCE(p_next_attempt_at, next_attempt_at),
      paid_at = CASE WHEN p_status = 'paid' THEN NOW() ELSE paid_at END
  WHERE id = p_id AND status = 'paying';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.pet_shop_buy(UUID, UUID, TEXT, INTEGER, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pet_shop_claim_donations(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pet_shop_finish_donation(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pet_shop_buy(UUID, UUID, TEXT, INTEGER, TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.pet_shop_claim_donations(INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.pet_shop_finish_donation(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ) TO service_role;
