-- Unpairing a pet deletes its devices row. pickleball_games.host_device_id
-- referenced devices with the default NO ACTION, so the delete failed for any
-- pet that had ever hosted a pickleball lobby ("Unpair Failed" in the app).
-- Keep those game rows (host_user_id still says whose they were) and clear the
-- device link instead. The table's wager code was never deployed (see
-- 20261126000000_game_rooms.sql), so no sats are held in these rows.
DO $$
BEGIN
  IF to_regclass('public.pickleball_games') IS NOT NULL THEN
    ALTER TABLE pickleball_games ALTER COLUMN host_device_id DROP NOT NULL;
    ALTER TABLE pickleball_games DROP CONSTRAINT IF EXISTS pickleball_games_host_device_id_fkey;
    ALTER TABLE pickleball_games ADD CONSTRAINT pickleball_games_host_device_id_fkey
      FOREIGN KEY (host_device_id) REFERENCES devices(id) ON DELETE SET NULL;
  END IF;
END $$;
