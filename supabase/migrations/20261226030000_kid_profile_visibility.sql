-- Kid profiles are visible only to the kid's parents and the people they
-- share a group with.
--
-- BUG: "Users can view all profiles" (USING true) let anyone, signed in or
-- not, read every kid account's row: name, username, avatar (and the rest of
-- the row), e.g. through the username search when posting a job.
--
-- The rule: a kid's profile is visible to you only if they're your kid, or
-- you're in a group with them. Adult profiles stay readable as before.
--
-- A kid account is a managed child login (@ganamos.app, created by a parent
-- through /api/child-account; the same test remove_kid_account and the
-- referral functions use). A kid row is readable by:
--   * the kid's linked parents: a connected_accounts row (primary_user_id =
--     the caller). Co-parents in a family have one too (via_family links,
--     20261215000000_family_parents_share_kids), and are in the family group.
--   * anyone who shares a group with the kid (both approved members), and an
--     approved admin of a group the kid has asked to join (to review it).
--   * the poster of a job (not deleted) the kid was assigned, submitted a
--     fix to or fixed: they hired the kid, and review and pay them.
--   * a parent acting as one of their kids: the app keeps the parent's own
--     session when it switches to a kid (activeUserId), so auth.uid() is the
--     parent and the kid's groupmates are visible to them through the kid.
--   * the service role (bypasses RLS).
-- Signed out (anon) sees no kid row.
--
-- How: a RESTRICTIVE policy, so it holds whatever permissive SELECT policies
-- the table has (here or added by hand in a project): a row must pass it AND
-- one permissive policy. The check is a SECURITY DEFINER function with a
-- pinned search_path; it reads profiles, connected_accounts and
-- group_members as the owner, so the policies on those tables (which read
-- profiles/group_members themselves) can't recurse into this one.

CREATE OR REPLACE FUNCTION public.ganamos_is_kid_email(p_email TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT COALESCE(lower(btrim(p_email)) LIKE '%@ganamos.app', FALSE);
$$;

CREATE OR REPLACE FUNCTION public.ganamos_can_view_profile(p_target UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH viewer AS (
    -- The caller, and the kids they're a linked parent of (whom they can act as)
    SELECT auth.uid() AS id WHERE auth.uid() IS NOT NULL
    UNION
    SELECT ca.connected_user_id FROM connected_accounts ca
    WHERE auth.uid() IS NOT NULL AND ca.primary_user_id = auth.uid()
  )
  SELECT CASE
    WHEN p_target IS NULL THEN FALSE
    -- Not a kid account: readable, as before
    WHEN NOT EXISTS (
      SELECT 1 FROM profiles p WHERE p.id = p_target AND public.ganamos_is_kid_email(p.email)
    ) THEN TRUE
    -- The kid themself, or the caller's own (linked) kid
    WHEN EXISTS (SELECT 1 FROM viewer v WHERE v.id = p_target) THEN TRUE
    -- In a group with the kid (or reviewing the kid's request to join one)
    -- The poster of a (not deleted) job the kid was assigned, submitted a
    -- fix to or fixed: they hired the kid and review and pay them
    WHEN EXISTS (
      SELECT 1
      FROM posts po
      JOIN viewer v ON v.id = po.user_id
      WHERE po.deleted_at IS NULL
        AND (
          po.assigned_to = p_target
          OR po.fixed_by = p_target
          OR po.submitted_fix_by_id = p_target::text
        )
    ) THEN TRUE
    ELSE EXISTS (
      SELECT 1
      FROM group_members mine
      JOIN viewer v ON v.id = mine.user_id
      JOIN group_members theirs ON theirs.group_id = mine.group_id
      WHERE theirs.user_id = p_target
        AND mine.status = 'approved'
        AND (
          theirs.status = 'approved'
          OR (theirs.status = 'pending' AND mine.role = 'admin')
        )
    )
  END;
$$;

-- Policies run with the caller's rights, so the roles that read profiles
-- through PostgREST need EXECUTE. The function answers only for the caller.
REVOKE ALL ON FUNCTION public.ganamos_is_kid_email(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ganamos_is_kid_email(TEXT) TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.ganamos_can_view_profile(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ganamos_can_view_profile(UUID) TO anon, authenticated, service_role;

DROP POLICY IF EXISTS "Kid profiles only for their parents and groupmates" ON profiles;
CREATE POLICY "Kid profiles only for their parents and groupmates" ON profiles
  AS RESTRICTIVE
  FOR SELECT
  USING (
    -- Adults pass on the row itself (the ganamos_is_kid_email test, written
    -- out so it's a plain expression); only kid rows pay for the lookup
    COALESCE(lower(btrim(email)) NOT LIKE '%@ganamos.app', TRUE)
    OR public.ganamos_can_view_profile(id)
  );

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles'
             AND policyname = 'Users can view all profiles') THEN
    COMMENT ON POLICY "Users can view all profiles" ON profiles IS
      'Permissive read; kid rows are narrowed by the restrictive policy "Kid profiles only for their parents and groupmates".';
  END IF;
END $$;
