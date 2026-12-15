-- Every parent in a family has the same relationship to every kid in it.
--
-- A kid is linked to a parent by a connected_accounts row, which is what lets
-- the parent switch to the kid, review for them and see them as "their kid".
-- Until now only the parent who created the kid had that row; a co-parent who
-- joined the family had none. ganamos_sync_family_links() gives every approved
-- parent (admin) of a family a link to every kid of it, and removes those
-- links again when the parent or the kid leaves.
--
-- SECURITY
-- * A "kid" here is only an approved member of the family who is ALREADY a
--   linked child of another approved parent of that same family. Those links
--   are written only by the service role (child account creation). A family
--   admin approving some other person into the family as a member does NOT
--   make them a kid: they're never linked, so no one gains their account.
-- * Links added here are tagged (via_family) and are the only ones ever
--   removed here; a child's original link is never touched.
-- * Approving a co-parent (admin) into a family now gives them the same
--   access to its kids as the other parents. That approval is an admin's
--   decision, as before.

ALTER TABLE connected_accounts
  ADD COLUMN IF NOT EXISTS via_family UUID REFERENCES groups(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_connected_accounts_via_family
  ON connected_accounts (via_family) WHERE via_family IS NOT NULL;

CREATE OR REPLACE FUNCTION public.ganamos_sync_family_links(p_family UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
BEGIN
  -- Runs with the caller's rights (the trigger function below is the definer).
  -- Never for a user session, whatever the grants say.
  IF current_user IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM groups WHERE id = p_family AND kind = 'family') THEN
    RETURN;
  END IF;

  -- Links this family added whose parent or kid is no longer in it
  DELETE FROM connected_accounts ca
  WHERE ca.via_family = p_family
    AND (
      NOT EXISTS (
        SELECT 1 FROM group_members gm
        WHERE gm.group_id = p_family AND gm.user_id = ca.primary_user_id
          AND gm.role = 'admin' AND gm.status = 'approved'
      )
      OR NOT EXISTS (
        SELECT 1 FROM group_members gm
        WHERE gm.group_id = p_family AND gm.user_id = ca.connected_user_id
          AND gm.role = 'member' AND gm.status = 'approved'
      )
    );

  -- Every approved parent gets every kid: an approved member who is already
  -- an (original, not family-added) linked child of another approved parent
  WITH parents AS (
    SELECT gm.user_id FROM group_members gm
    WHERE gm.group_id = p_family AND gm.role = 'admin' AND gm.status = 'approved'
  ),
  kids AS (
    SELECT DISTINCT gm.user_id
    FROM group_members gm
    JOIN profiles p ON p.id = gm.user_id
    WHERE gm.group_id = p_family AND gm.role = 'member' AND gm.status = 'approved'
      AND COALESCE(p.status, 'active') = 'active'
      AND EXISTS (
        SELECT 1 FROM connected_accounts ca
        JOIN parents par ON par.user_id = ca.primary_user_id
        WHERE ca.connected_user_id = gm.user_id AND ca.via_family IS NULL
      )
  )
  INSERT INTO connected_accounts (primary_user_id, connected_user_id, created_at, updated_at, via_family)
  SELECT par.user_id, k.user_id, v_now, v_now, p_family
  FROM parents par CROSS JOIN kids k
  WHERE par.user_id <> k.user_id
  ON CONFLICT (primary_user_id, connected_user_id) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.ganamos_sync_family_links(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ganamos_sync_family_links(UUID) TO service_role;

-- Keep the links in step with the family's members
CREATE OR REPLACE FUNCTION public.ganamos_family_members_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_group UUID := COALESCE(NEW.group_id, OLD.group_id);
BEGIN
  IF EXISTS (SELECT 1 FROM groups WHERE id = v_group AND kind = 'family') THEN
    PERFORM public.ganamos_sync_family_links(v_group);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.ganamos_family_members_changed() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS group_members_family_links ON group_members;
CREATE TRIGGER group_members_family_links
  AFTER INSERT OR UPDATE OF status, role OR DELETE ON group_members
  FOR EACH ROW EXECUTE FUNCTION public.ganamos_family_members_changed();

-- Existing families
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT id FROM groups WHERE kind = 'family' LOOP
    PERFORM public.ganamos_sync_family_links(r.id);
  END LOOP;
END;
$$;

-- Reviews: paying the post OWNER's own kid isn't self-dealing (it's the
-- owner's money going to the owner's child), so co-parents can approve each
-- other's family jobs for their kids. Paying yourself, or paying your own
-- kid on someone else's (unrelated) job, is still refused.
CREATE OR REPLACE FUNCTION public.ganamos_review_is_self_dealing(p_owner_id uuid, p_fixer_id uuid, p_acting_for uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH a AS (SELECT public.ganamos_review_actor(p_acting_for) AS id)
  SELECT COALESCE((
    SELECT CASE
      WHEN a.id IS NULL THEN TRUE
      WHEN p_owner_id IS NOT NULL AND p_owner_id = a.id THEN FALSE
      ELSE (
        p_fixer_id IS NULL
        OR p_fixer_id = auth.uid()
        OR p_fixer_id = a.id
        OR (
          EXISTS (
            SELECT 1 FROM connected_accounts ca
            WHERE ca.primary_user_id = auth.uid() AND ca.connected_user_id = p_fixer_id
          )
          AND NOT (
            p_owner_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM connected_accounts ca
              WHERE ca.primary_user_id = p_owner_id AND ca.connected_user_id = p_fixer_id
            )
          )
        )
      )
    END FROM a
  ), TRUE)
$function$;

-- The fixes the caller could approve right now, out of the given ones (for
-- the review list, so it never offers a fix the server would refuse)
CREATE OR REPLACE FUNCTION public.ganamos_reviewable_posts(p_post_ids uuid[], p_acting_for uuid DEFAULT NULL::uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT p.id FROM posts p
  WHERE p.id = ANY(p_post_ids)
    AND p.under_review AND NOT p.fixed AND p.deleted_at IS NULL
    AND public.ganamos_can_review_post(p.user_id, p.group_id, p_acting_for)
    -- submitted_fix_by_id is text; anything that isn't a uuid counts as no
    -- fixer (an anonymous fix), which the check treats as self-dealing: hidden
    AND NOT public.ganamos_review_is_self_dealing(
      p.user_id,
      CASE WHEN p.submitted_fix_by_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           THEN p.submitted_fix_by_id::uuid END,
      p_acting_for
    )
$function$;

REVOKE ALL ON FUNCTION public.ganamos_reviewable_posts(uuid[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ganamos_reviewable_posts(uuid[], uuid) TO authenticated;

-- A kid can have more than one parent now: the family check here looked up
-- "the" parent with a scalar subquery, which errors with two
CREATE OR REPLACE FUNCTION public.family_transfer_sats(p_from_user_id uuid, p_to_user_id uuid, p_amount integer, p_memo text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_sender_balance INTEGER;
  v_receiver_balance INTEGER;
  v_sender_tx_id UUID;
  v_receiver_tx_id UUID;
  v_sender_name TEXT;
  v_receiver_name TEXT;
  v_sender_activity_id UUID;
  v_receiver_activity_id UUID;
BEGIN
  -- Verify the calling user is authorized to make this transfer
  -- Allow if it's their own account OR if they're the primary user of a connected account
  IF auth.uid() != p_from_user_id AND NOT EXISTS (
    SELECT 1 FROM connected_accounts 
    WHERE primary_user_id = auth.uid() 
    AND connected_user_id = p_from_user_id
  ) THEN
    RAISE EXCEPTION 'Unauthorized: You can only transfer from your own account or connected accounts';
  END IF;

  -- Verify that the recipient is in the same family (connected accounts)
  IF NOT EXISTS (
    SELECT 1 FROM connected_accounts 
    WHERE (primary_user_id = p_from_user_id AND connected_user_id = p_to_user_id)
       OR (primary_user_id = p_to_user_id AND connected_user_id = p_from_user_id)
       OR (primary_user_id IN (SELECT primary_user_id FROM connected_accounts WHERE connected_user_id = p_from_user_id) 
           AND connected_user_id = p_to_user_id)
  ) THEN
    RAISE EXCEPTION 'Unauthorized: Can only transfer to family members';
  END IF;

  -- Get sender balance and name
  SELECT balance, name INTO v_sender_balance, v_sender_name
  FROM profiles 
  WHERE id = p_from_user_id;

  -- Get receiver balance and name
  SELECT balance, name INTO v_receiver_balance, v_receiver_name
  FROM profiles 
  WHERE id = p_to_user_id;

  -- Check sufficient balance
  IF v_sender_balance < p_amount THEN
    RAISE EXCEPTION 'Insufficient balance';
  END IF;

  -- Create transaction IDs
  v_sender_tx_id := gen_random_uuid();
  v_receiver_tx_id := gen_random_uuid();
  v_sender_activity_id := gen_random_uuid();
  v_receiver_activity_id := gen_random_uuid();

  -- Create sender transaction (negative amount)
  INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
  VALUES (v_sender_tx_id, p_from_user_id, 'internal', -p_amount, 'completed',
          COALESCE(p_memo, 'Transfer to ' || v_receiver_name), NOW(), NOW());

  -- Create receiver transaction (positive amount)
  INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
  VALUES (v_receiver_tx_id, p_to_user_id, 'internal', p_amount, 'completed',
          COALESCE(p_memo, 'Transfer from ' || v_sender_name), NOW(), NOW());

  -- Create sender activity
  INSERT INTO activities (id, user_id, type, related_id, related_table, timestamp, metadata)
  VALUES (v_sender_activity_id, p_from_user_id, 'internal', v_sender_tx_id, 'transactions', NOW(),
          json_build_object('amount', -p_amount, 'memo', COALESCE(p_memo, 'Transfer to ' || v_receiver_name),
                          'to_user_id', p_to_user_id, 'to_name', v_receiver_name));

  -- Create receiver activity
  INSERT INTO activities (id, user_id, type, related_id, related_table, timestamp, metadata)
  VALUES (v_receiver_activity_id, p_to_user_id, 'internal', v_receiver_tx_id, 'transactions', NOW(),
          json_build_object('amount', p_amount, 'memo', COALESCE(p_memo, 'Transfer from ' || v_sender_name),
                          'from_user_id', p_from_user_id, 'from_name', v_sender_name));

  -- Update sender balance AND pet_coins (subtract from both)
  UPDATE profiles 
  SET balance = balance - p_amount,
      pet_coins = pet_coins - p_amount,
      updated_at = NOW()
  WHERE id = p_from_user_id;

  -- Update receiver balance AND pet_coins (add to both)
  UPDATE profiles 
  SET balance = balance + p_amount,
      pet_coins = pet_coins + p_amount,
      updated_at = NOW()
  WHERE id = p_to_user_id;

  RETURN json_build_object(
    'success', true,
    'sender_transaction_id', v_sender_tx_id,
    'receiver_transaction_id', v_receiver_tx_id,
    'sender_activity_id', v_sender_activity_id,
    'receiver_activity_id', v_receiver_activity_id,
    'new_sender_balance', v_sender_balance - p_amount,
    'new_receiver_balance', v_receiver_balance + p_amount,
    'receiver_name', v_receiver_name
  );

EXCEPTION
  WHEN OTHERS THEN
    RETURN json_build_object('success', false, 'error', SQLERRM);
END;
$function$;
