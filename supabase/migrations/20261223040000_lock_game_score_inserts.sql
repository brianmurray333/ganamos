-- Game scores: only the server writes them, and a removed pet keeps one
-- identity on the leaderboard.
--
-- 1. Scores were insertable by anyone holding the public (anon) key: the
--    insert policy was WITH CHECK (true), so fake scores, and now fake pet
--    names on device-less rows, could be posted. Pets post scores through the
--    server (/api/device/game-score, service role), so clients get no writes.
-- 2. A score must name a real pet when it's written; device_id only becomes
--    NULL later, when the pet is removed (ON DELETE SET NULL).
-- 3. pet_ref keeps the pet's id after device_id goes NULL (no foreign key),
--    so the best-per-pet board still treats a removed pet's attempts as one pet.

DROP POLICY IF EXISTS flappy_bird_game_insert ON public.flappy_bird_game;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.flappy_bird_game FROM anon, authenticated;

ALTER TABLE public.flappy_bird_game ADD COLUMN IF NOT EXISTS pet_ref UUID;
UPDATE public.flappy_bird_game SET pet_ref = device_id WHERE pet_ref IS NULL AND device_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.flappy_bird_game_set_pet_name()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.device_id IS NULL THEN
    RAISE EXCEPTION 'a game score needs its pet (device_id)' USING ERRCODE = '23502';
  END IF;
  SELECT d.pet_name, d.pet_type INTO NEW.pet_name, NEW.pet_type
    FROM public.devices d WHERE d.id = NEW.device_id;
  NEW.pet_ref := NEW.device_id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.flappy_bird_game_set_pet_name() FROM PUBLIC, anon, authenticated;
