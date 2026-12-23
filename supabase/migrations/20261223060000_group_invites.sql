-- group_invites: a group admin invites someone to a group; they're a member
-- only once they accept.
--
-- An invite is not a group_members row: a pending group_members row is a
-- request to join that an admin approves, so an invite kept there could be
-- approved by the admin who sent it. Here only the invitee can turn an invite
-- into a membership (app/api/groups/invites).
--
-- SECURITY
-- * Server-only: RLS is on with no policies and the browser roles have no
--   privileges. All reads and writes go through server routes
--   (app/api/groups/add-member, app/api/groups/invites) after their checks.
-- * Rows go when the group or either person's profile goes.

CREATE TABLE IF NOT EXISTS public.group_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  invited_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT group_invites_one_per_person UNIQUE (group_id, user_id),
  CONSTRAINT group_invites_not_self CHECK (user_id <> invited_by)
);

CREATE INDEX IF NOT EXISTS idx_group_invites_user_id ON public.group_invites (user_id);

ALTER TABLE public.group_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.group_invites FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.group_invites TO service_role;
