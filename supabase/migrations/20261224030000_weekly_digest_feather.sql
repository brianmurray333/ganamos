-- The weekly family digest and "A feather in your cap".
--
-- Every Sunday at 12:00 noon (the family's time zone, America/Los_Angeles
-- when unknown) each parent gets an email about their kids' week (the 7 days
-- ending then), and the kid(s) who earned the most sats that week get the
-- exclusive 'feather' accessory for their pet's cap. A week is keyed by that
-- Sunday's date (week_ending). All of it is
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
--   groups.timezone    the family's IANA time zone (NULL: America/Los_Angeles)
--   weekly_digest_game_bests()  each kid's weekly best per game and earlier
--                      best, aggregated in SQL (no response-size truncation)
--
-- Server-only tables: RLS on, no policies, no grants to anon/authenticated.
-- Additive. Apply before deploying the code that reads these.

-- --------------------------------------------------------------------------
-- 1. The family's time zone (the digest's week ends Sunday noon in it)
-- --------------------------------------------------------------------------
ALTER TABLE public.groups ADD COLUMN IF NOT EXISTS timezone TEXT;
ALTER TABLE public.groups DROP CONSTRAINT IF EXISTS groups_timezone_check;
ALTER TABLE public.groups ADD CONSTRAINT groups_timezone_check
  CHECK (timezone IS NULL OR (char_length(timezone) BETWEEN 1 AND 64));
COMMENT ON COLUMN public.groups.timezone IS 'IANA time zone of a family (e.g. America/New_York) for the weekly digest; NULL or unknown names mean America/Los_Angeles.';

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
  -- The week won: the Sunday (family's time zone) whose noon ended it
  week_ending DATE NOT NULL,
  sats INTEGER NOT NULL CHECK (sats >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Set when the kid's pet confirms it showed the award (X-Feather-Seen)
  seen_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, week_ending)
);
CREATE INDEX IF NOT EXISTS feather_awards_unseen_idx
  ON public.feather_awards (user_id, created_at DESC) WHERE seen_at IS NULL;

-- --------------------------------------------------------------------------
-- 4. weekly_digests: one per family per week (the idempotency key)
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.weekly_digests (
  family_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  -- The Sunday (family's time zone) whose noon ended the week
  week_ending DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'failed', 'no_kids', 'no_recipients')),
  total_jobs INTEGER NOT NULL DEFAULT 0 CHECK (total_jobs >= 0),
  total_sats BIGINT NOT NULL DEFAULT 0 CHECK (total_sats >= 0),
  top_earner_ids UUID[] NOT NULL DEFAULT '{}',
  emails_sent INTEGER NOT NULL DEFAULT 0,
  emails_failed INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  PRIMARY KEY (family_id, week_ending)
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

-- --------------------------------------------------------------------------
-- 6. Game bests for the digest's "New high score": per kid and game they
--    played in [p_start, p_end), the best score then and their best before
--    p_start (NULL: never played it before). One row per kid and game, so
--    the answer is never cut short by the API's response size.
-- --------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS flappy_bird_game_user_game_created_idx
  ON public.flappy_bird_game (user_id, game, created_at);

CREATE OR REPLACE FUNCTION public.weekly_digest_game_bests(p_user_ids UUID[], p_start TIMESTAMPTZ, p_end TIMESTAMPTZ)
RETURNS TABLE (user_id UUID, game TEXT, week_best INTEGER, prior_best INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH week AS (
    SELECT s.user_id, COALESCE(s.game, 'flappy') AS game, MAX(s.score)::INTEGER AS week_best
    FROM flappy_bird_game s
    WHERE s.user_id = ANY(p_user_ids) AND s.created_at >= p_start AND s.created_at < p_end
    GROUP BY 1, 2
  )
  SELECT w.user_id, w.game, w.week_best,
         (SELECT MAX(e.score)::INTEGER FROM flappy_bird_game e
          WHERE e.user_id = w.user_id AND COALESCE(e.game, 'flappy') = w.game AND e.created_at < p_start) AS prior_best
  FROM week w
$$;

REVOKE ALL ON FUNCTION public.weekly_digest_game_bests(UUID[], TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.weekly_digest_game_bests(UUID[], TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;
