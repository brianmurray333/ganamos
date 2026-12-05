-- Unpaired pets seen recently, keyed by a hash of the public IP address they
-- called from. The Connect Pet sheet asks "is a pet waiting on my network?"
-- (same public IP: same home Wi-Fi behind one router) so it can move on to
-- the code step by itself once the pet is online.
--
-- PRIVACY / SECURITY
-- * Only an HMAC of the IP is stored (key held by the server), never the IP
--   or the pet's pairing code. Rows only say "something unpaired called from
--   this network at this time".
-- * A match is a hint for the screen, never a pairing: the person still types
--   the code shown on the pet. Neighbours behind one shared address (some
--   apartment buildings, mobile networks) only get the hint, not a pet.
-- * Service role only: RLS on with no policies, and no grants to app users.

CREATE TABLE IF NOT EXISTS public.pet_sightings (
  ip_hash   TEXT PRIMARY KEY,
  last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.pet_sightings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pet_sightings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pet_sightings TO service_role;
