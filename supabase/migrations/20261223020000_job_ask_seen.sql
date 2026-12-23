-- In-app "<kid> wants more jobs" notices: which parent has seen which ask.
-- Server-only like job_asks: read/written by /api/job-asks with the service role.
CREATE TABLE IF NOT EXISTS public.job_ask_seen (
  ask_id    UUID NOT NULL REFERENCES public.job_asks(id) ON DELETE CASCADE,
  parent_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (ask_id, parent_id)
);
CREATE INDEX IF NOT EXISTS job_ask_seen_parent_idx ON public.job_ask_seen (parent_id);
ALTER TABLE public.job_ask_seen ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_ask_seen FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.job_ask_seen TO service_role;
