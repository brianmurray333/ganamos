-- Text or email a chore.
--
-- A parent texts (Twilio) or emails (Resend inbound) a chore; it is posted
-- right away to their family with the default reward, through the same
-- create_post_atomic every other post uses (no new money path here).
--
-- Three server-only tables (RLS on, no policies, nothing granted to anon or
-- authenticated; reads and writes go through the service role after the API
-- has checked who is asking):
--
--   parent_phones           a parent's VERIFIED phone number, the only way a
--                           text is matched to an account. Not a profiles
--                           column on purpose: profiles rows are updatable by
--                           their owner, and a number must never be set
--                           without proving it with a code.
--   phone_verifications     6-digit codes (stored hashed) sent to prove a
--                           number; also the record the send limits count.
--                           Rows are written only by
--                           reserve_phone_verification (limits + insert in
--                           one locked transaction; service role only).
--   inbound_chore_messages  every inbound text / email once (UNIQUE on the
--                           provider's message id), so a webhook retry never
--                           posts twice; also what the per-parent limits
--                           (10 an hour, 30 a day) count.
--
-- Additive; nothing existing changes. Apply before deploying the code.

-- --------------------------------------------------------------------------
-- 1. parent_phones
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.parent_phones (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  phone_e164 TEXT NOT NULL UNIQUE CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE public.parent_phones IS 'A parent''s verified phone (E.164) for texting in chores. Written only after a code sent to it is confirmed (app/api/user/phone). Service role only.';

ALTER TABLE public.parent_phones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.parent_phones FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.parent_phones TO service_role;

-- --------------------------------------------------------------------------
-- 2. phone_verifications
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.phone_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  phone_e164 TEXT NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  -- sha256 of (id, user, phone, code): never the code itself
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS phone_verifications_user_idx ON public.phone_verifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS phone_verifications_phone_idx ON public.phone_verifications (phone_e164, created_at DESC);
COMMENT ON TABLE public.phone_verifications IS 'Codes sent to verify a parent phone (hashed, 10 min, 5 tries). Service role only.';

ALTER TABLE public.phone_verifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.phone_verifications FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.phone_verifications TO service_role;

-- reserve_phone_verification: check the send limits and record the code in
-- ONE transaction, serialized per user and per destination number, so
-- parallel requests can't each see room under a limit and all send. The
-- caller texts the code only after this returns ok.
--   3 an hour and 6 a day per user; 5 a day per number (whoever asks).
-- Locks are always taken user first, then number: nobody ever holds a number
-- lock while waiting for a user lock, so two requests can't deadlock.
CREATE OR REPLACE FUNCTION public.reserve_phone_verification(
  p_id UUID,
  p_user_id UUID,
  p_phone TEXT,
  p_code_hash TEXT,
  p_expires_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_hour INTEGER;
  v_user_day INTEGER;
  v_phone_day INTEGER;
BEGIN
  IF p_id IS NULL OR p_user_id IS NULL OR p_phone IS NULL OR p_code_hash IS NULL OR p_expires_at IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'All arguments are required';
  END IF;
  IF p_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid phone number';
  END IF;
  IF p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid code hash';
  END IF;
  -- A code lives at most 15 minutes, whatever the caller asks for
  IF p_expires_at <= NOW() OR p_expires_at > NOW() + INTERVAL '15 minutes' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid expiry';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('phone_verify_user:' || p_user_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('phone_verify_phone:' || p_phone, 0));

  SELECT COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour'),
         COUNT(*)
    INTO v_user_hour, v_user_day
  FROM public.phone_verifications
  WHERE user_id = p_user_id AND created_at > NOW() - INTERVAL '24 hours';

  SELECT COUNT(*) INTO v_phone_day
  FROM public.phone_verifications
  WHERE phone_e164 = p_phone AND created_at > NOW() - INTERVAL '24 hours';

  IF v_user_hour >= 3 OR v_user_day >= 6 OR v_phone_day >= 5 THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'rate_limited');
  END IF;

  INSERT INTO public.phone_verifications (id, user_id, phone_e164, code_hash, attempts, expires_at)
  VALUES (p_id, p_user_id, p_phone, p_code_hash, 0, p_expires_at);

  RETURN jsonb_build_object('ok', TRUE, 'id', p_id);
END;
$$;
REVOKE ALL ON FUNCTION public.reserve_phone_verification(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_phone_verification(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ) TO service_role;

-- --------------------------------------------------------------------------
-- 3. inbound_chore_messages
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.inbound_chore_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel TEXT NOT NULL CHECK (channel IN ('sms', 'email')),
  -- Twilio MessageSid / Resend email id: one row per message, ever
  external_id TEXT NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 200),
  -- Normalized sender (E.164 number or lowercased address)
  sender TEXT CHECK (sender IS NULL OR char_length(sender) <= 320),
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN (
    'received', 'posted', 'insufficient_balance', 'rate_limited', 'unknown_sender',
    'not_parent', 'auth_failed', 'too_long', 'empty', 'ignored', 'failed'
  )),
  post_id UUID REFERENCES public.posts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (channel, external_id)
);
CREATE INDEX IF NOT EXISTS inbound_chore_messages_user_idx ON public.inbound_chore_messages (user_id, created_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS inbound_chore_messages_sender_idx ON public.inbound_chore_messages (sender, created_at DESC);
COMMENT ON TABLE public.inbound_chore_messages IS 'Texted / emailed chores, once per provider message id (idempotency) and the per-parent limits. Service role only.';

ALTER TABLE public.inbound_chore_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inbound_chore_messages FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.inbound_chore_messages TO service_role;
