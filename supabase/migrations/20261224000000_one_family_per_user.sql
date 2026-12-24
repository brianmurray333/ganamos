-- One family per person.
--
-- A parent or a kid is an approved member of at most one family (groups of
-- kind 'family'). Enforced here, for every way a membership becomes approved
-- (join approval, invite accept, the iOS review RPC, ganamos_ensure_family):
--
-- - A parent approved into a family moves there: they leave the family they
--   were in, taking the kids they created (their direct links, via_family
--   null) with them. If they created the family they leave and others stay,
--   it passes to a parent still in it (with no parent left, it's wound up).
--   A family left with nobody in it is deleted, unless something still
--   points at it.
-- - A kid can't be approved into a second family; kids move only with the
--   parent who created them.
--
-- ganamos_ensure_family also skips a kid who is already in another family.

CREATE OR REPLACE FUNCTION public.ganamos_one_family()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_is_kid BOOLEAN;
  v_others UUID[];
  v_other UUID;
  v_kid UUID;
  v_heir UUID;
BEGIN
  IF NEW.status IS DISTINCT FROM 'approved' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'approved'
     AND OLD.group_id = NEW.group_id AND OLD.user_id = NEW.user_id THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM groups WHERE id = NEW.group_id AND kind = 'family') THEN
    RETURN NEW;
  END IF;

  -- One change at a time per person
  PERFORM pg_advisory_xact_lock(hashtextextended('ganamos_one_family:' || NEW.user_id::text, 0));

  -- A kid: someone created their account (holds a direct link to them)
  v_is_kid := EXISTS (
    SELECT 1 FROM connected_accounts WHERE connected_user_id = NEW.user_id AND via_family IS NULL
  );

  SELECT COALESCE(ARRAY_AGG(gm.group_id ORDER BY gm.group_id), '{}') INTO v_others
  FROM group_members gm JOIN groups g ON g.id = gm.group_id
  WHERE gm.user_id = NEW.user_id AND gm.status = 'approved'
    AND g.kind = 'family' AND gm.group_id <> NEW.group_id;

  FOREACH v_other IN ARRAY v_others
  LOOP
    IF v_is_kid THEN
      RAISE EXCEPTION 'already_in_family: a kid belongs to one family' USING ERRCODE = 'P0001';
    END IF;

    -- The parent's own kids come along
    FOR v_kid IN
      SELECT ca.connected_user_id
      FROM connected_accounts ca
      JOIN group_members km ON km.user_id = ca.connected_user_id AND km.group_id = v_other
      WHERE ca.primary_user_id = NEW.user_id AND ca.via_family IS NULL
      ORDER BY ca.connected_user_id
    LOOP
      DELETE FROM group_members WHERE group_id = v_other AND user_id = v_kid;
      INSERT INTO group_members (group_id, user_id, role, status, created_at, updated_at)
      VALUES (NEW.group_id, v_kid, 'member', 'approved', NOW(), NOW())
      ON CONFLICT (group_id, user_id)
        DO UPDATE SET role = 'member', status = 'approved', updated_at = NOW();
    END LOOP;

    DELETE FROM group_members WHERE group_id = v_other AND user_id = NEW.user_id;

    -- Leaving takes the creator's rights with them (the creator always counts
    -- as an admin): the family passes to a parent still in it, an admin first.
    -- With no parent left to take it over, the family is wound up.
    IF EXISTS (SELECT 1 FROM groups WHERE id = v_other AND created_by = NEW.user_id) THEN
      SELECT gm.user_id INTO v_heir
      FROM group_members gm
      WHERE gm.group_id = v_other AND gm.status = 'approved'
        AND NOT EXISTS (SELECT 1 FROM connected_accounts c
                        WHERE c.connected_user_id = gm.user_id AND c.via_family IS NULL)
        AND NOT EXISTS (SELECT 1 FROM groups o
                        WHERE o.created_by = gm.user_id AND o.kind = 'family' AND o.id <> v_other)
      ORDER BY (gm.role = 'admin') DESC, gm.created_at, gm.user_id
      LIMIT 1;

      IF v_heir IS NOT NULL THEN
        UPDATE groups SET created_by = v_heir, updated_at = NOW() WHERE id = v_other;
        UPDATE group_members SET role = 'admin', updated_at = NOW()
        WHERE group_id = v_other AND user_id = v_heir AND role <> 'admin';
      ELSE
        DELETE FROM group_members WHERE group_id = v_other;
      END IF;
    END IF;

    -- A family nobody is left in goes too, unless something still points at it
    IF NOT EXISTS (SELECT 1 FROM group_members WHERE group_id = v_other)
       AND NOT EXISTS (SELECT 1 FROM posts WHERE group_id = v_other)
       AND NOT EXISTS (SELECT 1 FROM alexa_linked_accounts WHERE selected_group_id = v_other)
       AND NOT EXISTS (SELECT 1 FROM alexa_auth_codes WHERE selected_group_id = v_other) THEN
      DELETE FROM groups WHERE id = v_other AND kind = 'family';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.ganamos_one_family() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS group_members_one_family ON public.group_members;
CREATE TRIGGER group_members_one_family
  BEFORE INSERT OR UPDATE OF status, group_id, user_id ON public.group_members
  FOR EACH ROW EXECUTE FUNCTION public.ganamos_one_family();

CREATE OR REPLACE FUNCTION public.ganamos_ensure_family()
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_family UUID;
  v_name TEXT;
  v_display TEXT;
  v_code TEXT;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in';
  END IF;

  -- A child account belongs to its parent's family; it never makes one
  IF EXISTS (SELECT 1 FROM connected_accounts WHERE connected_user_id = v_uid) THEN
    SELECT g.id INTO v_family
    FROM group_members gm JOIN groups g ON g.id = gm.group_id
    WHERE gm.user_id = v_uid AND gm.status = 'approved' AND g.kind = 'family'
    ORDER BY gm.created_at
    LIMIT 1;
    RETURN v_family;
  END IF;

  -- A family someone else made and approved the caller into (a co-parent)
  -- wins over the caller's own: both parents may have opened Family before
  -- one joined the other, and the joined household is the real one. The
  -- caller's own kids join it too (an admin of it approved the caller).
  SELECT g.id INTO v_family
  FROM group_members gm JOIN groups g ON g.id = gm.group_id
  WHERE gm.user_id = v_uid AND gm.status = 'approved' AND g.kind = 'family'
    AND g.created_by <> v_uid
  ORDER BY gm.created_at
  LIMIT 1;

  IF v_family IS NULL THEN
    SELECT id INTO v_family FROM groups WHERE created_by = v_uid AND kind = 'family';
  END IF;

  IF v_family IS NULL THEN

    SELECT name INTO v_display FROM profiles WHERE id = v_uid;
    v_display := NULLIF(TRIM(v_display), '');
    v_name := CASE
      WHEN v_display IS NULL THEN 'My family'
      WHEN POSITION(' ' IN v_display) > 0 THEN REGEXP_REPLACE(v_display, '^.*\s', '') || ' family'
      ELSE v_display || '''s family'
    END;

    -- group_code is unique across all groups (families aren't searchable by it)
    LOOP
      v_code := UPPER(SUBSTRING(REPLACE(gen_random_uuid()::text, '-', '') FROM 1 FOR 4));
      EXIT WHEN NOT EXISTS (SELECT 1 FROM groups WHERE group_code = v_code);
    END LOOP;

    INSERT INTO groups (name, description, created_by, created_at, updated_at, invite_code, group_code, kind)
    VALUES (
      v_name, NULL, v_uid, v_now, v_now,
      SUBSTRING(REPLACE(gen_random_uuid()::text, '-', '') FROM 1 FOR 16),
      v_code, 'family'
    )
    RETURNING id INTO v_family;
  END IF;

  -- The creator is the family's admin (a co-parent keeps the role they were
  -- approved with); the caller's active kids are members
  INSERT INTO group_members (group_id, user_id, role, status, created_at, updated_at)
  SELECT v_family, v_uid, 'admin', 'approved', v_now, v_now
  WHERE EXISTS (SELECT 1 FROM groups WHERE id = v_family AND created_by = v_uid)
  ON CONFLICT (group_id, user_id) DO NOTHING;

  INSERT INTO group_members (group_id, user_id, role, status, created_at, updated_at)
  SELECT v_family, ca.connected_user_id, 'member', 'approved', v_now, v_now
  FROM connected_accounts ca
  JOIN profiles p ON p.id = ca.connected_user_id
  WHERE ca.primary_user_id = v_uid
    AND COALESCE(p.status, 'active') = 'active'
    -- A kid is in one family only: one already in another stays there
    AND NOT EXISTS (
      SELECT 1 FROM group_members km JOIN groups kg ON kg.id = km.group_id
      WHERE km.user_id = ca.connected_user_id AND km.status = 'approved'
        AND kg.kind = 'family' AND km.group_id <> v_family
    )
  ON CONFLICT (group_id, user_id) DO NOTHING;

  RETURN v_family;
END;
$function$;

REVOKE ALL ON FUNCTION public.ganamos_ensure_family() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ganamos_ensure_family() TO authenticated;
