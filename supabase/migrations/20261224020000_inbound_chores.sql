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
