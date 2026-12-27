-- Fix submissions (atomic_claim_job): checks on who submits and on which job.
--
-- A named fixer must be the caller, or a kid account the caller is the linked
-- parent of (server routes using the service role, such as pets and Alexa,
-- have already authenticated the fixer). The fixer must be able to see the
-- job: public, posted by them, sent to them, or in a group they are an
-- approved member of. An anonymous submission (no fixer) is accepted on public
-- jobs only. The fixer's name and avatar come from their profile.
-- Same signature, grants and return shape as before.
--
-- Rollback: re-create the previous definition (supabase/migrations history:
-- the last CREATE OR REPLACE FUNCTION public.atomic_claim_job before this one).

CREATE OR REPLACE FUNCTION public.atomic_claim_job(
  p_job_id uuid,
  p_fixer_id text,
  p_fixer_name text,
  p_fixer_avatar text,
  p_fix_note text DEFAULT NULL::text,
  p_fix_image_url text DEFAULT NULL::text,
  p_lightning_address text DEFAULT NULL::text,
  p_ai_confidence numeric DEFAULT NULL::numeric,
  p_ai_analysis text DEFAULT NULL::text,
  p_fix_proof_text text DEFAULT NULL::text
)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_updated_rows INTEGER;
  v_now TIMESTAMPTZ := NOW();
  v_actor UUID := auth.uid();
  v_is_service BOOLEAN := COALESCE(NULLIF(current_setting('request.jwt.claims', TRUE), '')::jsonb->>'role', '') = 'service_role';
  v_fixer UUID;
  v_post RECORD;
  v_public BOOLEAN;
  v_name TEXT := p_fixer_name;
  v_avatar TEXT := p_fixer_avatar;
BEGIN
  IF p_job_id IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Job ID is required');
  END IF;

  SELECT id, user_id, group_id, assigned_to, deleted_at INTO v_post
  FROM posts WHERE id = p_job_id;
  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'error', 'Job not found');
  END IF;
  IF v_post.deleted_at IS NOT NULL THEN
    RETURN json_build_object('success', false, 'error', 'Job is no longer available', 'reason', 'already_claimed');
  END IF;

  v_public := v_post.group_id IS NULL AND v_post.assigned_to IS NULL
    AND NOT EXISTS (SELECT 1 FROM post_assignees pa WHERE pa.post_id = p_job_id);

  IF NULLIF(BTRIM(p_fixer_id), '') IS NULL THEN
    -- Anonymous submission: public jobs only
    IF NOT v_public THEN
      RETURN json_build_object('success', false, 'error', 'Job not found');
    END IF;
  ELSE
    BEGIN
      v_fixer := BTRIM(p_fixer_id)::UUID;
    EXCEPTION WHEN invalid_text_representation THEN
      RETURN json_build_object('success', false, 'error', 'Invalid fixer');
    END;

    -- The fixer is the caller, or a kid account the caller is the linked parent of
    IF NOT v_is_service AND NOT (
      v_actor IS NOT NULL AND (
        v_actor = v_fixer
        OR EXISTS (
          SELECT 1 FROM connected_accounts ca
          WHERE ca.primary_user_id = v_actor AND ca.connected_user_id = v_fixer
        )
      )
    ) THEN
      RETURN json_build_object('success', false, 'error', 'Not allowed to submit a fix for this account');
    END IF;

    -- The fixer can see the job
    IF NOT COALESCE((
      v_public
      OR v_post.user_id IS NOT DISTINCT FROM v_fixer
      OR v_post.assigned_to IS NOT DISTINCT FROM v_fixer
      OR EXISTS (SELECT 1 FROM post_assignees pa WHERE pa.post_id = p_job_id AND pa.user_id = v_fixer)
      OR (v_post.group_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM group_members gm
        WHERE gm.group_id = v_post.group_id AND gm.user_id = v_fixer AND gm.status = 'approved'
      ))
    ), FALSE) THEN
      -- A parent on a job meant for their kid: the fix goes in as the kid
      IF EXISTS (
        SELECT 1 FROM connected_accounts ca
        WHERE ca.primary_user_id = v_fixer
          AND (
            v_post.assigned_to IS NOT DISTINCT FROM ca.connected_user_id
            OR EXISTS (SELECT 1 FROM post_assignees pa WHERE pa.post_id = p_job_id AND pa.user_id = ca.connected_user_id)
            OR (v_post.group_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM group_members gm
              WHERE gm.group_id = v_post.group_id AND gm.user_id = ca.connected_user_id AND gm.status = 'approved'
            ))
          )
      ) THEN
        RETURN json_build_object('success', false, 'error', 'Switch to your kid''s account to submit this fix', 'reason', 'switch_to_kid');
      END IF;
      RETURN json_build_object('success', false, 'error', 'Job not found');
    END IF;

    -- Shown as the fixer: their profile's name and avatar
    SELECT COALESCE(NULLIF(BTRIM(pr.name), ''), pr.username, v_name), pr.avatar_url
      INTO v_name, v_avatar
    FROM profiles pr WHERE pr.id = v_fixer;
    IF NOT FOUND THEN
      RETURN json_build_object('success', false, 'error', 'Invalid fixer');
    END IF;
  END IF;

  UPDATE posts
  SET
    under_review = true,
    submitted_fix_by_id = CASE WHEN v_fixer IS NULL THEN NULL ELSE v_fixer::TEXT END,
    submitted_fix_by_name = v_name,
    submitted_fix_by_avatar = v_avatar,
    submitted_fix_at = v_now,
    submitted_fix_note = p_fix_note,
    submitted_fix_image_url = p_fix_image_url,
    submitted_fix_proof_text = p_fix_proof_text,
    submitted_fix_lightning_address = p_lightning_address,
    ai_confidence_score = p_ai_confidence,
    ai_analysis = p_ai_analysis,
    fixed = false,
    fixed_by_is_anonymous = false
  WHERE
    id = p_job_id
    AND under_review = false
    AND claimed = false
    AND fixed = false
    AND deleted_at IS NULL;

  GET DIAGNOSTICS v_updated_rows = ROW_COUNT;

  IF v_updated_rows = 0 THEN
    RETURN json_build_object(
      'success', false,
      'error', 'Job is no longer available',
      'reason', 'already_claimed'
    );
  END IF;

  RETURN json_build_object('success', true, 'job_id', p_job_id, 'submitted_at', v_now);

EXCEPTION
  WHEN OTHERS THEN
    RETURN json_build_object('success', false, 'error', 'Database error: ' || SQLERRM);
END;
$function$;
