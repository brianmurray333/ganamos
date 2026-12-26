-- get_my_profiles: the full profile rows the signed-in user may see, every
-- column: their own, and those of the accounts they're a linked parent of
-- (connected_accounts, as primary_user_id; a co-parent's family links count,
-- as they do for switching to a kid).
--
-- The app reads its own row and its kids' rows (email, balance, pet_coins,
-- ...) through this (lib/my-profiles.ts). Pass p_ids to narrow it to those
-- rows; an id the caller can't see is left out. Signed out (no auth.uid()):
-- nothing.
--
-- SECURITY DEFINER with a pinned search_path: it reads profiles and
-- connected_accounts as their owner, and answers only for auth.uid().

CREATE OR REPLACE FUNCTION public.get_my_profiles(p_ids UUID[] DEFAULT NULL)
RETURNS SETOF public.profiles
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.*
  FROM public.profiles p
  WHERE auth.uid() IS NOT NULL
    AND (p_ids IS NULL OR p.id = ANY (p_ids))
    AND (
      p.id = auth.uid()
      OR EXISTS (
        SELECT 1 FROM public.connected_accounts ca
        WHERE ca.primary_user_id = auth.uid()
          AND ca.connected_user_id = p.id
      )
    );
$$;

REVOKE ALL ON FUNCTION public.get_my_profiles(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_profiles(UUID[]) TO authenticated, service_role;
