-- Families: a household is a group of kind 'family'.
--
-- One family per parent account, created on first use by
-- ganamos_ensure_family(): the caller becomes its admin and their active
-- child accounts (connected_accounts) its members. A co-parent joins with the
-- family's invite link and an admin approves them, like any group.
--
-- SECURITY
-- * kind is set only here (the function); the groups INSERT policy still
--   requires created_by = auth.uid(), and a client can't flip a group to
--   'family' because only this function writes kind = 'family'
--   (see the trigger below).
-- * Kids are added only from connected_accounts, which only the service role
--   writes, so nobody can pull another person's child into their family.
-- * A child account never owns a family; it only belongs to its parent's.

ALTER TABLE groups
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'group'
  CHECK (kind IN ('group', 'family'));

CREATE UNIQUE INDEX IF NOT EXISTS groups_one_family_per_creator
  ON groups (created_by) WHERE kind = 'family';

-- Clients may not create or convert a family themselves; only the
-- SECURITY DEFINER function below (which runs as the table owner) may.
CREATE OR REPLACE FUNCTION public.ganamos_guard_group_kind()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF TG_OP = 'INSERT' AND NEW.kind <> 'group' THEN
      RAISE EXCEPTION 'families are created by ganamos_ensure_family()';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.kind IS DISTINCT FROM OLD.kind THEN
      RAISE EXCEPTION 'a group''s kind cannot be changed';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS groups_guard_kind ON groups;
CREATE TRIGGER groups_guard_kind
  BEFORE INSERT OR UPDATE ON groups
  FOR EACH ROW EXECUTE FUNCTION public.ganamos_guard_group_kind();

-- Returns the caller's family id, creating it (and adding their kids) when
-- needed. A child account gets the family it belongs to, or NULL.
CREATE OR REPLACE FUNCTION public.ganamos_ensure_family()
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
  ON CONFLICT (group_id, user_id) DO NOTHING;

  RETURN v_family;
END;
$$;

REVOKE ALL ON FUNCTION public.ganamos_ensure_family() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ganamos_ensure_family() TO authenticated;
