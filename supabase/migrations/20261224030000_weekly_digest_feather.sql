-- The weekly family digest and "A feather in your cap".
--
-- Every Monday morning (the family's time zone, UTC when unknown) each parent
-- gets an email about their kids' week, and the kid(s) who earned the most
-- sats get the exclusive 'feather' accessory for their pet's cap. All of it is
-- done by the cron in app/api/cron/weekly-digest (lib/weekly-digest.ts,
-- lib/feather.ts) with the service role.
--
--   weekly_digests     one row per family per week, claimed before any email
--                      goes out, so a retry never sends twice
--   feather_awards     one row per kid per week won (unique), so a retry never
--                      awards twice; kids can win many weeks (count = rows)
--   email_preferences  a parent's "Turn it off" for this digest only, and the
--                      opaque token the email's link carries
--   pet_outfits.feather_on  the kid's switch for the feather, worn on top of
--                      their head item (NULL until first awarded, then true)
--   groups.timezone    the family's IANA time zone (NULL: UTC)
--
-- Server-only tables: RLS on, no policies, no grants to anon/authenticated.
-- Additive. Apply before deploying the code that reads these.

-- --------------------------------------------------------------------------
-- 1. The family's time zone (the digest's week runs Monday-Sunday in it)
-- --------------------------------------------------------------------------
ALTER TABLE public.groups ADD COLUMN IF NOT EXISTS timezone TEXT;
ALTER TABLE public.groups DROP CONSTRAINT IF EXISTS groups_timezone_check;
ALTER TABLE public.groups ADD CONSTRAINT groups_timezone_check
  CHECK (timezone IS NULL OR (char_length(timezone) BETWEEN 1 AND 64));
COMMENT ON COLUMN public.groups.timezone IS 'IANA time zone of a family (e.g. America/New_York) for the weekly digest; NULL or unknown names mean UTC.';

-- --------------------------------------------------------------------------
-- 2. The feather: owned like the ambassador rosette (a price-0 purchase that
--    pet_shop_buy can never make, since it refuses a price <= 0), switched
--    on or off by the kid on top of whatever head item they wear
-- --------------------------------------------------------------------------
ALTER TABLE public.pet_shop_purchases DROP CONSTRAINT IF EXISTS pet_shop_purchases_price_check;
ALTER TABLE public.pet_shop_purchases DROP CONSTRAINT IF EXISTS pet_shop_purchases_price_ambassador_check;
ALTER TABLE public.pet_shop_purchases DROP CONSTRAINT IF EXISTS pet_shop_purchases_price_exclusive_check;
ALTER TABLE public.pet_shop_purchases ADD CONSTRAINT pet_shop_purchases_price_exclusive_check
  CHECK ((item_id IN ('ambassador', 'feather') AND price = 0) OR (item_id NOT IN ('ambassador', 'feather') AND price > 0));

ALTER TABLE public.pet_outfits ADD COLUMN IF NOT EXISTS feather_on BOOLEAN;
COMMENT ON COLUMN public.pet_outfits.feather_on IS 'Whether the kid wears their feather (on top of item_id). NULL until first awarded; set true then.';

-- --------------------------------------------------------------------------
-- 3. feather_awards: one per kid per week won
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.feather_awards (
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  -- Monday of the week won (the family's time zone)
  week_start DATE NOT NULL,
  sats INTEGER NOT NULL CHECK (sats >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Set when the kid's pet confirms it showed the award (X-Feather-Seen)
  seen_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, week_start)
);
CREATE INDEX IF NOT EXISTS feather_awards_unseen_idx
  ON public.feather_awards (user_id, created_at DESC) WHERE seen_at IS NULL;

-- --------------------------------------------------------------------------
-- 4. weekly_digests: one per family per week (the idempotency key)
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.weekly_digests (
  family_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  week_start DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'failed', 'no_kids', 'no_recipients')),
  total_jobs INTEGER NOT NULL DEFAULT 0 CHECK (total_jobs >= 0),
  total_sats BIGINT NOT NULL DEFAULT 0 CHECK (total_sats >= 0),
  top_earner_ids UUID[] NOT NULL DEFAULT '{}',
  emails_sent INTEGER NOT NULL DEFAULT 0,
  emails_failed INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  PRIMARY KEY (family_id, week_start)
);

-- --------------------------------------------------------------------------
-- 5. email_preferences: per parent, the digest on/off and its link token
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.email_preferences (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  weekly_digest BOOLEAN NOT NULL DEFAULT TRUE,
  unsubscribe_token TEXT NOT NULL UNIQUE CHECK (char_length(unsubscribe_token) BETWEEN 16 AND 64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.feather_awards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.weekly_digests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.feather_awards FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.weekly_digests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.email_preferences FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.feather_awards TO service_role;
GRANT ALL ON public.weekly_digests TO service_role;
GRANT ALL ON public.email_preferences TO service_role;
