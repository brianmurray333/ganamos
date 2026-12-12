-- Unpaired pets: when a pet is unpaired (or replaced) its devices row is
-- deleted, and its id is noted here. When that pet next asks for its config
-- by id, the server can answer "you were unpaired" (410) instead of a bare
-- "not found" (404), so the pet resets straight away rather than after three
-- 404s in a row. Holds only ids and times; read and written by the server
-- (service role) only.
create table if not exists public.device_unpairs (
  device_id uuid primary key,
  unpaired_at timestamptz not null default now()
);

create index if not exists device_unpairs_unpaired_at_idx on public.device_unpairs (unpaired_at);

alter table public.device_unpairs enable row level security;
-- No policies: anon and signed-in clients can neither read nor write it.
revoke all on public.device_unpairs from anon, authenticated;
