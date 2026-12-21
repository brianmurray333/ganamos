-- Pet shop payouts, hardened after a security review (before launch; the
-- tables hold no rows yet).
--
-- One donation is in flight at a time, across all servers. Its life:
--   owed → paying   (claimed; nothing sent yet, no invoice saved)
--        → sending  (invoice checked and its payment hash saved BEFORE paying)
--        → paid | owed (retry later) | failed | review (a person decides)
-- Because the hash is saved before anything is sent, a run that dies
-- mid-payment can be settled later by asking LND about that hash, instead of
-- leaving it ambiguous. The daily cap is enforced inside the claim, counting
-- everything paid or in flight in the last 24 hours.

ALTER TABLE public.pet_shop_donations DROP CONSTRAINT IF EXISTS pet_shop_donations_status_check;
ALTER TABLE public.pet_shop_donations ADD CONSTRAINT pet_shop_donations_status_check
  CHECK (status IN ('owed', 'paying', 'sending', 'paid', 'failed', 'review'));
-- Where the sats really go: OpenSats' published address is custodial
-- (npub.cash) and not tied to a named fund
ALTER TABLE public.pet_shop_donations ALTER COLUMN recipient SET DEFAULT 'opensats';
CREATE UNIQUE INDEX IF NOT EXISTS pet_shop_donations_one_in_flight
  ON public.pet_shop_donations ((TRUE)) WHERE status IN ('paying', 'sending');

DROP FUNCTION IF EXISTS public.pet_shop_claim_donations(INTEGER);

-- Claims the oldest due donation, if none is in flight and paying it keeps
-- the last 24 hours (paid + in flight) within p_daily_cap and it is no more
-- than p_max_amount. Returns no row otherwise. A claim is an attempt.
CREATE OR REPLACE FUNCTION public.pet_shop_claim_donation(p_daily_cap INTEGER, p_max_amount INTEGER)
RETURNS SETOF pet_shop_donations
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_row pet_shop_donations%ROWTYPE;
  v_day BIGINT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('pet_shop_donation_claim'));
  IF EXISTS (SELECT 1 FROM pet_shop_donations WHERE status IN ('paying', 'sending')) THEN
    RETURN;
  END IF;
  SELECT * INTO v_row FROM pet_shop_donations
  WHERE status = 'owed' AND next_attempt_at <= NOW()
  ORDER BY created_at
  LIMIT 1
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v_row.amount > COALESCE(p_max_amount, 0) THEN
    UPDATE pet_shop_donations SET status = 'review', last_error = 'Amount above the per-payment limit'
    WHERE id = v_row.id AND status = 'owed';
    RETURN;
  END IF;
  SELECT COALESCE(SUM(amount), 0) INTO v_day FROM pet_shop_donations
  WHERE status IN ('paid', 'paying', 'sending')
    AND COALESCE(paid_at, claimed_at) >= NOW() - INTERVAL '24 hours';
  IF v_day + v_row.amount > COALESCE(p_daily_cap, 0) THEN
    RETURN;   -- over today's cap: it waits (no attempt used)
  END IF;
  RETURN QUERY
  UPDATE pet_shop_donations
  SET status = 'paying', claimed_at = NOW(), attempts = attempts + 1,
      payment_request = NULL, payment_hash = NULL, payment_preimage = NULL
  WHERE id = v_row.id AND status = 'owed'
  RETURNING *;
END;
$$;

-- paying → sending, with the checked invoice and its payment hash (hex),
-- saved before the payment is sent
CREATE OR REPLACE FUNCTION public.pet_shop_mark_sending(
  p_id UUID,
  p_lightning_address TEXT,
  p_payment_request TEXT,
  p_payment_hash TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_rows INTEGER;
BEGIN
  IF p_payment_request IS NULL OR p_payment_hash IS NULL OR p_payment_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'pet_shop_mark_sending: invoice and hex payment hash required';
  END IF;
  UPDATE pet_shop_donations
  SET status = 'sending', lightning_address = p_lightning_address,
      payment_request = p_payment_request, payment_hash = p_payment_hash
  WHERE id = p_id AND status = 'paying';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$$;

DROP FUNCTION IF EXISTS public.pet_shop_finish_donation(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ);

-- Ends an in-flight donation (paying or sending): paid (with the preimage),
-- owed (retry at p_next_attempt_at; only allowed when nothing can have been
-- sent, which the caller decides from LND), failed, or review.
CREATE OR REPLACE FUNCTION public.pet_shop_finish_donation(
  p_id UUID,
  p_status TEXT,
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
  IF p_status NOT IN ('paid', 'owed', 'failed', 'review') THEN
    RAISE EXCEPTION 'pet_shop_finish_donation: bad status %', p_status;
  END IF;
  UPDATE pet_shop_donations
  SET status = p_status,
      payment_preimage = COALESCE(p_payment_preimage, payment_preimage),
      last_error = p_error,
      next_attempt_at = COALESCE(p_next_attempt_at, next_attempt_at),
      paid_at = CASE WHEN p_status = 'paid' THEN NOW() ELSE paid_at END
  WHERE id = p_id AND status IN ('paying', 'sending')
    AND (p_status <> 'paid' OR payment_hash IS NOT NULL);
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.pet_shop_claim_donation(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pet_shop_mark_sending(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pet_shop_finish_donation(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pet_shop_claim_donation(INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.pet_shop_mark_sending(UUID, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.pet_shop_finish_donation(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) TO service_role;
