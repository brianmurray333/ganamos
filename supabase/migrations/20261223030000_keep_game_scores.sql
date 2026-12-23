-- Keep a pet's game scores when the pet is removed (unpaired, replaced or set
-- up again). Scores used to cascade-delete with the devices row, which wiped
-- whole leaderboards (all Sat Catcher scores went this way).
--
-- Each score now also keeps the pet's name and kind (cat, owl...) at the time,
-- so the leaderboard can still name and draw it once the pet is gone. While
-- the pet exists, its current name and kind are shown.

ALTER TABLE public.flappy_bird_game ADD COLUMN IF NOT EXISTS pet_name TEXT;
ALTER TABLE public.flappy_bird_game ADD COLUMN IF NOT EXISTS pet_type TEXT;

UPDATE public.flappy_bird_game s
   SET pet_name = d.pet_name, pet_type = d.pet_type
  FROM public.devices d
 WHERE d.id = s.device_id AND s.pet_name IS NULL AND s.pet_type IS NULL;

-- New scores take the pet's name and kind from its device (never from the caller)
CREATE OR REPLACE FUNCTION public.flappy_bird_game_set_pet_name()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.device_id IS NOT NULL THEN
    SELECT d.pet_name, d.pet_type INTO NEW.pet_name, NEW.pet_type
      FROM public.devices d WHERE d.id = NEW.device_id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.flappy_bird_game_set_pet_name() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS flappy_bird_game_set_pet_name ON public.flappy_bird_game;
CREATE TRIGGER flappy_bird_game_set_pet_name
  BEFORE INSERT ON public.flappy_bird_game
  FOR EACH ROW EXECUTE FUNCTION public.flappy_bird_game_set_pet_name();

-- Removing a pet keeps its scores (device_id becomes NULL)
ALTER TABLE public.flappy_bird_game ALTER COLUMN device_id DROP NOT NULL;
ALTER TABLE public.flappy_bird_game DROP CONSTRAINT IF EXISTS flappy_bird_game_device_id_fkey;
ALTER TABLE public.flappy_bird_game
  ADD CONSTRAINT flappy_bird_game_device_id_fkey
  FOREIGN KEY (device_id) REFERENCES public.devices(id) ON DELETE SET NULL;
