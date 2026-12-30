-- Exact approved-member counts for the new-job audience sheet
-- ("Who can see this?"), for the poster's own groups.
--
-- The page used to count group_members rows it could read, but RLS only
-- shows a parent their children's own rows in a group the parent hasn't
-- joined (20261122010000), and one API response is capped at 1000 rows, so
-- counts came out low. This counts in the database instead.
--
-- Authorization: a count is returned only for a group in which the caller,
-- or an active connected child of the caller (ganamos_review_actor, the
-- same check the review functions use), is an approved member. Any other id
-- returns no row, so group sizes never leak to outsiders. At most 100 ids
-- are looked at; the rest are ignored.

CREATE OR REPLACE FUNCTION public.get_audience_group_counts(p_group_ids UUID[])
RETURNS TABLE (group_id UUID, member_count BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH ids AS (
    SELECT DISTINCT x.id
    FROM unnest((COALESCE(p_group_ids, '{}'::UUID[]))[1:100]) AS x(id)
    WHERE x.id IS NOT NULL
  ),
  allowed AS (
    SELECT ids.id
    FROM ids
    WHERE auth.uid() IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM group_members v
        WHERE v.group_id = ids.id
          AND v.status = 'approved'
          AND (
            v.user_id = auth.uid()
            OR (
              v.user_id IN (
                SELECT ca.connected_user_id FROM connected_accounts ca
                WHERE ca.primary_user_id = auth.uid()
              )
              -- the child is still connected and active
              AND public.ganamos_review_actor(v.user_id) = v.user_id
            )
          )
      )
  )
  SELECT a.id,
         (SELECT COUNT(*) FROM group_members m WHERE m.group_id = a.id AND m.status = 'approved')
  FROM allowed a;
$$;

REVOKE ALL ON FUNCTION public.get_audience_group_counts(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_audience_group_counts(UUID[]) TO authenticated;
