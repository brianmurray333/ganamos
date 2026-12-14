-- Quiet hours: the hours a family's pets make no sounds (local time on each pet).
--
-- groups.quiet_start_hour / quiet_end_hour: 0-23. NULL (the default) means the
-- standard 8pm to 8am. start = end means no quiet hours. Set by a parent
-- through /api/family/game-time (action "quiet"); sent to the pets in
-- /api/device/config as quietStartHour / quietEndHour.

ALTER TABLE groups
  ADD COLUMN IF NOT EXISTS quiet_start_hour SMALLINT CHECK (quiet_start_hour IS NULL OR quiet_start_hour BETWEEN 0 AND 23),
  ADD COLUMN IF NOT EXISTS quiet_end_hour SMALLINT CHECK (quiet_end_hour IS NULL OR quiet_end_hour BETWEEN 0 AND 23);
