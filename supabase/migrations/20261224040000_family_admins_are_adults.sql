-- A child account is never a family admin.
--
-- Family admins are the family's parents: ganamos_sync_family_links links
-- every approved admin to every kid in the family, so an admin can act for
-- those kids. A child account (anyone who is a connected account, the same
-- test the app's adultCaller uses) must therefore never get that role, on
-- any path: an approved join request, a direct update, or a hand-over.
--
-- New rows and role changes to 'admin' in a family are kept at 'member' for
-- a child account. Rows that are already admin are left as they are (an
-- unrelated update to such a row doesn't change its role).

CREATE OR REPLACE FUNCTION public.group_members_family_admin_adults()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NEW.role = 'admin'
     AND (TG_OP = 'INSERT' OR OLD.role IS DISTINCT FROM 'admin' OR OLD.user_id IS DISTINCT FROM NEW.user_id
          OR OLD.group_id IS DISTINCT FROM NEW.group_id)
     AND EXISTS (SELECT 1 FROM groups g WHERE g.id = NEW.group_id AND g.kind = 'family')
     AND EXISTS (SELECT 1 FROM connected_accounts c WHERE c.connected_user_id = NEW.user_id)
  THEN
    NEW.role := 'member';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.group_members_family_admin_adults() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS group_members_family_admin_adults ON public.group_members;
CREATE TRIGGER group_members_family_admin_adults
  BEFORE INSERT OR UPDATE OF role, user_id, group_id ON public.group_members
  FOR EACH ROW EXECUTE FUNCTION public.group_members_family_admin_adults();
