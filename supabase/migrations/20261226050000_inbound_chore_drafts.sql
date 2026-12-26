-- Text a chore, then pick its reward.
--
-- A parent texts a job title; nothing is posted or reserved. The server keeps
-- a short-lived draft and replies with a menu of four rewards. The parent
-- answers 1-4; the draft is claimed once and posted through the usual
-- create_post_atomic path with the amount for that digit (a fixed map in
-- lib/inbound/chores.ts, never read from the text).
--
--   inbound_chore_drafts    at most ONE pending draft per parent (UNIQUE
--                           user_id: a new title replaces it), bound to the
--                           verified number that texted it, 30 minutes long.
--                           Claimed with a conditional UPDATE
--                           (claimed_at IS NULL AND expires_at > now), so two
--                           replies can't both post; the post id is fixed when
--                           the draft is made, so even a second claim could
--                           not create a second post (posts.id is the key).
--                           Refused for balance, the claim is released so the
--                           parent can top up and answer again (3 times).
--   inbound_chore_messages  + 'drafted' (a title, menu sent) and 'expired'
--                           (a digit with no usable draft) statuses, and
--                           draft_id: set on a digit reply that claimed a
--                           draft. The per-parent limits count every message
--                           except those (the draft itself already counted).
--
-- Server-only like the other inbound tables: RLS on, no policies, nothing
-- granted to anon or authenticated; the service role reads and writes after
-- the webhook's signature and the sender's verified number are checked.
--
-- Additive; existing rows still satisfy the widened status check. Apply
-- before deploying the code.

-- --------------------------------------------------------------------------
-- 1. inbound_chore_drafts
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.inbound_chore_drafts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- One pending draft per parent
  user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  family_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  -- The verified number that texted the title; only it can answer
  phone_e164 TEXT NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 50),
  description TEXT NOT NULL CHECK (char_length(description) BETWEEN 1 AND 500),
  assigned_to UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  -- Fixed up front: the post this draft becomes, at most once
  post_id UUID NOT NULL,
  -- The text that made it (audit)
  message_id UUID REFERENCES public.inbound_chore_messages(id) ON DELETE SET NULL,
  -- Answers refused for balance so far (the app uses it up at 3)
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
  -- Set by the claim; NULL again only if posting was refused for balance
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  CHECK (expires_at > created_at AND expires_at <= created_at + INTERVAL '30 minutes')
);
CREATE INDEX IF NOT EXISTS inbound_chore_drafts_expires_idx ON public.inbound_chore_drafts (expires_at);
COMMENT ON TABLE public.inbound_chore_drafts IS 'A texted chore waiting for its reward (1-4 reply), one per parent, 30 minutes, claimed once. Service role only.';

ALTER TABLE public.inbound_chore_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inbound_chore_drafts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.inbound_chore_drafts TO service_role;

-- --------------------------------------------------------------------------
-- 2. inbound_chore_messages: new statuses and the answered draft
-- --------------------------------------------------------------------------
ALTER TABLE public.inbound_chore_messages DROP CONSTRAINT IF EXISTS inbound_chore_messages_status_check;
ALTER TABLE public.inbound_chore_messages ADD CONSTRAINT inbound_chore_messages_status_check CHECK (status IN (
  'received', 'posted', 'insufficient_balance', 'rate_limited', 'unknown_sender',
  'not_parent', 'auth_failed', 'too_long', 'empty', 'ignored', 'failed',
  'drafted', 'expired'
));

-- No foreign key on purpose: drafts are deleted once used, and the mark must
-- stay so the limits keep excluding the reply
ALTER TABLE public.inbound_chore_messages ADD COLUMN IF NOT EXISTS draft_id UUID;
