-- Jobs assigned to several people (post_assignees).
--
-- ROLLBACK (as postgres, in one transaction; only before any job has more
-- than one assignee, or those extra assignees are lost):
--   BEGIN;
--   DROP POLICY IF EXISTS "Users can view public posts or posts from their groups" ON public.posts;
--   CREATE POLICY "Users can view public posts or posts from their groups" ON public.posts
--     FOR SELECT USING (<its previous USING, in the appendix>);
--   DROP POLICY IF EXISTS "Anyone can submit a fix on an open post" ON public.posts;
--   CREATE POLICY "Anyone can submit a fix on an open post" ON public.posts
--     FOR UPDATE USING ((fixed = false) AND (under_review = false))
--     WITH CHECK (<its previous WITH CHECK, in the appendix; unchanged here>);
--   DROP FUNCTION IF EXISTS public.create_post_atomic(uuid,uuid,text,text,text,boolean,text,double precision,double precision,integer,uuid,uuid,text,text,text,timestamp with time zone,text,uuid[]);
--   -- then re-run the appendix's previous definitions of create_post_atomic
--   -- (17 arguments), ganamos_can_view_profile, remove_kid_account and
--   -- protect_post_financial_fields, and:
--   REVOKE ALL ON FUNCTION public.create_post_atomic(uuid,uuid,text,text,text,boolean,text,double precision,double precision,integer,uuid,uuid,text,text,text,timestamp with time zone,text) FROM PUBLIC, anon;
--   GRANT EXECUTE ON FUNCTION public.create_post_atomic(uuid,uuid,text,text,text,boolean,text,double precision,double precision,integer,uuid,uuid,text,text,text,timestamp with time zone,text) TO authenticated, service_role;
--   DROP FUNCTION IF EXISTS public.assignable_user_ids(uuid, uuid[]);
--   DROP FUNCTION IF EXISTS public.ganamos_can_assign(uuid, uuid, uuid);
--   DROP TABLE IF EXISTS public.post_assignees;   -- drops its policy too
--   DROP FUNCTION IF EXISTS public.ganamos_post_has_assignees(uuid);
--   DROP FUNCTION IF EXISTS public.ganamos_post_assigned_to_caller(uuid);
--   DROP FUNCTION IF EXISTS public.ganamos_can_view_post_assignees(uuid);
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
--
-- WHAT THIS DOES
--
-- A job can go to up to 10 people instead of one. It works like a group job:
-- one reward, escrowed once; every assignee (and each assignee's linked
-- parents) can see it and submit a fix; the first fix the poster approves is
-- paid and the job closes for the rest. Payout, approval and fix RPCs are
-- unchanged.
--
--  1. public.post_assignees (post_id, user_id): who a job was sent to.
--     Clients can only read it (a row is visible to the poster, the
--     assignees, and the linked parents of either). Rows are written only by
--     create_post_atomic (SECURITY DEFINER) and the service role. Backfilled
--     from posts.assigned_to.
--  2. posts.assigned_to stays, as the first assignee (back-compat), and is
--     now set only server-side: protect_post_financial_fields keeps it for
--     every other caller (no client code changes it).
--  3. posts SELECT: public now also means "no post_assignees rows"; an
--     assignee in post_assignees, and their linked parents, can see the job.
--     The fix policy (UPDATE "Anyone can submit a fix on an open post") now
--     requires the same visibility in its USING clause instead of relying on
--     the SELECT policy alone.
--  4. create_post_atomic: new p_assignees uuid[] (p_assigned_to still works).
--     Assignees = p_assigned_to + p_assignees, deduplicated; the poster is
--     refused (22023);
--     at most 10 (22023); not together with p_group_id (22023); each must be
--     someone the poster may assign (42501, ganamos_can_assign). Also, NEW:
--     p_group_id requires the poster to be an approved member of the group
--     (42501). Money, caps and the ledger are unchanged.
--  5. ganamos_can_view_profile: the poster of a job can see a kid in its
--     post_assignees, as with assigned_to.
--  6. remove_kid_account: locks and checks post_assignees jobs too; a job
--     sent to the kid and others stays posted for the others.
--  7. assignable_user_ids(p_user_id, p_ids): the same rule as (4), so the
--     app offers only people the RPC will accept.
--
-- Policies call SECURITY DEFINER helpers with a pinned search_path, so the
-- posts policy reading post_assignees and the post_assignees policy reading
-- posts can't recurse into each other.

-- ---------------------------------------------------------------------------
-- 1. post_assignees
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.post_assignees (
  post_id    UUID NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, user_id)
);

CREATE INDEX IF NOT EXISTS post_assignees_user_id_idx ON public.post_assignees (user_id);

ALTER TABLE public.post_assignees ENABLE ROW LEVEL SECURITY;

-- Supabase's default privileges grant everything on new tables to anon and
-- authenticated: take it all back, then allow reads through the policy only
REVOKE ALL ON public.post_assignees FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.post_assignees TO authenticated;
GRANT ALL ON public.post_assignees TO service_role;

INSERT INTO public.post_assignees (post_id, user_id, created_at)
SELECT po.id, po.assigned_to, COALESCE(po.created_at, NOW())
FROM public.posts po
WHERE po.assigned_to IS NOT NULL
  AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = po.assigned_to)
ON CONFLICT DO NOTHING;

-- Does the job have any assignees? (posts SELECT: such a job is never public)
CREATE OR REPLACE FUNCTION public.ganamos_post_has_assignees(p_post_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.post_assignees pa WHERE pa.post_id = p_post_id);
$$;

-- Is the caller one of the job's assignees, or a linked parent of one?
CREATE OR REPLACE FUNCTION public.ganamos_post_assigned_to_caller(p_post_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.post_assignees pa
    WHERE pa.post_id = p_post_id
      AND (
        pa.user_id = auth.uid()
        OR EXISTS (
          SELECT 1 FROM public.connected_accounts ca
          WHERE ca.primary_user_id = auth.uid() AND ca.connected_user_id = pa.user_id
        )
      )
  );
$$;

-- May the caller see who a job was sent to? The poster, a linked parent of
-- the poster, an assignee, or a linked parent of an assignee.
CREATE OR REPLACE FUNCTION public.ganamos_can_view_post_assignees(p_post_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM public.posts po
      WHERE po.id = p_post_id
        AND (
          po.user_id = auth.uid()
          OR EXISTS (
            SELECT 1 FROM public.connected_accounts ca
            WHERE ca.primary_user_id = auth.uid() AND ca.connected_user_id = po.user_id
          )
        )
    )
    OR public.ganamos_post_assigned_to_caller(p_post_id)
  );
$$;

REVOKE ALL ON FUNCTION public.ganamos_post_has_assignees(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ganamos_post_assigned_to_caller(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ganamos_can_view_post_assignees(UUID) FROM PUBLIC;
-- Policies run these as the caller, so the caller's roles need EXECUTE
GRANT EXECUTE ON FUNCTION public.ganamos_post_has_assignees(UUID) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ganamos_post_assigned_to_caller(UUID) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ganamos_can_view_post_assignees(UUID) TO authenticated, service_role;

DROP POLICY IF EXISTS "Poster, assignees and their parents can view assignees" ON public.post_assignees;
CREATE POLICY "Poster, assignees and their parents can view assignees" ON public.post_assignees
  FOR SELECT TO authenticated
  USING (public.ganamos_can_view_post_assignees(post_id));

-- ---------------------------------------------------------------------------
-- 2. posts.assigned_to is set server-side only
-- ---------------------------------------------------------------------------
-- Same as the live function, plus NEW.assigned_to := OLD.assigned_to: an
-- owner, a group admin or a fix submitter could otherwise point assigned_to at
-- any account (which also made a kid's profile visible to the poster through
-- ganamos_can_view_profile). Server code (service role) and the SECURITY
-- DEFINER functions called by it (remove_kid_account, expire-posts) return
-- early above that line.

CREATE OR REPLACE FUNCTION public.protect_post_financial_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF current_setting('request.jwt.claims', true)::json->>'role' = 'service_role' THEN
    RETURN NEW;
  END IF;
  -- Trusted, audited SECURITY DEFINER functions (review_submitted_fix_atomic,
  -- close_issue_atomic) do their own authorization and set this flag,
  -- transaction-locally, around their post updates. Browsers can't set it.
  IF current_setting('ganamos.trusted_update', true) = 'on' THEN
    RETURN NEW;
  END IF;

  NEW.reward := OLD.reward;
  NEW.original_reward := OLD.original_reward;
  NEW.fixed := OLD.fixed;
  NEW.fixed_by := OLD.fixed_by;
  NEW.fixed_at := OLD.fixed_at;
  -- Who is entitled to claim the reward is decided server-side only.
  NEW.fixed_by_is_anonymous := OLD.fixed_by_is_anonymous;
  NEW.total_boost_amount := OLD.total_boost_amount;

  NEW.user_id := OLD.user_id;
  NEW.is_anonymous := OLD.is_anonymous;
  NEW.funding_r_hash := OLD.funding_r_hash;
  NEW.funding_status := OLD.funding_status;
  NEW.funding_payment_request := OLD.funding_payment_request;
  NEW.submitted_fix_payment_hash := OLD.submitted_fix_payment_hash;
  NEW.deleted_at := OLD.deleted_at;
  -- Who a job is for decides who can see it: set by create_post_atomic only
  -- (post_assignees has no client write grants at all)
  NEW.assigned_to := OLD.assigned_to;
  IF NEW.expires_at IS DISTINCT FROM OLD.expires_at AND NOT (
       auth.uid() = OLD.user_id
       OR EXISTS (
         SELECT 1 FROM connected_accounts ca
         WHERE ca.primary_user_id = auth.uid() AND ca.connected_user_id = OLD.user_id
       )
     ) THEN
    NEW.expires_at := OLD.expires_at;
  END IF;
  -- group_id decides who may approve and pay out (group admins). Only the
  -- owner may move a post between groups; others (e.g. an admin deleting a
  -- group) may only clear it.
  IF NEW.group_id IS DISTINCT FROM OLD.group_id AND NEW.group_id IS NOT NULL AND NOT (
       auth.uid() = OLD.user_id
       OR EXISTS (
         SELECT 1 FROM connected_accounts ca
         WHERE ca.primary_user_id = auth.uid() AND ca.connected_user_id = OLD.user_id
       )
     ) THEN
    NEW.group_id := OLD.group_id;
  END IF;

  IF current_setting('ganamos.payout_update', true) = 'on' THEN
    RETURN NEW;
  END IF;

  NEW.reward_paid_at := OLD.reward_paid_at;
  NEW.reward_paid_to := OLD.reward_paid_to;
  NEW.reward_refunded_at := OLD.reward_refunded_at;
  NEW.funding_transaction_id := OLD.funding_transaction_id;
  NEW.anonymous_claim_token_hash := OLD.anonymous_claim_token_hash;
  NEW.anonymous_reward_paid_at := OLD.anonymous_reward_paid_at;
  NEW.anonymous_reward_payment_hash := OLD.anonymous_reward_payment_hash;
  NEW.anonymous_reward_payment_lock := OLD.anonymous_reward_payment_lock;
  NEW.submitted_fix_lightning_address := OLD.submitted_fix_lightning_address;
  NEW.submitted_fix_payout_invoice := OLD.submitted_fix_payout_invoice;

  RETURN NEW;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 3. posts policies
-- ---------------------------------------------------------------------------
-- Before: public = group_id IS NULL AND assigned_to IS NULL; visible to the
-- poster, assigned_to, group members (and their parents), the poster's
-- parents, assigned_to's parents.
-- After: public also requires no post_assignees rows (a job whose
-- assigned_to was cleared, e.g. on expiry, stays private); plus visible to
-- every assignee in post_assignees and their linked parents.

DROP POLICY IF EXISTS "Users can view public posts or posts from their groups" ON public.posts;
CREATE POLICY "Users can view public posts or posts from their groups" ON public.posts
  FOR SELECT
  USING (
    ((group_id IS NULL) AND (assigned_to IS NULL) AND NOT public.ganamos_post_has_assignees(id))
    OR (user_id = auth.uid())
    OR (assigned_to = auth.uid())
    OR (EXISTS (
      SELECT 1 FROM group_members
      WHERE group_members.group_id = posts.group_id
        AND (group_members.status)::text = 'approved'::text
        AND (
          group_members.user_id = auth.uid()
          OR group_members.user_id IN (
            SELECT connected_accounts.connected_user_id FROM connected_accounts
            WHERE connected_accounts.primary_user_id = auth.uid()
          )
        )
    ))
    OR (EXISTS (
      SELECT 1 FROM connected_accounts
      WHERE connected_accounts.primary_user_id = auth.uid()
        AND connected_accounts.connected_user_id = posts.user_id
    ))
    OR ((assigned_to IS NOT NULL) AND (EXISTS (
      SELECT 1 FROM connected_accounts
      WHERE connected_accounts.primary_user_id = auth.uid()
        AND connected_accounts.connected_user_id = posts.assigned_to
    )))
    OR public.ganamos_post_assigned_to_caller(id)
  );

-- Before: USING (fixed = false AND under_review = false): any open post,
-- relying on the SELECT policy to hide private ones.
-- After: the same, and the post must be one the caller can see: public, or
-- (signed in) theirs, their kid's, sent to them or their kid, or in a group
-- they or their kid are in. Signed-out fixers: public jobs only, as before.
-- WITH CHECK is unchanged.
DROP POLICY IF EXISTS "Anyone can submit a fix on an open post" ON public.posts;
CREATE POLICY "Anyone can submit a fix on an open post" ON public.posts
  FOR UPDATE
  USING (
    (fixed = false) AND (under_review = false)
    AND (
      ((group_id IS NULL) AND (assigned_to IS NULL) AND NOT public.ganamos_post_has_assignees(id))
      OR (auth.uid() IS NOT NULL AND (
        (user_id = auth.uid())
        OR (assigned_to = auth.uid())
        OR (EXISTS (
          SELECT 1 FROM group_members
          WHERE group_members.group_id = posts.group_id
            AND (group_members.status)::text = 'approved'::text
            AND (
              group_members.user_id = auth.uid()
              OR group_members.user_id IN (
                SELECT connected_accounts.connected_user_id FROM connected_accounts
                WHERE connected_accounts.primary_user_id = auth.uid()
              )
            )
        ))
        OR (EXISTS (
          SELECT 1 FROM connected_accounts
          WHERE connected_accounts.primary_user_id = auth.uid()
            AND connected_accounts.connected_user_id = posts.user_id
        ))
        OR ((assigned_to IS NOT NULL) AND (EXISTS (
          SELECT 1 FROM connected_accounts
          WHERE connected_accounts.primary_user_id = auth.uid()
            AND connected_accounts.connected_user_id = posts.assigned_to
        )))
        OR public.ganamos_post_assigned_to_caller(id)
      ))
    )
  )
  WITH CHECK (
    (under_review = true)
    AND (
      ((auth.uid() IS NOT NULL) AND ((submitted_fix_by_id)::text = (auth.uid())::text))
      OR ((auth.uid() IS NULL) AND (submitted_fix_by_id IS NULL))
    )
  );

-- ---------------------------------------------------------------------------
-- 4. Who may be assigned, and create_post_atomic
-- ---------------------------------------------------------------------------
-- p_target may be assigned a job by p_actor (the signed-in user; NULL for the
-- service role) posting as p_poster (themselves, or a kid they act as) when
-- the target is an active account and:
--   * not a kid account (adults are found by username today; co-parents are
--     adults, so they're covered here), or
--   * a linked kid of the actor or the poster (connected_accounts; co-parents
--     have via_family links to the family's kids), or
--   * an approved member of a group the actor or the poster is an approved
--     member of.
-- Any other kid account is refused. Internal: not callable by clients.
CREATE OR REPLACE FUNCTION public.ganamos_can_assign(p_actor UUID, p_poster UUID, p_target UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH base AS (
    SELECT p_poster AS id WHERE p_poster IS NOT NULL
    UNION
    SELECT p_actor WHERE p_actor IS NOT NULL
  ),
  target AS (
    SELECT p.id, public.ganamos_is_kid_email(p.email) AS is_kid
    FROM public.profiles p
    WHERE p.id = p_target
      AND COALESCE(p.status, 'active') = 'active'
  )
  SELECT CASE
    WHEN p_target IS NULL OR NOT EXISTS (SELECT 1 FROM target) THEN FALSE
    WHEN p_target = p_poster THEN FALSE
    WHEN NOT (SELECT is_kid FROM target) THEN TRUE
    WHEN EXISTS (
      SELECT 1 FROM public.connected_accounts ca
      JOIN base b ON b.id = ca.primary_user_id
      WHERE ca.connected_user_id = p_target
    ) THEN TRUE
    ELSE EXISTS (
      SELECT 1
      FROM public.group_members mine
      JOIN base b ON b.id = mine.user_id
      JOIN public.group_members theirs ON theirs.group_id = mine.group_id
      WHERE theirs.user_id = p_target
        AND mine.status = 'approved'
        AND theirs.status = 'approved'
    )
  END;
$$;

REVOKE ALL ON FUNCTION public.ganamos_can_assign(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ganamos_can_assign(UUID, UUID, UUID) TO service_role;

-- For the app's "Post to" search: which of p_ids may the caller assign when
-- posting as p_user_id (themselves or a linked kid)? Same rule as
-- create_post_atomic. At most 50 ids.
CREATE OR REPLACE FUNCTION public.assignable_user_ids(p_user_id UUID, p_ids UUID[])
RETURNS UUID[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor UUID := auth.uid();
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Not authenticated';
  END IF;
  IF p_user_id IS NULL OR (v_actor <> p_user_id AND NOT EXISTS (
    SELECT 1 FROM public.connected_accounts ca
    WHERE ca.primary_user_id = v_actor AND ca.connected_user_id = p_user_id
  )) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Unauthorized account';
  END IF;
  IF COALESCE(cardinality(p_ids), 0) > 50 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Too many ids';
  END IF;
  RETURN COALESCE((
    SELECT array_agg(DISTINCT t.id)
    FROM unnest(COALESCE(p_ids, '{}'::UUID[])) AS t(id)
    WHERE public.ganamos_can_assign(v_actor, p_user_id, t.id)
  ), '{}'::UUID[]);
END;
$$;

REVOKE ALL ON FUNCTION public.assignable_user_ids(UUID, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assignable_user_ids(UUID, UUID[]) TO authenticated, service_role;

-- Adding a parameter makes a new overload: drop the old signature first so
-- PostgREST can't resolve a call to the version without the checks
DROP FUNCTION IF EXISTS public.create_post_atomic(uuid,uuid,text,text,text,boolean,text,double precision,double precision,integer,uuid,uuid,text,text,text,timestamp with time zone,text);

CREATE FUNCTION public.create_post_atomic(p_post_id uuid, p_user_id uuid, p_title text, p_description text, p_image_url text DEFAULT NULL::text, p_has_image boolean DEFAULT false, p_location text DEFAULT NULL::text, p_latitude double precision DEFAULT NULL::double precision, p_longitude double precision DEFAULT NULL::double precision, p_reward integer DEFAULT 0, p_group_id uuid DEFAULT NULL::uuid, p_assigned_to uuid DEFAULT NULL::uuid, p_city text DEFAULT NULL::text, p_created_by text DEFAULT NULL::text, p_created_by_avatar text DEFAULT NULL::text, p_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_memo text DEFAULT NULL::text, p_assignees uuid[] DEFAULT NULL::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor_id UUID := auth.uid();
  v_is_service BOOLEAN := COALESCE(NULLIF(current_setting('request.jwt.claims', TRUE), '')::jsonb->>'role', '') = 'service_role';
  v_balance INTEGER;
  v_pending BIGINT;
  v_new_balance INTEGER;
  v_transaction_id UUID;
  v_reward_allowed BOOLEAN;
  v_live_allowed BOOLEAN;
  v_assignees UUID[];
  v_assignee UUID;
BEGIN
  IF v_actor_id IS NULL AND NOT v_is_service THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Not authenticated';
  END IF;

  IF p_post_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Post ID and user ID are required';
  END IF;

  IF NOT v_is_service AND v_actor_id <> p_user_id AND NOT EXISTS (
    SELECT 1 FROM public.connected_accounts ca
    WHERE ca.primary_user_id = v_actor_id AND ca.connected_user_id = p_user_id
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Unauthorized account';
  END IF;

  IF NULLIF(BTRIM(p_title), '') IS NULL OR NULLIF(BTRIM(p_description), '') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Title and description are required';
  END IF;

  IF p_reward IS NULL OR p_reward < 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Reward cannot be negative';
  END IF;

  -- Never to its own poster (refused, rather than quietly dropped: a job
  -- meant for one person must not end up public)
  IF p_assigned_to = p_user_id OR p_user_id = ANY (COALESCE(p_assignees, '{}'::UUID[])) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A job can''t be sent to its poster';
  END IF;

  -- Who the job is for: p_assigned_to (older callers) first, then
  -- p_assignees in order; no NULLs, no repeats
  SELECT COALESCE(array_agg(d.u ORDER BY d.ord), '{}'::UUID[]) INTO v_assignees
  FROM (
    SELECT s.u, MIN(s.ord) AS ord
    FROM (
      SELECT p_assigned_to AS u, 0::BIGINT AS ord WHERE p_assigned_to IS NOT NULL
      UNION ALL
      SELECT a.u, a.ord FROM unnest(COALESCE(p_assignees, '{}'::UUID[])) WITH ORDINALITY AS a(u, ord)
      WHERE a.u IS NOT NULL
    ) s
    WHERE s.u <> p_user_id
    GROUP BY s.u
  ) d;

  IF cardinality(v_assignees) > 10 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A job can be sent to at most 10 people';
  END IF;

  IF p_group_id IS NOT NULL AND cardinality(v_assignees) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A job goes to a group or to people, not both';
  END IF;

  -- Posting into a group: only as one of its approved members
  IF p_group_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.group_members gm
    WHERE gm.group_id = p_group_id AND gm.user_id = p_user_id AND gm.status = 'approved'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Not a member of this group';
  END IF;

  FOREACH v_assignee IN ARRAY v_assignees LOOP
    IF NOT public.ganamos_can_assign(v_actor_id, p_user_id, v_assignee) THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Not allowed to assign this person';
    END IF;
  END LOOP;

  SELECT allowed INTO v_live_allowed FROM public.check_live_posts_cap() LIMIT 1;
  IF COALESCE(v_live_allowed, TRUE) = FALSE THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'The live post limit has been reached';
  END IF;

  IF p_reward > 0 THEN
    SELECT allowed INTO v_reward_allowed
    FROM public.check_post_reward_cap(p_user_id, p_reward) LIMIT 1;
    IF COALESCE(v_reward_allowed, TRUE) = FALSE THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Post reward exceeds the maximum allowed amount';
    END IF;

    SELECT balance INTO v_balance
    FROM public.profiles WHERE id = p_user_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'User profile not found';
    END IF;

    SELECT COALESCE(SUM(amount), 0) INTO v_pending
    FROM public.transactions
    WHERE user_id = p_user_id
      AND type = 'withdrawal'
      AND status IN ('pending', 'pending_approval');

    IF v_balance - v_pending < p_reward THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Insufficient balance';
    END IF;
    v_new_balance := v_balance - p_reward;
  ELSE
    SELECT balance INTO v_balance FROM public.profiles WHERE id = p_user_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'User profile not found';
    END IF;
    v_new_balance := v_balance;
  END IF;

  INSERT INTO public.posts (
    id, user_id, created_by, created_by_avatar, title, description,
    image_url, has_image, location, latitude, longitude, reward,
    claimed, fixed, group_id, assigned_to, city, is_anonymous, expires_at
  ) VALUES (
    p_post_id, p_user_id, p_created_by, p_created_by_avatar,
    BTRIM(p_title), BTRIM(p_description), p_image_url, p_has_image,
    NULLIF(BTRIM(p_location), ''), p_latitude, p_longitude, p_reward,
    FALSE, FALSE, p_group_id, v_assignees[1], NULLIF(BTRIM(p_city), ''),
    FALSE, p_expires_at
  );

  -- In the order given (created_at a microsecond apart)
  INSERT INTO public.post_assignees (post_id, user_id, created_at)
  SELECT p_post_id, a.u, NOW() + (a.ord * INTERVAL '1 microsecond')
  FROM unnest(v_assignees) WITH ORDINALITY AS a(u, ord);

  IF p_reward > 0 THEN
    INSERT INTO public.transactions (user_id, type, amount, status, memo)
    VALUES (p_user_id, 'internal', -p_reward, 'completed',
      COALESCE(NULLIF(BTRIM(p_memo), ''), 'Post reward for issue'))
    RETURNING id INTO v_transaction_id;

    PERFORM set_config('ganamos.payout_update', 'on', true);
    UPDATE public.posts SET funding_transaction_id = v_transaction_id WHERE id = p_post_id;
    PERFORM set_config('ganamos.payout_update', 'off', true);

    UPDATE public.profiles
    SET balance = v_new_balance, updated_at = NOW()
    WHERE id = p_user_id AND balance = v_balance;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Balance changed concurrently; please retry';
    END IF;
  END IF;

  INSERT INTO public.activities (
    id, user_id, type, related_id, related_table, timestamp, metadata
  ) VALUES (
    gen_random_uuid(), p_user_id, 'post', p_post_id, 'posts', NOW(),
    jsonb_strip_nulls(jsonb_build_object(
      'title', COALESCE(NULLIF(BTRIM(p_memo), ''), BTRIM(p_title)),
      'reward', p_reward, 'transaction_id', v_transaction_id
    ))
  );

  RETURN jsonb_build_object(
    'success', TRUE, 'post_id', p_post_id,
    'transaction_id', v_transaction_id, 'new_balance', v_new_balance
  );
END;
$function$;

-- As today: authenticated and service_role only
REVOKE ALL ON FUNCTION public.create_post_atomic(uuid,uuid,text,text,text,boolean,text,double precision,double precision,integer,uuid,uuid,text,text,text,timestamp with time zone,text,uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_post_atomic(uuid,uuid,text,text,text,boolean,text,double precision,double precision,integer,uuid,uuid,text,text,text,timestamp with time zone,text,uuid[]) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. ganamos_can_view_profile: a job's poster sees the kids it was sent to
-- ---------------------------------------------------------------------------
-- Before: the poster of a (not deleted) job sees a kid who is its
-- assigned_to, fixed_by or submitted_fix_by_id. After: also a kid in the
-- job's post_assignees. Everything else unchanged.

CREATE OR REPLACE FUNCTION public.ganamos_can_view_profile(p_target uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH viewer AS (
    -- The caller, and the kids they're a linked parent of (whom they can act as)
    SELECT auth.uid() AS id WHERE auth.uid() IS NOT NULL
    UNION
    SELECT ca.connected_user_id FROM connected_accounts ca
    WHERE auth.uid() IS NOT NULL AND ca.primary_user_id = auth.uid()
  )
  SELECT CASE
    WHEN p_target IS NULL THEN FALSE
    -- Not a kid account: readable, as before
    WHEN NOT EXISTS (
      SELECT 1 FROM profiles p WHERE p.id = p_target AND public.ganamos_is_kid_email(p.email)
    ) THEN TRUE
    -- The kid themself, or the caller's own (linked) kid
    WHEN EXISTS (SELECT 1 FROM viewer v WHERE v.id = p_target) THEN TRUE
    -- In a group with the kid (or reviewing the kid's request to join one)
    -- The poster of a (not deleted) job the kid was assigned, submitted a
    -- fix to or fixed: they hired the kid and review and pay them
    WHEN EXISTS (
      SELECT 1
      FROM posts po
      JOIN viewer v ON v.id = po.user_id
      WHERE po.deleted_at IS NULL
        AND (
          po.assigned_to = p_target
          OR po.fixed_by = p_target
          OR po.submitted_fix_by_id = p_target::text
          OR EXISTS (
            SELECT 1 FROM post_assignees pa
            WHERE pa.post_id = po.id AND pa.user_id = p_target
          )
        )
    ) THEN TRUE
    ELSE EXISTS (
      SELECT 1
      FROM group_members mine
      JOIN viewer v ON v.id = mine.user_id
      JOIN group_members theirs ON theirs.group_id = mine.group_id
      WHERE theirs.user_id = p_target
        AND mine.status = 'approved'
        AND (
          theirs.status = 'approved'
          OR (theirs.status = 'pending' AND mine.role = 'admin')
        )
    )
  END;
$function$;

-- ---------------------------------------------------------------------------
-- 6. remove_kid_account and post_assignees
-- ---------------------------------------------------------------------------
-- The kid's profile is soft-deleted, so ON DELETE CASCADE never fires.
-- Before -> after:
--   * locks: + posts the kid is in post_assignees for
--   * fix_in_review: + an under-review post the kid is an assignee of
--   * open_jobs ("sent only to them", cancelled by the app first): assigned
--     to the kid (assigned_to or post_assignees), no group, and NO other
--     assignee. A job sent to the kid and others stays posted for the
--     others: its assigned_to moves to the next assignee and the kid's
--     post_assignees row is removed (open jobs only; history stays).

CREATE OR REPLACE FUNCTION public.remove_kid_account(p_parent_id uuid, p_kid_id uuid, p_check_only boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_kid RECORD;
  v_parent RECORD;
  v_amount BIGINT;
  v_balance BIGINT;
  v_parent_balance BIGINT;
  v_after BIGINT;
  v_rows INTEGER;
  v_now TIMESTAMPTZ := NOW();
  v_kid_name TEXT;
  v_parent_name TEXT;
  v_kid_tx UUID := gen_random_uuid();
  v_parent_tx UUID := gen_random_uuid();
  v_devices UUID[];
  v_removed_by UUID;
BEGIN
  IF p_parent_id IS NULL OR p_kid_id IS NULL OR p_parent_id = p_kid_id THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_request');
  END IF;

  -- Posts first (pay_fix_reward and refund_post_reward lock a post, then a
  -- profile), then both profiles lowest id first (as atomic_transfer does):
  -- serializes this kid's money with withdrawals, transfers, payouts, refunds
  IF NOT p_check_only THEN
    PERFORM 1 FROM posts
    WHERE deleted_at IS NULL
      AND (user_id = p_kid_id OR assigned_to = p_kid_id OR fixed_by = p_kid_id
           OR submitted_fix_by_id = p_kid_id::text
           OR id IN (SELECT pa.post_id FROM post_assignees pa WHERE pa.user_id = p_kid_id))
    ORDER BY id FOR UPDATE;
  END IF;
  PERFORM 1 FROM profiles WHERE id IN (p_kid_id, p_parent_id) ORDER BY id FOR UPDATE;

  SELECT id, email, status, balance, name, username
    INTO v_kid FROM profiles WHERE id = p_kid_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;
  v_kid_name := COALESCE(NULLIF(SPLIT_PART(TRIM(COALESCE(v_kid.name, '')), ' ', 1), ''), v_kid.username, 'your kid');

  -- Already removed: the same parent's retry gets the first result back
  SELECT parent_id INTO v_removed_by FROM removed_kids WHERE kid_id = p_kid_id;
  IF v_removed_by IS NOT NULL OR v_kid.status = 'deleted' THEN
    IF v_removed_by = p_parent_id THEN
      RETURN jsonb_build_object('ok', TRUE, 'repeat', TRUE, 'moved', 0, 'device_ids', '[]'::jsonb, 'kid_name', v_kid_name);
    END IF;
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;

  SELECT id, email, status, name, balance INTO v_parent FROM profiles WHERE id = p_parent_id;
  IF NOT FOUND OR COALESCE(v_parent.status, 'active') <> 'active'
     OR LOWER(COALESCE(v_parent.email, '')) LIKE '%@ganamos.app' THEN
    -- A kid account can't remove anyone
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_allowed');
  END IF;
  v_parent_name := COALESCE(NULLIF(SPLIT_PART(TRIM(COALESCE(v_parent.name, '')), ' ', 1), ''), 'your parent');

  -- Only the parent who created the kid's account: their direct link (a
  -- family's links have via_family set and never count)
  IF NOT EXISTS (
    SELECT 1 FROM connected_accounts
    WHERE primary_user_id = p_parent_id AND connected_user_id = p_kid_id AND via_family IS NULL
  ) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_allowed');
  END IF;

  -- Only a managed kid account (no login of its own) is deleted this way
  IF LOWER(COALESCE(v_kid.email, '')) NOT LIKE '%@ganamos.app' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_a_kid_account');
  END IF;
  IF COALESCE(v_kid.status, 'active') <> 'active' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_active');
  END IF;
  IF COALESCE(v_kid.balance, 0) < 0 THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'negative_balance');
  END IF;

  -- Money still moving for the kid: wait until it's settled
  IF EXISTS (
    SELECT 1 FROM transactions
    WHERE user_id = p_kid_id AND type = 'withdrawal'
      AND status IN ('pending', 'pending_approval', 'processing')
  ) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'payout_in_flight');
  END IF;
  IF EXISTS (
    SELECT 1 FROM posts
    WHERE deleted_at IS NULL AND COALESCE(under_review, FALSE)
      AND (submitted_fix_by_id = p_kid_id::text OR assigned_to = p_kid_id OR user_id = p_kid_id
           OR EXISTS (SELECT 1 FROM post_assignees pa WHERE pa.post_id = posts.id AND pa.user_id = p_kid_id))
  ) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'fix_in_review');
  END IF;
  -- A job they've just been approved for, its reward not paid yet (the
  -- approval and the payout are two steps). Older unpaid ones are old
  -- records, not a payout in progress.
  IF EXISTS (
    SELECT 1 FROM posts
    WHERE deleted_at IS NULL AND COALESCE(fixed, FALSE) AND fixed_by = p_kid_id
      AND reward_paid_at IS NULL AND anonymous_reward_paid_at IS NULL
      AND COALESCE(reward, 0) > 0
      AND COALESCE(fixed_at, v_now) > v_now - INTERVAL '1 day'
  ) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'reward_pending');
  END IF;

  -- The app's check: all clear, it may now cancel the posts below
  IF p_check_only THEN
    RETURN jsonb_build_object('ok', TRUE, 'check', TRUE, 'kid_name', v_kid_name);
  END IF;

  -- Their own open posts, and jobs sent only to them (no group and no other
  -- assignee: nobody else can see or take one), are cancelled and refunded by
  -- the app first
  IF EXISTS (
    SELECT 1 FROM posts
    WHERE deleted_at IS NULL AND NOT COALESCE(fixed, FALSE)
      AND (
        user_id = p_kid_id
        OR (
          group_id IS NULL
          AND (assigned_to = p_kid_id
               OR EXISTS (SELECT 1 FROM post_assignees pa WHERE pa.post_id = posts.id AND pa.user_id = p_kid_id))
          AND NOT EXISTS (SELECT 1 FROM post_assignees pa WHERE pa.post_id = posts.id AND pa.user_id <> p_kid_id)
        )
      )
  ) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'open_jobs');
  END IF;

  -- A group job assigned to them stays posted, for the rest of the group
  UPDATE posts SET assigned_to = NULL
  WHERE assigned_to = p_kid_id AND group_id IS NOT NULL
    AND deleted_at IS NULL AND NOT COALESCE(fixed, FALSE);

  -- A job sent to them and others stays posted, for the others
  UPDATE posts po SET assigned_to = (
    SELECT pa.user_id FROM post_assignees pa
    WHERE pa.post_id = po.id AND pa.user_id <> p_kid_id
    ORDER BY pa.created_at, pa.user_id LIMIT 1
  )
  WHERE po.assigned_to = p_kid_id AND po.group_id IS NULL
    AND po.deleted_at IS NULL AND NOT COALESCE(po.fixed, FALSE)
    AND EXISTS (SELECT 1 FROM post_assignees pa WHERE pa.post_id = po.id AND pa.user_id <> p_kid_id);
  DELETE FROM post_assignees pa USING posts po
  WHERE pa.post_id = po.id AND pa.user_id = p_kid_id
    AND po.deleted_at IS NULL AND NOT COALESCE(po.fixed, FALSE);

  -- Their pets first: removing one ends any game room it's in, which refunds
  -- the bets (to the kid too), so the balance is read after that. Each pet
  -- goes back to its setup screen.
  WITH gone AS (DELETE FROM devices WHERE user_id = p_kid_id RETURNING id)
  SELECT COALESCE(ARRAY_AGG(id), '{}') INTO v_devices FROM gone;

  -- The kid's sats go to the removing parent
  SELECT balance INTO v_balance FROM profiles WHERE id = p_kid_id;
  SELECT balance INTO v_parent_balance FROM profiles WHERE id = p_parent_id;
  IF COALESCE(v_balance, 0) < 0 THEN
    RAISE EXCEPTION 'remove_kid_account: negative balance';
  END IF;
  v_amount := COALESCE(v_balance, 0);
  IF v_amount > 0 THEN
    UPDATE profiles SET balance = balance - v_amount, updated_at = v_now
    WHERE id = p_kid_id AND balance = v_balance;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'remove_kid_account: kid balance update failed';
    END IF;
    SELECT balance INTO v_after FROM profiles WHERE id = p_kid_id;
    IF v_after IS DISTINCT FROM 0 THEN
      -- The balance guard trigger keeps old values for callers it doesn't trust
      RAISE EXCEPTION 'remove_kid_account: kid balance did not change';
    END IF;

    UPDATE profiles SET balance = COALESCE(balance, 0) + v_amount, updated_at = v_now
    WHERE id = p_parent_id
    RETURNING balance INTO v_after;
    IF v_after IS DISTINCT FROM COALESCE(v_parent_balance, 0) + v_amount THEN
      RAISE EXCEPTION 'remove_kid_account: parent balance did not change';
    END IF;

    INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
    VALUES (v_kid_tx, p_kid_id, 'internal', -v_amount, 'completed',
            'Sats moved to ' || v_parent_name || ' (account removed)', v_now, v_now);
    INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
    VALUES (v_parent_tx, p_parent_id, 'internal', v_amount, 'completed',
            v_kid_name || '''s sats (account removed)', v_now, v_now);

    INSERT INTO activities (id, user_id, type, related_id, related_table, timestamp, metadata)
    VALUES (gen_random_uuid(), p_parent_id, 'internal', v_parent_tx, 'transactions', v_now,
            jsonb_build_object('amount', v_amount, 'memo', v_kid_name || '''s sats (account removed)',
                               'from_user_id', p_kid_id, 'from_name', v_kid_name));
  END IF;

  -- Soft delete: the auth user and history stay, so it can be restored
  UPDATE profiles
  SET status = 'deleted', deleted_at = v_now, deleted_by = p_parent_id, updated_at = v_now
  WHERE id = p_kid_id;
  IF (SELECT status FROM profiles WHERE id = p_kid_id) IS DISTINCT FROM 'deleted' THEN
    -- The status guard trigger keeps the old status for callers it doesn't trust
    RAISE EXCEPTION 'remove_kid_account: status did not change';
  END IF;
  -- From here on, sats that reach the kid go on to this parent
  INSERT INTO removed_kids (kid_id, parent_id, removed_at) VALUES (p_kid_id, p_parent_id, v_now);

  -- Off every parent's account and out of every family
  DELETE FROM connected_accounts WHERE connected_user_id = p_kid_id;
  DELETE FROM group_members gm USING groups g
  WHERE gm.group_id = g.id AND g.kind = 'family' AND gm.user_id = p_kid_id;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'repeat', FALSE,
    'moved', v_amount,
    'device_ids', to_jsonb(v_devices),
    'kid_name', v_kid_name
  );
END;
$function$;

NOTIFY pgrst, 'reload schema';

-- ===========================================================================
-- APPENDIX (for rollback): the production definitions this migration
-- replaces, read from the live database on 2026-12-27.
-- ===========================================================================
-- ---- previous create_post_atomic(uuid,uuid,text,text,text,boolean,text,double precision,double precision,integer,uuid,uuid,text,text,text,timestamp with time zone,text) ----
-- CREATE OR REPLACE FUNCTION public.create_post_atomic(p_post_id uuid, p_user_id uuid, p_title text, p_description text, p_image_url text DEFAULT NULL::text, p_has_image boolean DEFAULT false, p_location text DEFAULT NULL::text, p_latitude double precision DEFAULT NULL::double precision, p_longitude double precision DEFAULT NULL::double precision, p_reward integer DEFAULT 0, p_group_id uuid DEFAULT NULL::uuid, p_assigned_to uuid DEFAULT NULL::uuid, p_city text DEFAULT NULL::text, p_created_by text DEFAULT NULL::text, p_created_by_avatar text DEFAULT NULL::text, p_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_memo text DEFAULT NULL::text)
--  RETURNS jsonb
--  LANGUAGE plpgsql
--  SECURITY DEFINER
--  SET search_path TO 'public', 'pg_temp'
-- AS $function$
-- DECLARE
--   v_actor_id UUID := auth.uid();
--   v_is_service BOOLEAN := COALESCE(NULLIF(current_setting('request.jwt.claims', TRUE), '')::jsonb->>'role', '') = 'service_role';
--   v_balance INTEGER;
--   v_pending BIGINT;
--   v_new_balance INTEGER;
--   v_transaction_id UUID;
--   v_reward_allowed BOOLEAN;
--   v_live_allowed BOOLEAN;
-- BEGIN
--   IF v_actor_id IS NULL AND NOT v_is_service THEN
--     RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Not authenticated';
--   END IF;
--
--   IF p_post_id IS NULL OR p_user_id IS NULL THEN
--     RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Post ID and user ID are required';
--   END IF;
--
--   IF NOT v_is_service AND v_actor_id <> p_user_id AND NOT EXISTS (
--     SELECT 1 FROM public.connected_accounts ca
--     WHERE ca.primary_user_id = v_actor_id AND ca.connected_user_id = p_user_id
--   ) THEN
--     RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Unauthorized account';
--   END IF;
--
--   IF NULLIF(BTRIM(p_title), '') IS NULL OR NULLIF(BTRIM(p_description), '') IS NULL THEN
--     RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Title and description are required';
--   END IF;
--
--   IF p_reward IS NULL OR p_reward < 0 THEN
--     RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Reward cannot be negative';
--   END IF;
--
--   SELECT allowed INTO v_live_allowed FROM public.check_live_posts_cap() LIMIT 1;
--   IF COALESCE(v_live_allowed, TRUE) = FALSE THEN
--     RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'The live post limit has been reached';
--   END IF;
--
--   IF p_reward > 0 THEN
--     SELECT allowed INTO v_reward_allowed
--     FROM public.check_post_reward_cap(p_user_id, p_reward) LIMIT 1;
--     IF COALESCE(v_reward_allowed, TRUE) = FALSE THEN
--       RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Post reward exceeds the maximum allowed amount';
--     END IF;
--
--     SELECT balance INTO v_balance
--     FROM public.profiles WHERE id = p_user_id FOR UPDATE;
--     IF NOT FOUND THEN
--       RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'User profile not found';
--     END IF;
--
--     SELECT COALESCE(SUM(amount), 0) INTO v_pending
--     FROM public.transactions
--     WHERE user_id = p_user_id
--       AND type = 'withdrawal'
--       AND status IN ('pending', 'pending_approval');
--
--     IF v_balance - v_pending < p_reward THEN
--       RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Insufficient balance';
--     END IF;
--     v_new_balance := v_balance - p_reward;
--   ELSE
--     SELECT balance INTO v_balance FROM public.profiles WHERE id = p_user_id;
--     IF NOT FOUND THEN
--       RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'User profile not found';
--     END IF;
--     v_new_balance := v_balance;
--   END IF;
--
--   INSERT INTO public.posts (
--     id, user_id, created_by, created_by_avatar, title, description,
--     image_url, has_image, location, latitude, longitude, reward,
--     claimed, fixed, group_id, assigned_to, city, is_anonymous, expires_at
--   ) VALUES (
--     p_post_id, p_user_id, p_created_by, p_created_by_avatar,
--     BTRIM(p_title), BTRIM(p_description), p_image_url, p_has_image,
--     NULLIF(BTRIM(p_location), ''), p_latitude, p_longitude, p_reward,
--     FALSE, FALSE, p_group_id, p_assigned_to, NULLIF(BTRIM(p_city), ''),
--     FALSE, p_expires_at
--   );
--
--   IF p_reward > 0 THEN
--     INSERT INTO public.transactions (user_id, type, amount, status, memo)
--     VALUES (p_user_id, 'internal', -p_reward, 'completed',
--       COALESCE(NULLIF(BTRIM(p_memo), ''), 'Post reward for issue'))
--     RETURNING id INTO v_transaction_id;
--
--     PERFORM set_config('ganamos.payout_update', 'on', true);
--     UPDATE public.posts SET funding_transaction_id = v_transaction_id WHERE id = p_post_id;
--     PERFORM set_config('ganamos.payout_update', 'off', true);
--
--     UPDATE public.profiles
--     SET balance = v_new_balance, updated_at = NOW()
--     WHERE id = p_user_id AND balance = v_balance;
--     IF NOT FOUND THEN
--       RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Balance changed concurrently; please retry';
--     END IF;
--   END IF;
--
--   INSERT INTO public.activities (
--     id, user_id, type, related_id, related_table, timestamp, metadata
--   ) VALUES (
--     gen_random_uuid(), p_user_id, 'post', p_post_id, 'posts', NOW(),
--     jsonb_strip_nulls(jsonb_build_object(
--       'title', COALESCE(NULLIF(BTRIM(p_memo), ''), BTRIM(p_title)),
--       'reward', p_reward, 'transaction_id', v_transaction_id
--     ))
--   );
--
--   RETURN jsonb_build_object(
--     'success', TRUE, 'post_id', p_post_id,
--     'transaction_id', v_transaction_id, 'new_balance', v_new_balance
--   );
-- END;
-- $function$
-- ;

-- ---- previous ganamos_can_view_profile(uuid) ----
-- CREATE OR REPLACE FUNCTION public.ganamos_can_view_profile(p_target uuid)
--  RETURNS boolean
--  LANGUAGE sql
--  STABLE SECURITY DEFINER
--  SET search_path TO 'public'
-- AS $function$
--   WITH viewer AS (
--     -- The caller, and the kids they're a linked parent of (whom they can act as)
--     SELECT auth.uid() AS id WHERE auth.uid() IS NOT NULL
--     UNION
--     SELECT ca.connected_user_id FROM connected_accounts ca
--     WHERE auth.uid() IS NOT NULL AND ca.primary_user_id = auth.uid()
--   )
--   SELECT CASE
--     WHEN p_target IS NULL THEN FALSE
--     -- Not a kid account: readable, as before
--     WHEN NOT EXISTS (
--       SELECT 1 FROM profiles p WHERE p.id = p_target AND public.ganamos_is_kid_email(p.email)
--     ) THEN TRUE
--     -- The kid themself, or the caller's own (linked) kid
--     WHEN EXISTS (SELECT 1 FROM viewer v WHERE v.id = p_target) THEN TRUE
--     -- In a group with the kid (or reviewing the kid's request to join one)
--     -- The poster of a (not deleted) job the kid was assigned, submitted a
--     -- fix to or fixed: they hired the kid and review and pay them
--     WHEN EXISTS (
--       SELECT 1
--       FROM posts po
--       JOIN viewer v ON v.id = po.user_id
--       WHERE po.deleted_at IS NULL
--         AND (
--           po.assigned_to = p_target
--           OR po.fixed_by = p_target
--           OR po.submitted_fix_by_id = p_target::text
--         )
--     ) THEN TRUE
--     ELSE EXISTS (
--       SELECT 1
--       FROM group_members mine
--       JOIN viewer v ON v.id = mine.user_id
--       JOIN group_members theirs ON theirs.group_id = mine.group_id
--       WHERE theirs.user_id = p_target
--         AND mine.status = 'approved'
--         AND (
--           theirs.status = 'approved'
--           OR (theirs.status = 'pending' AND mine.role = 'admin')
--         )
--     )
--   END;
-- $function$
-- ;

-- ---- previous remove_kid_account(uuid,uuid,boolean) ----
-- CREATE OR REPLACE FUNCTION public.remove_kid_account(p_parent_id uuid, p_kid_id uuid, p_check_only boolean DEFAULT false)
--  RETURNS jsonb
--  LANGUAGE plpgsql
--  SECURITY DEFINER
--  SET search_path TO 'public', 'pg_temp'
-- AS $function$
-- DECLARE
--   v_kid RECORD;
--   v_parent RECORD;
--   v_amount BIGINT;
--   v_balance BIGINT;
--   v_parent_balance BIGINT;
--   v_after BIGINT;
--   v_rows INTEGER;
--   v_now TIMESTAMPTZ := NOW();
--   v_kid_name TEXT;
--   v_parent_name TEXT;
--   v_kid_tx UUID := gen_random_uuid();
--   v_parent_tx UUID := gen_random_uuid();
--   v_devices UUID[];
--   v_removed_by UUID;
-- BEGIN
--   IF p_parent_id IS NULL OR p_kid_id IS NULL OR p_parent_id = p_kid_id THEN
--     RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_request');
--   END IF;
--
--   -- Posts first (pay_fix_reward and refund_post_reward lock a post, then a
--   -- profile), then both profiles lowest id first (as atomic_transfer does):
--   -- serializes this kid's money with withdrawals, transfers, payouts, refunds
--   IF NOT p_check_only THEN
--     PERFORM 1 FROM posts
--     WHERE deleted_at IS NULL
--       AND (user_id = p_kid_id OR assigned_to = p_kid_id OR fixed_by = p_kid_id
--            OR submitted_fix_by_id = p_kid_id::text)
--     ORDER BY id FOR UPDATE;
--   END IF;
--   PERFORM 1 FROM profiles WHERE id IN (p_kid_id, p_parent_id) ORDER BY id FOR UPDATE;
--
--   SELECT id, email, status, balance, name, username
--     INTO v_kid FROM profiles WHERE id = p_kid_id;
--   IF NOT FOUND THEN
--     RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
--   END IF;
--   v_kid_name := COALESCE(NULLIF(SPLIT_PART(TRIM(COALESCE(v_kid.name, '')), ' ', 1), ''), v_kid.username, 'your kid');
--
--   -- Already removed: the same parent's retry gets the first result back
--   SELECT parent_id INTO v_removed_by FROM removed_kids WHERE kid_id = p_kid_id;
--   IF v_removed_by IS NOT NULL OR v_kid.status = 'deleted' THEN
--     IF v_removed_by = p_parent_id THEN
--       RETURN jsonb_build_object('ok', TRUE, 'repeat', TRUE, 'moved', 0, 'device_ids', '[]'::jsonb, 'kid_name', v_kid_name);
--     END IF;
--     RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
--   END IF;
--
--   SELECT id, email, status, name, balance INTO v_parent FROM profiles WHERE id = p_parent_id;
--   IF NOT FOUND OR COALESCE(v_parent.status, 'active') <> 'active'
--      OR LOWER(COALESCE(v_parent.email, '')) LIKE '%@ganamos.app' THEN
--     -- A kid account can't remove anyone
--     RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_allowed');
--   END IF;
--   v_parent_name := COALESCE(NULLIF(SPLIT_PART(TRIM(COALESCE(v_parent.name, '')), ' ', 1), ''), 'your parent');
--
--   -- Only the parent who created the kid's account: their direct link (a
--   -- family's links have via_family set and never count)
--   IF NOT EXISTS (
--     SELECT 1 FROM connected_accounts
--     WHERE primary_user_id = p_parent_id AND connected_user_id = p_kid_id AND via_family IS NULL
--   ) THEN
--     RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_allowed');
--   END IF;
--
--   -- Only a managed kid account (no login of its own) is deleted this way
--   IF LOWER(COALESCE(v_kid.email, '')) NOT LIKE '%@ganamos.app' THEN
--     RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_a_kid_account');
--   END IF;
--   IF COALESCE(v_kid.status, 'active') <> 'active' THEN
--     RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_active');
--   END IF;
--   IF COALESCE(v_kid.balance, 0) < 0 THEN
--     RETURN jsonb_build_object('ok', FALSE, 'reason', 'negative_balance');
--   END IF;
--
--   -- Money still moving for the kid: wait until it's settled
--   IF EXISTS (
--     SELECT 1 FROM transactions
--     WHERE user_id = p_kid_id AND type = 'withdrawal'
--       AND status IN ('pending', 'pending_approval', 'processing')
--   ) THEN
--     RETURN jsonb_build_object('ok', FALSE, 'reason', 'payout_in_flight');
--   END IF;
--   IF EXISTS (
--     SELECT 1 FROM posts
--     WHERE deleted_at IS NULL AND COALESCE(under_review, FALSE)
--       AND (submitted_fix_by_id = p_kid_id::text OR assigned_to = p_kid_id OR user_id = p_kid_id)
--   ) THEN
--     RETURN jsonb_build_object('ok', FALSE, 'reason', 'fix_in_review');
--   END IF;
--   -- A job they've just been approved for, its reward not paid yet (the
--   -- approval and the payout are two steps). Older unpaid ones are old
--   -- records, not a payout in progress.
--   IF EXISTS (
--     SELECT 1 FROM posts
--     WHERE deleted_at IS NULL AND COALESCE(fixed, FALSE) AND fixed_by = p_kid_id
--       AND reward_paid_at IS NULL AND anonymous_reward_paid_at IS NULL
--       AND COALESCE(reward, 0) > 0
--       AND COALESCE(fixed_at, v_now) > v_now - INTERVAL '1 day'
--   ) THEN
--     RETURN jsonb_build_object('ok', FALSE, 'reason', 'reward_pending');
--   END IF;
--
--   -- The app's check: all clear, it may now cancel the posts below
--   IF p_check_only THEN
--     RETURN jsonb_build_object('ok', TRUE, 'check', TRUE, 'kid_name', v_kid_name);
--   END IF;
--
--   -- Their own open posts, and jobs sent only to them (no group: nobody else
--   -- can see or take one), are cancelled and refunded by the app first
--   IF EXISTS (
--     SELECT 1 FROM posts
--     WHERE deleted_at IS NULL AND NOT COALESCE(fixed, FALSE)
--       AND (user_id = p_kid_id OR (assigned_to = p_kid_id AND group_id IS NULL))
--   ) THEN
--     RETURN jsonb_build_object('ok', FALSE, 'reason', 'open_jobs');
--   END IF;
--
--   -- A group job assigned to them stays posted, for the rest of the group
--   UPDATE posts SET assigned_to = NULL
--   WHERE assigned_to = p_kid_id AND group_id IS NOT NULL
--     AND deleted_at IS NULL AND NOT COALESCE(fixed, FALSE);
--
--   -- Their pets first: removing one ends any game room it's in, which refunds
--   -- the bets (to the kid too), so the balance is read after that. Each pet
--   -- goes back to its setup screen.
--   WITH gone AS (DELETE FROM devices WHERE user_id = p_kid_id RETURNING id)
--   SELECT COALESCE(ARRAY_AGG(id), '{}') INTO v_devices FROM gone;
--
--   -- The kid's sats go to the removing parent
--   SELECT balance INTO v_balance FROM profiles WHERE id = p_kid_id;
--   SELECT balance INTO v_parent_balance FROM profiles WHERE id = p_parent_id;
--   IF COALESCE(v_balance, 0) < 0 THEN
--     RAISE EXCEPTION 'remove_kid_account: negative balance';
--   END IF;
--   v_amount := COALESCE(v_balance, 0);
--   IF v_amount > 0 THEN
--     UPDATE profiles SET balance = balance - v_amount, updated_at = v_now
--     WHERE id = p_kid_id AND balance = v_balance;
--     GET DIAGNOSTICS v_rows = ROW_COUNT;
--     IF v_rows <> 1 THEN
--       RAISE EXCEPTION 'remove_kid_account: kid balance update failed';
--     END IF;
--     SELECT balance INTO v_after FROM profiles WHERE id = p_kid_id;
--     IF v_after IS DISTINCT FROM 0 THEN
--       -- The balance guard trigger keeps old values for callers it doesn't trust
--       RAISE EXCEPTION 'remove_kid_account: kid balance did not change';
--     END IF;
--
--     UPDATE profiles SET balance = COALESCE(balance, 0) + v_amount, updated_at = v_now
--     WHERE id = p_parent_id
--     RETURNING balance INTO v_after;
--     IF v_after IS DISTINCT FROM COALESCE(v_parent_balance, 0) + v_amount THEN
--       RAISE EXCEPTION 'remove_kid_account: parent balance did not change';
--     END IF;
--
--     INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
--     VALUES (v_kid_tx, p_kid_id, 'internal', -v_amount, 'completed',
--             'Sats moved to ' || v_parent_name || ' (account removed)', v_now, v_now);
--     INSERT INTO transactions (id, user_id, type, amount, status, memo, created_at, updated_at)
--     VALUES (v_parent_tx, p_parent_id, 'internal', v_amount, 'completed',
--             v_kid_name || '''s sats (account removed)', v_now, v_now);
--
--     INSERT INTO activities (id, user_id, type, related_id, related_table, timestamp, metadata)
--     VALUES (gen_random_uuid(), p_parent_id, 'internal', v_parent_tx, 'transactions', v_now,
--             jsonb_build_object('amount', v_amount, 'memo', v_kid_name || '''s sats (account removed)',
--                                'from_user_id', p_kid_id, 'from_name', v_kid_name));
--   END IF;
--
--   -- Soft delete: the auth user and history stay, so it can be restored
--   UPDATE profiles
--   SET status = 'deleted', deleted_at = v_now, deleted_by = p_parent_id, updated_at = v_now
--   WHERE id = p_kid_id;
--   IF (SELECT status FROM profiles WHERE id = p_kid_id) IS DISTINCT FROM 'deleted' THEN
--     -- The status guard trigger keeps the old status for callers it doesn't trust
--     RAISE EXCEPTION 'remove_kid_account: status did not change';
--   END IF;
--   -- From here on, sats that reach the kid go on to this parent
--   INSERT INTO removed_kids (kid_id, parent_id, removed_at) VALUES (p_kid_id, p_parent_id, v_now);
--
--   -- Off every parent's account and out of every family
--   DELETE FROM connected_accounts WHERE connected_user_id = p_kid_id;
--   DELETE FROM group_members gm USING groups g
--   WHERE gm.group_id = g.id AND g.kind = 'family' AND gm.user_id = p_kid_id;
--
--   RETURN jsonb_build_object(
--     'ok', TRUE,
--     'repeat', FALSE,
--     'moved', v_amount,
--     'device_ids', to_jsonb(v_devices),
--     'kid_name', v_kid_name
--   );
-- END;
-- $function$
-- ;

-- ---- previous protect_post_financial_fields() ----
-- CREATE OR REPLACE FUNCTION public.protect_post_financial_fields()
--  RETURNS trigger
--  LANGUAGE plpgsql
--  SECURITY DEFINER
--  SET search_path TO 'public'
-- AS $function$
-- BEGIN
--   IF current_setting('request.jwt.claims', true)::json->>'role' = 'service_role' THEN
--     RETURN NEW;
--   END IF;
--   -- Trusted, audited SECURITY DEFINER functions (review_submitted_fix_atomic,
--   -- close_issue_atomic) do their own authorization and set this flag,
--   -- transaction-locally, around their post updates. Browsers can't set it.
--   IF current_setting('ganamos.trusted_update', true) = 'on' THEN
--     RETURN NEW;
--   END IF;
--
--   NEW.reward := OLD.reward;
--   NEW.original_reward := OLD.original_reward;
--   NEW.fixed := OLD.fixed;
--   NEW.fixed_by := OLD.fixed_by;
--   NEW.fixed_at := OLD.fixed_at;
--   -- Who is entitled to claim the reward is decided server-side only.
--   NEW.fixed_by_is_anonymous := OLD.fixed_by_is_anonymous;
--   NEW.total_boost_amount := OLD.total_boost_amount;
--
--   NEW.user_id := OLD.user_id;
--   NEW.is_anonymous := OLD.is_anonymous;
--   NEW.funding_r_hash := OLD.funding_r_hash;
--   NEW.funding_status := OLD.funding_status;
--   NEW.funding_payment_request := OLD.funding_payment_request;
--   NEW.submitted_fix_payment_hash := OLD.submitted_fix_payment_hash;
--   NEW.deleted_at := OLD.deleted_at;
--   IF NEW.expires_at IS DISTINCT FROM OLD.expires_at AND NOT (
--        auth.uid() = OLD.user_id
--        OR EXISTS (
--          SELECT 1 FROM connected_accounts ca
--          WHERE ca.primary_user_id = auth.uid() AND ca.connected_user_id = OLD.user_id
--        )
--      ) THEN
--     NEW.expires_at := OLD.expires_at;
--   END IF;
--   -- group_id decides who may approve and pay out (group admins). Only the
--   -- owner may move a post between groups; others (e.g. an admin deleting a
--   -- group) may only clear it.
--   IF NEW.group_id IS DISTINCT FROM OLD.group_id AND NEW.group_id IS NOT NULL AND NOT (
--        auth.uid() = OLD.user_id
--        OR EXISTS (
--          SELECT 1 FROM connected_accounts ca
--          WHERE ca.primary_user_id = auth.uid() AND ca.connected_user_id = OLD.user_id
--        )
--      ) THEN
--     NEW.group_id := OLD.group_id;
--   END IF;
--
--   IF current_setting('ganamos.payout_update', true) = 'on' THEN
--     RETURN NEW;
--   END IF;
--
--   NEW.reward_paid_at := OLD.reward_paid_at;
--   NEW.reward_paid_to := OLD.reward_paid_to;
--   NEW.reward_refunded_at := OLD.reward_refunded_at;
--   NEW.funding_transaction_id := OLD.funding_transaction_id;
--   NEW.anonymous_claim_token_hash := OLD.anonymous_claim_token_hash;
--   NEW.anonymous_reward_paid_at := OLD.anonymous_reward_paid_at;
--   NEW.anonymous_reward_payment_hash := OLD.anonymous_reward_payment_hash;
--   NEW.anonymous_reward_payment_lock := OLD.anonymous_reward_payment_lock;
--   NEW.submitted_fix_lightning_address := OLD.submitted_fix_lightning_address;
--   NEW.submitted_fix_payout_invoice := OLD.submitted_fix_payout_invoice;
--
--   RETURN NEW;
-- END;
-- $function$
-- ;

-- ---- previous policy "Anyone can submit a fix on an open post" ----
-- USING: ((fixed = false) AND (under_review = false))
-- WITH CHECK: ((under_review = true) AND (((auth.uid() IS NOT NULL) AND ((submitted_fix_by_id)::text = (auth.uid())::text)) OR ((auth.uid() IS NULL) AND (submitted_fix_by_id IS NULL))))

-- ---- previous policy "Users can view public posts or posts from their groups" ----
-- USING: (((group_id IS NULL) AND (assigned_to IS NULL)) OR (user_id = auth.uid()) OR (assigned_to = auth.uid()) OR (EXISTS ( SELECT 1
--      FROM group_members
--     WHERE ((group_members.group_id = posts.group_id) AND ((group_members.status)::text = 'approved'::text) AND ((group_members.user_id = auth.uid()) OR (group_members.user_id IN ( SELECT connected_accounts.connected_user_id
--              FROM connected_accounts
--             WHERE (connected_accounts.primary_user_id = auth.uid()))))))) OR (EXISTS ( SELECT 1
--      FROM connected_accounts
--     WHERE ((connected_accounts.primary_user_id = auth.uid()) AND (connected_accounts.connected_user_id = posts.user_id)))) OR ((assigned_to IS NOT NULL) AND (EXISTS ( SELECT 1
--      FROM connected_accounts
--     WHERE ((connected_accounts.primary_user_id = auth.uid()) AND (connected_accounts.connected_user_id = posts.assigned_to))))))
