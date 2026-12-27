-- get_my_profiles: co-parents see each other's full profile row.
--
-- 20261226040000 returns the caller's own row and the rows of the accounts
-- they're a linked parent of (connected_accounts). This adds the caller's
-- co-parents: another user who is an approved admin of a family group
-- (groups.kind = 'family') in which the caller is also an approved admin.
-- Co-parents share the family's kids and may see each other's balance.
--
-- Not a co-parent: a plain member of the family (role 'member', e.g. a kid),
-- a pending admin (either side), or an admin of an ordinary group
-- (kind 'group').
--
-- Rows only; nothing else changes. Callers that act on a row (switching to
-- an account, deleting a kid) check connected_accounts themselves and pass
-- the ids they found, so a co-parent's row never reads as a kid's.
--
-- Same contract as before: SECURITY DEFINER with a pinned search_path,
-- answers only for auth.uid() (signed out: nothing), p_ids narrows it, and
-- only authenticated and service_role may call it.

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
      -- Your linked accounts (your kids)
      OR EXISTS (
        SELECT 1 FROM public.connected_accounts ca
        WHERE ca.primary_user_id = auth.uid()
          AND ca.connected_user_id = p.id
      )
      -- Your co-parents: approved admins of a family you're an approved admin of
      OR EXISTS (
        SELECT 1
        FROM public.group_members mine
        JOIN public.groups g ON g.id = mine.group_id AND g.kind = 'family'
        JOIN public.group_members theirs ON theirs.group_id = mine.group_id
        WHERE mine.user_id = auth.uid()
          AND mine.role = 'admin'
          AND mine.status = 'approved'
          AND theirs.user_id = p.id
          AND theirs.role = 'admin'
          AND theirs.status = 'approved'
      )
    );
$$;

REVOKE ALL ON FUNCTION public.get_my_profiles(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_profiles(UUID[]) TO authenticated, service_role;
