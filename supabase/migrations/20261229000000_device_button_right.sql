-- "Button on the right": a per-pet setting for a right-handed case. That case
-- is the same case held the other way round, so the pet flips its screen 180
-- degrees. Sent to the pet as buttonRight by GET /api/device/config.
--
-- SECURITY
-- * Same protection as the other pet settings on devices (pet_name,
--   pet_type): the devices RLS policies let only the owner, or a parent or
--   co-parent linked through connected_accounts, update the row. No extra
--   grant or trigger is needed; there is no column-level guard on devices.
-- * The app writes it only through POST /api/device/update, which checks the
--   caller server-side and accepts only a real boolean.
-- * NOT NULL DEFAULT false: every existing pet keeps today's orientation.

ALTER TABLE public.devices
  ADD COLUMN IF NOT EXISTS button_right BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN public.devices.button_right IS
  'Right-handed case: the button is on the right and the pet flips its screen 180 degrees.';
