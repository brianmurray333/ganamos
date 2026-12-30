-- Remove "Button on the right" (right-handed case). The setting was taken out
-- of the app; GET /api/device/config now always sends buttonRight: false and
-- POST /api/device/update no longer reads or writes the column.
--
-- APPLY ONLY AFTER the app code that stops using devices.button_right is live:
-- until then the old code still writes it, and the update call would fail.
--
-- Dropping the column also removes it from the column-level grants in
-- 20261229010000_devices_column_grants.sql; nothing else to change there.

ALTER TABLE public.devices DROP COLUMN IF EXISTS button_right;
