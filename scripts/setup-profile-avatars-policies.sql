-- SUPERSEDED: do not run.
--
-- This script used to create profile-avatars storage policies that let any
-- signed-in user overwrite or delete any object in the bucket. The current
-- policies live in
--   supabase/migrations/20261214010000_profile_avatars_owner_scoped.sql
-- which limits writes to the caller's own uid prefix or a child account the
-- caller owns (connected_accounts).

-- Check what is live:
SELECT policyname, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'storage' AND tablename = 'objects'
  AND policyname ILIKE '%profile avatars%'
ORDER BY policyname;
