-- Keep a kid's coin-spend history when their pet is removed or replaced.
-- pending_spends rows were deleted with their device (ON DELETE CASCADE), so
-- re-pairing a pet erased where the kid's coins went. Now the row stays with
-- the kid (user_id) and only its link to the old device is cleared.
ALTER TABLE public.pending_spends ALTER COLUMN device_id DROP NOT NULL;
ALTER TABLE public.pending_spends DROP CONSTRAINT IF EXISTS pending_spends_device_id_fkey;
ALTER TABLE public.pending_spends
  ADD CONSTRAINT pending_spends_device_id_fkey
  FOREIGN KEY (device_id) REFERENCES public.devices(id) ON DELETE SET NULL;
