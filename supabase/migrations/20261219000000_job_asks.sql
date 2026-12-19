-- "Ask for more jobs" from a kid's Satoshi Pet: one row per ask, and the
-- limit (one per kid per hour) counted from it. Server-only: written by the
-- device API through record_job_ask (service role), never by a user session.

CREATE TABLE IF NOT EXISTS public.job_asks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  child_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS job_asks_child_idx ON public.job_asks (child_id, created_at DESC);

-- No policies: RLS on with none means user sessions can't read or write it.
ALTER TABLE public.job_asks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_asks FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.job_asks TO service_role;

-- Records an ask unless the kid asked in the last hour. Two asks at once
-- for the same kid are serialized by a transaction-scoped advisory lock.
CREATE OR REPLACE FUNCTION public.record_job_ask(p_child_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_last TIMESTAMPTZ;
  v_id UUID;
BEGIN
  IF p_child_id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'no_child');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('job_ask:' || p_child_id::text));

  SELECT MAX(created_at) INTO v_last FROM job_asks WHERE child_id = p_child_id;
  IF v_last IS NOT NULL AND v_last > v_now - INTERVAL '1 hour' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'too_soon', 'next_allowed_at', v_last + INTERVAL '1 hour');
  END IF;

  INSERT INTO job_asks (child_id, created_at) VALUES (p_child_id, v_now) RETURNING id INTO v_id;
  -- The id lets the API take the ask back when no email could be sent
  RETURN jsonb_build_object('ok', TRUE, 'id', v_id);
END;
$$;
REVOKE ALL ON FUNCTION public.record_job_ask(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_job_ask(UUID) TO service_role;
