-- Restrict profile column access.
--
-- Anyone (anon, or any signed-in user) may read only a profile's public
-- columns straight from the table:
--
--   id, name, username, avatar_url, status, created_at, fixed_issues_count
--
-- Every other column (email, balance, pet_coins, updated_at, deleted_at,
-- deleted_by, wallet_prompt_dismissed, wallet_prompt_dismissed_at, and any
-- column added later) is readable only:
--   * through get_my_profiles() (20261226040000, 20261226040002): your own
--     row, the rows of the accounts you're a linked parent of, and your
--     co-parents' rows;
--   * by the service role (server code), as before.
-- Which rows a caller sees is unchanged: RLS still decides that.
--
-- A query from anon/authenticated that names a private column (or uses
-- select=*) is refused ("permission denied for table profiles"), so app code
-- lists its columns (lib/my-profiles.ts PUBLIC_PROFILE_COLUMNS).
--
-- A column added to profiles later is private until it's granted:
--   GRANT SELECT (new_col) ON public.profiles TO anon, authenticated;
--
-- Writes:
--   * anon: none (it never could pass RLS; now it has no privilege either).
--   * signed-in users: INSERT of the columns the app sets when it creates
--     your profile on first sign-in, and UPDATE of the ones you can edit
--     (name, username, avatar). RLS (auth.uid() = id) and the guard triggers
--     still apply. Email, balance, coins and status are written by the
--     server only.
--   * DELETE, TRUNCATE, TRIGGER, REFERENCES: the owner and service role only.

-- 1. Admin policies on other tables looked the caller's email up in
--    profiles (with the caller's privileges, so they'd now be refused). Use
--    the sign-in email from the JWT instead, as the app's admin check does.
DO $do$
DECLARE
  r RECORD;
  v_email TEXT;
BEGIN
  FOR r IN
    SELECT tablename, policyname, qual
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('image_hashes', 'fraud_queue', 'submission_rate_limits')
      AND qual ~ 'FROM profiles\s+WHERE \(profiles\.email = '
  LOOP
    -- (auth.uid() IN ( SELECT profiles.id FROM profiles WHERE (profiles.email = 'x'::text)))
    v_email := substring(r.qual FROM $re$profiles\.email = '([^']*)'::text\)\)\)$$re$);
    IF v_email IS NULL THEN
      RAISE WARNING 'Policy % on % not rewritten (unexpected form): %', r.policyname, r.tablename, r.qual;
      CONTINUE;
    END IF;
    EXECUTE format(
      'ALTER POLICY %I ON public.%I USING ((auth.jwt() ->> ''email'') = %L)',
      r.policyname, r.tablename, v_email
    );
  END LOOP;
END $do$;

-- 2. Table privileges
REVOKE ALL ON TABLE public.profiles FROM PUBLIC;
REVOKE ALL ON TABLE public.profiles FROM anon;
REVOKE ALL ON TABLE public.profiles FROM authenticated;

-- Column-level grants aren't removed by a table-level REVOKE: clear any
DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT attname FROM pg_attribute
    WHERE attrelid = 'public.profiles'::regclass AND attnum > 0 AND NOT attisdropped
  LOOP
    EXECUTE format('REVOKE ALL (%I) ON public.profiles FROM PUBLIC, anon, authenticated', c.attname);
  END LOOP;
END $$;

-- 3. Grant back, column by column (a column missing here is skipped with a warning)
DO $$
DECLARE
  v_col TEXT;
  v_grant RECORD;
BEGIN
  FOR v_grant IN
    SELECT * FROM (VALUES
      -- Public: readable by anyone
      ('SELECT', 'anon, authenticated', ARRAY['id', 'name', 'username', 'avatar_url', 'status', 'created_at', 'fixed_issues_count']),
      -- Your profile, created by the app on first sign-in (components/auth-provider.tsx).
      -- protect_profile_insert_fields zeroes balance/coins for a user session.
      ('INSERT', 'authenticated', ARRAY['id', 'email', 'name', 'username', 'avatar_url', 'balance', 'created_at', 'updated_at']),
      -- What you can edit on your own profile (RLS: auth.uid() = id)
      ('UPDATE', 'authenticated', ARRAY['name', 'username', 'avatar_url', 'updated_at', 'wallet_prompt_dismissed', 'wallet_prompt_dismissed_at'])
    ) AS g(privilege, grantees, cols)
  LOOP
    FOREACH v_col IN ARRAY v_grant.cols
    LOOP
      IF EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'public.profiles'::regclass AND attname = v_col AND attnum > 0 AND NOT attisdropped
      ) THEN
        EXECUTE format('GRANT %s (%I) ON public.profiles TO %s', v_grant.privilege, v_col, v_grant.grantees);
      ELSE
        RAISE WARNING 'profiles.% does not exist; % not granted', v_col, v_grant.privilege;
      END IF;
    END LOOP;
  END LOOP;
END $$;

-- 4. Anything else that would now be refused: a policy, on any other table,
--    that reads a private profiles column with the caller's privileges
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename <> 'profiles'
      AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ 'profiles\.(email|balance|pet_coins|updated_at|deleted_at|deleted_by|wallet_prompt)'
  LOOP
    RAISE WARNING 'Policy % on % reads a private profiles column', r.policyname, r.tablename;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
