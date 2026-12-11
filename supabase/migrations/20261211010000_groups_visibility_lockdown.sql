-- Groups are visible only to their members (and parents of members).
--
-- BUG: "Anyone can view groups" (USING true) let anyone, signed in or not,
-- read every group, including its invite_code and group_code. With an
-- invite code anyone can ask to join, and families are now groups.
--
-- Non-members still need a little: the invite page (by invite code, works
-- signed out), Find a group (by the 4-character code, signed in, ordinary
-- groups only) and a group's page before you're approved (by id, signed in).
-- ganamos_group_preview() answers those with id, name, description and
-- member count only, never the codes.

DROP POLICY IF EXISTS "Anyone can view groups" ON groups;
DROP POLICY IF EXISTS "Users can view groups they are members of or search by code" ON groups;

CREATE POLICY "Members and their parents can view groups" ON groups
  FOR SELECT USING (
    created_by = auth.uid()
    OR public.ganamos_caller_in_group(id)
    OR EXISTS (
      SELECT 1
      FROM group_members gm
      JOIN connected_accounts ca ON ca.connected_user_id = gm.user_id
      WHERE gm.group_id = groups.id
        AND ca.primary_user_id = auth.uid()
        AND gm.status = 'approved'
    )
  );

CREATE OR REPLACE FUNCTION public.ganamos_group_preview(
  p_group_id UUID DEFAULT NULL,
  p_group_code TEXT DEFAULT NULL,
  p_invite_code TEXT DEFAULT NULL
)
RETURNS TABLE (id UUID, name VARCHAR, description TEXT, kind TEXT, member_count BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT g.id, g.name, g.description, g.kind,
         (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id AND m.status = 'approved')
  FROM groups g
  WHERE
    -- An invite link: anyone holding it, signed in or not
    (p_invite_code IS NOT NULL AND LENGTH(p_invite_code) >= 8 AND g.invite_code = p_invite_code)
    -- Find a group by code: signed in, ordinary groups only (a family is invite-only)
    OR (p_group_code IS NOT NULL AND auth.uid() IS NOT NULL
        AND g.kind = 'group' AND g.group_code = UPPER(p_group_code))
    -- A group's page by id: signed in; a family only for someone already in it
    OR (p_group_id IS NOT NULL AND auth.uid() IS NOT NULL AND g.id = p_group_id
        AND (g.kind = 'group' OR EXISTS (
          SELECT 1 FROM group_members m WHERE m.group_id = g.id AND m.user_id = auth.uid()
        )))
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.ganamos_group_preview(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ganamos_group_preview(UUID, TEXT, TEXT) TO anon, authenticated;
