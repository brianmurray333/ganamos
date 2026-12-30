-- Checks get_audience_group_counts (20261230000000_audience_group_counts).
-- Self-contained and ROLLED BACK: seeds made-up users and groups, checks who
-- gets which counts, and leaves nothing behind. Safe to run against prod:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/checks/audience_group_counts.sql
-- Each check RAISEs on failure; success ends with NOTICE 'all checks passed'.
BEGIN;

DO $$
DECLARE
  v_parent   uuid := gen_random_uuid();
  v_kid      uuid := gen_random_uuid();
  v_gone_kid uuid := gen_random_uuid();
  v_member   uuid := gen_random_uuid();
  v_outsider uuid := gen_random_uuid();
  g_parent   uuid := gen_random_uuid();  -- parent is a member (3 approved + 1 pending)
  g_kid      uuid := gen_random_uuid();  -- only the kid is in it, with 2 others
  g_gone     uuid := gen_random_uuid();  -- only a deleted kid of the parent is in it
  g_other    uuid := gen_random_uuid();  -- nobody of the parent's
  n bigint;
  c int;
BEGIN
  -- Seed as service_role so the profile guards keep the seeded status
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  -- auth.users is only there on Supabase; profiles reference it
  IF to_regclass('auth.users') IS NOT NULL THEN
    INSERT INTO auth.users (id, email)
    SELECT u, u::text || '@example.test' FROM unnest(ARRAY[v_parent, v_kid, v_gone_kid, v_member, v_outsider]) u;
  END IF;
  INSERT INTO profiles (id, name, status)
  SELECT u, 'Test ' || left(u::text, 4), CASE WHEN u = v_gone_kid THEN 'deleted' ELSE 'active' END
  FROM unnest(ARRAY[v_parent, v_kid, v_gone_kid, v_member, v_outsider]) u
  ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status;
  INSERT INTO connected_accounts (primary_user_id, connected_user_id) VALUES (v_parent, v_kid), (v_parent, v_gone_kid);

  INSERT INTO groups (id, name, created_by, invite_code, group_code)
  SELECT g, 'Audience test', v_member, 'aud' || left(replace(g::text, '-', ''), 16), upper(left(md5(g::text), 4))
  FROM unnest(ARRAY[g_parent, g_kid, g_gone, g_other]) g;
  INSERT INTO group_members (group_id, user_id, role, status) VALUES
    (g_parent, v_parent, 'admin', 'approved'), (g_parent, v_member, 'member', 'approved'),
    (g_parent, v_kid, 'member', 'approved'), (g_parent, v_outsider, 'member', 'pending'),
    (g_kid, v_kid, 'member', 'approved'), (g_kid, v_member, 'admin', 'approved'), (g_kid, v_outsider, 'member', 'approved'),
    (g_gone, v_gone_kid, 'member', 'approved'), (g_gone, v_member, 'admin', 'approved'),
    (g_other, v_member, 'admin', 'approved'), (g_other, v_outsider, 'member', 'approved');

  -- As the parent (an authenticated API caller)
  PERFORM set_config('request.jwt.claim.sub', v_parent::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_parent, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  SELECT member_count INTO n FROM get_audience_group_counts(ARRAY[g_parent]);
  IF n IS DISTINCT FROM 3 THEN RAISE EXCEPTION 'member: expected 3 approved, got %', n; END IF;

  SELECT member_count INTO n FROM get_audience_group_counts(ARRAY[g_kid]);
  IF n IS DISTINCT FROM 3 THEN RAISE EXCEPTION 'active child''s group: expected 3, got %', n; END IF;

  SELECT count(*) INTO c FROM get_audience_group_counts(ARRAY[g_gone, g_other]);
  IF c <> 0 THEN RAISE EXCEPTION 'deleted child''s / outside group leaked % row(s)', c; END IF;

  SELECT count(*) INTO c FROM get_audience_group_counts(ARRAY[g_parent, g_kid, g_other, g_parent, NULL]);
  IF c <> 2 THEN RAISE EXCEPTION 'mixed ids: expected 2 rows, got %', c; END IF;

  -- Only the first 100 ids are looked at
  SELECT count(*) INTO c FROM get_audience_group_counts(
    array_fill(gen_random_uuid(), ARRAY[100]) || ARRAY[g_parent]);
  IF c <> 0 THEN RAISE EXCEPTION 'cap: id past 100 answered'; END IF;

  -- As an outsider: nothing, even for groups with members
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_outsider::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_outsider, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO c FROM get_audience_group_counts(ARRAY[g_parent, g_gone]);
  IF c <> 0 THEN RAISE EXCEPTION 'outsider (pending / not a member) saw % row(s)', c; END IF;
  SELECT member_count INTO n FROM get_audience_group_counts(ARRAY[g_other]);
  IF n IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'outsider''s own group: expected 2, got %', n; END IF;

  -- Signed out: nothing
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  BEGIN
    SELECT count(*) INTO c FROM get_audience_group_counts(ARRAY[g_parent]);
    RAISE EXCEPTION 'no caller was answered with % row(s)', c;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;  -- refused, as it should be
  END;

  -- anon may not call it at all
  IF has_function_privilege('anon', 'public.get_audience_group_counts(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon can execute get_audience_group_counts';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.get_audience_group_counts(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated cannot execute get_audience_group_counts';
  END IF;

  RAISE NOTICE 'all checks passed';
END $$;

ROLLBACK;
