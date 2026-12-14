-- Scope writes to the profile-avatars bucket to the photo's owner.
--
-- The INSERT / UPDATE / DELETE policies from the initial schema only checked
-- `auth.uid() IS NOT NULL`, so any signed-in user could overwrite or delete
-- any object in the bucket: another family's profile photos, or a kid's.
-- (The older `avatars` bucket already scopes by starts_with(name, auth.uid()).)
--
-- Object names always begin with the uid of the account the photo is for:
--   components/avatar-selector.tsx              `${profileId}-${Date.now()}.${ext}`
--       profileId is the caller, or the child account a parent has switched
--       to; switching is app-side only, so the upload still runs with the
--       parent's session (auth.uid() = parent).
--   components/add-connected-account-dialog.tsx `${user.id}-child-${Date.now()}.${ext}`
--       the parent's own uid; the child account does not exist yet.
--
-- New rule: a write is allowed when the object name starts with
--   * the caller's own uid, or
--   * the uid of a child account the caller owns
--     (connected_accounts.primary_user_id = auth.uid()).
-- connected_accounts is written only by the service role
-- (20261108010000_connected_accounts_lockdown), and its SELECT policy lets a
-- parent read their own links, so the EXISTS below is evaluated under the
-- caller's RLS and cannot be satisfied by a link the caller forged.
--
-- UUIDs are a fixed 36 characters, so one uid can never be a prefix of a
-- different uid. UPDATE checks both the old row (USING) and the new row
-- (WITH CHECK), so an object cannot be moved/renamed into someone else's
-- prefix either.
--
-- Public SELECT ("Anyone can view profile avatars") is unchanged.
-- Existing objects are not touched; objects whose name does not start with a
-- uid (if any) simply become read-only to browsers.

DROP POLICY IF EXISTS "Authenticated users can upload profile avatars" ON storage.objects;
DROP POLICY IF EXISTS "Users can update their own profile avatars" ON storage.objects;
DROP POLICY IF EXISTS "Users can delete their own profile avatars" ON storage.objects;

CREATE POLICY "Authenticated users can upload profile avatars" ON storage.objects
  FOR INSERT
  WITH CHECK (
    bucket_id = 'profile-avatars'
    AND auth.uid() IS NOT NULL
    AND (
      starts_with(objects.name, auth.uid()::text)
      OR EXISTS (
        SELECT 1 FROM public.connected_accounts ca
        WHERE ca.primary_user_id = auth.uid()
          AND starts_with(objects.name, ca.connected_user_id::text)
      )
    )
  );

CREATE POLICY "Users can update their own profile avatars" ON storage.objects
  FOR UPDATE
  USING (
    bucket_id = 'profile-avatars'
    AND auth.uid() IS NOT NULL
    AND (
      starts_with(objects.name, auth.uid()::text)
      OR EXISTS (
        SELECT 1 FROM public.connected_accounts ca
        WHERE ca.primary_user_id = auth.uid()
          AND starts_with(objects.name, ca.connected_user_id::text)
      )
    )
  )
  WITH CHECK (
    bucket_id = 'profile-avatars'
    AND auth.uid() IS NOT NULL
    AND (
      starts_with(objects.name, auth.uid()::text)
      OR EXISTS (
        SELECT 1 FROM public.connected_accounts ca
        WHERE ca.primary_user_id = auth.uid()
          AND starts_with(objects.name, ca.connected_user_id::text)
      )
    )
  );

CREATE POLICY "Users can delete their own profile avatars" ON storage.objects
  FOR DELETE
  USING (
    bucket_id = 'profile-avatars'
    AND auth.uid() IS NOT NULL
    AND (
      starts_with(objects.name, auth.uid()::text)
      OR EXISTS (
        SELECT 1 FROM public.connected_accounts ca
        WHERE ca.primary_user_id = auth.uid()
          AND starts_with(objects.name, ca.connected_user_id::text)
      )
    )
  );

-- Verify after running:
-- SELECT policyname, cmd, qual, with_check FROM pg_policies
-- WHERE schemaname = 'storage' AND tablename = 'objects'
--   AND policyname ILIKE '%profile avatars%';
