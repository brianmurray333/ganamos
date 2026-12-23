-- group_members: tighter updates from user sessions.
--
-- 1. The browser roles may update only role and updated_at (all the app's
--    client code changes); status changes go through the server.
-- 2. A trigger refuses changes to id, user_id, group_id, status or
--    created_at from a user session, and role changes in families (those go
--    through /api/family/member).
-- 3. The update policy gets a WITH CHECK.

REVOKE UPDATE ON public.group_members FROM anon, authenticated;
GRANT UPDATE (role, updated_at) ON public.group_members TO authenticated;

CREATE OR REPLACE FUNCTION public.ganamos_guard_member_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Runs as the caller: current_user is the session's role
  IF current_user IN ('authenticated', 'anon') AND (
       NEW.id IS DISTINCT FROM OLD.id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.group_id IS DISTINCT FROM OLD.group_id
    OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  ) THEN
    RAISE EXCEPTION 'only a membership''s role can be changed here' USING ERRCODE = '42501';
  END IF;
  -- Families change only through the server (/api/family/member): a role
  -- there decides who is a parent of whom
  IF current_user IN ('authenticated', 'anon')
     AND NEW.role IS DISTINCT FROM OLD.role
     AND EXISTS (SELECT 1 FROM public.groups g WHERE g.id = NEW.group_id AND g.kind = 'family') THEN
    RAISE EXCEPTION 'family roles change through the app''s server' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.ganamos_guard_member_update() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS group_members_guard_update ON public.group_members;
CREATE TRIGGER group_members_guard_update
  BEFORE UPDATE ON public.group_members
  FOR EACH ROW EXECUTE FUNCTION public.ganamos_guard_member_update();

DROP POLICY IF EXISTS "Group admins can update memberships" ON public.group_members;
CREATE POLICY "Group admins can update memberships" ON public.group_members
  FOR UPDATE
  USING (ganamos_is_group_admin(group_id))
  WITH CHECK (ganamos_is_group_admin(group_id));
