-- Each pet's best score per game, kept up to date by triggers, so a pet's
-- check-in can tell it how close it is to its best and to the next pets above
-- it on the leaderboard (device_game_bests) in one small query, without
-- scanning every score ever played.
--
-- game_pet_bests holds one row per game and pet: the same entries as the
-- website's best-per-pet leaderboard (/api/leaderboard?best=1). A pet is its
-- pet_ref (its device id, kept after the pet is removed); a score from before
-- pet_ref existed whose pet is gone counts as its own pet (its score id), as
-- on the website.
--
-- Server-only: RLS on, no policies, no grants to anon/authenticated. Written
-- only by the triggers below (SECURITY DEFINER) and read only through
-- device_game_bests (service_role).

CREATE TABLE IF NOT EXISTS public.game_pet_bests (
  game TEXT NOT NULL,
  pet_key UUID NOT NULL,             -- flappy_bird_game.pet_ref, else the score's id
  score INTEGER NOT NULL,
  achieved_at TIMESTAMPTZ NOT NULL,  -- when the best was first reached (earliest wins a tie)
  pet_name TEXT,                     -- the name saved with that score (shown once the pet is removed)
  PRIMARY KEY (game, pet_key)
);

CREATE INDEX IF NOT EXISTS game_pet_bests_board_idx
  ON public.game_pet_bests (game, score DESC, achieved_at ASC);
CREATE INDEX IF NOT EXISTS game_pet_bests_pet_idx
  ON public.game_pet_bests (pet_key);

ALTER TABLE public.game_pet_bests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.game_pet_bests FROM PUBLIC, anon, authenticated;

-- Finding a pet's scores again when its best may have gone (delete/update)
CREATE INDEX IF NOT EXISTS idx_flappy_bird_game_game_pet_ref
  ON public.flappy_bird_game (game, pet_ref, score DESC, created_at ASC);

-- Score writes for one game and pet take turns: every trigger path takes this
-- lock (held to the end of its transaction) before it reads or writes that
-- pet's best. Without it, a refresh after a delete could read the old
-- remaining best while another transaction records a new best, then write
-- the old one over it.
CREATE OR REPLACE FUNCTION public._game_pet_best_lock(p_game TEXT, p_pet UUID)
RETURNS void
LANGUAGE sql
SET search_path = public, pg_temp
AS $$
  SELECT pg_advisory_xact_lock(hashtext('game_pet_bests'), hashtext(p_game || ':' || p_pet::text))
$$;
REVOKE ALL ON FUNCTION public._game_pet_best_lock(TEXT, UUID) FROM PUBLIC, anon, authenticated;

-- Recompute one pet's best for one game from its scores (or drop it if none
-- are left). Used when a score is deleted or changed, which normal play never
-- does (scores are only inserted) but admin cleanup, a removed owner's
-- account (ON DELETE CASCADE on user_id) or tests can.
CREATE OR REPLACE FUNCTION public._game_pet_best_refresh(p_game TEXT, p_pet UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  b RECORD;
BEGIN
  IF p_game IS NULL OR p_pet IS NULL THEN
    RETURN;
  END IF;
  SELECT s.score, s.created_at, s.pet_name INTO b
    FROM flappy_bird_game s
   WHERE s.game = p_game
     AND (s.pet_ref = p_pet OR (s.pet_ref IS NULL AND s.id = p_pet))
   ORDER BY s.score DESC, s.created_at ASC
   LIMIT 1;
  IF NOT FOUND THEN
    DELETE FROM game_pet_bests WHERE game = p_game AND pet_key = p_pet;
  ELSE
    INSERT INTO game_pet_bests (game, pet_key, score, achieved_at, pet_name)
    VALUES (p_game, p_pet, b.score, b.created_at, b.pet_name)
    ON CONFLICT (game, pet_key) DO UPDATE
      SET score = EXCLUDED.score, achieved_at = EXCLUDED.achieved_at, pet_name = EXCLUDED.pet_name;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public._game_pet_best_refresh(TEXT, UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.flappy_bird_game_track_best()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  old_pet UUID;
  new_pet UUID;
  moved BOOLEAN;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- The normal path (/api/device/game-score): a new score only ever raises
    -- the pet's best. A tie keeps the earlier one, like the leaderboard.
    PERFORM _game_pet_best_lock(NEW.game, COALESCE(NEW.pet_ref, NEW.id));
    INSERT INTO game_pet_bests (game, pet_key, score, achieved_at, pet_name)
    VALUES (NEW.game, COALESCE(NEW.pet_ref, NEW.id), NEW.score, NEW.created_at, NEW.pet_name)
    ON CONFLICT (game, pet_key) DO UPDATE
      SET score = EXCLUDED.score, achieved_at = EXCLUDED.achieved_at, pet_name = EXCLUDED.pet_name
      WHERE EXCLUDED.score > game_pet_bests.score
         OR (EXCLUDED.score = game_pet_bests.score AND EXCLUDED.achieved_at < game_pet_bests.achieved_at);
    RETURN NULL;
  END IF;

  old_pet := COALESCE(OLD.pet_ref, OLD.id);

  IF TG_OP = 'DELETE' THEN
    -- Locked before the refresh reads the scores, so it sees every score
    -- committed by a transaction that held the lock before it
    PERFORM _game_pet_best_lock(OLD.game, old_pet);
    PERFORM _game_pet_best_refresh(OLD.game, old_pet);
    RETURN NULL;
  END IF;

  -- UPDATE of score, game, pet_ref or created_at (a removed pet's device_id
  -- becoming NULL changes none of these, so it isn't handled here). A score
  -- moved to another game or pet locks both, always in the same order, so
  -- two such moves can't deadlock.
  new_pet := COALESCE(NEW.pet_ref, NEW.id);
  moved := NEW.game IS DISTINCT FROM OLD.game OR new_pet IS DISTINCT FROM old_pet;
  IF moved AND (NEW.game || ':' || new_pet::text) < (OLD.game || ':' || old_pet::text) THEN
    PERFORM _game_pet_best_lock(NEW.game, new_pet);
    PERFORM _game_pet_best_lock(OLD.game, old_pet);
  ELSE
    PERFORM _game_pet_best_lock(OLD.game, old_pet);
    IF moved THEN
      PERFORM _game_pet_best_lock(NEW.game, new_pet);
    END IF;
  END IF;
  PERFORM _game_pet_best_refresh(OLD.game, old_pet);
  IF moved THEN
    PERFORM _game_pet_best_refresh(NEW.game, new_pet);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.flappy_bird_game_track_best() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS flappy_bird_game_track_best_ins ON public.flappy_bird_game;
CREATE TRIGGER flappy_bird_game_track_best_ins
  AFTER INSERT ON public.flappy_bird_game
  FOR EACH ROW EXECUTE FUNCTION public.flappy_bird_game_track_best();

DROP TRIGGER IF EXISTS flappy_bird_game_track_best_del ON public.flappy_bird_game;
CREATE TRIGGER flappy_bird_game_track_best_del
  AFTER DELETE ON public.flappy_bird_game
  FOR EACH ROW EXECUTE FUNCTION public.flappy_bird_game_track_best();

DROP TRIGGER IF EXISTS flappy_bird_game_track_best_upd ON public.flappy_bird_game;
CREATE TRIGGER flappy_bird_game_track_best_upd
  AFTER UPDATE OF score, game, pet_ref, created_at ON public.flappy_bird_game
  FOR EACH ROW EXECUTE FUNCTION public.flappy_bird_game_track_best();

-- Backfill (idempotent: rebuilt from the scores; running it again gives the
-- same rows). Locks out score inserts while it runs so none is missed.
DO $$
BEGIN
  LOCK TABLE public.flappy_bird_game IN SHARE ROW EXCLUSIVE MODE;
  INSERT INTO public.game_pet_bests (game, pet_key, score, achieved_at, pet_name)
  SELECT DISTINCT ON (s.game, COALESCE(s.pet_ref, s.id))
         s.game, COALESCE(s.pet_ref, s.id), s.score, s.created_at, s.pet_name
    FROM public.flappy_bird_game s
   ORDER BY s.game, COALESCE(s.pet_ref, s.id), s.score DESC, s.created_at ASC
  ON CONFLICT (game, pet_key) DO UPDATE
    SET score = EXCLUDED.score, achieved_at = EXCLUDED.achieved_at, pet_name = EXCLUDED.pet_name;
  DELETE FROM public.game_pet_bests b
   WHERE NOT EXISTS (
     SELECT 1 FROM public.flappy_bird_game s
      WHERE s.game = b.game AND COALESCE(s.pet_ref, s.id) = b.pet_key
   );
END;
$$;

-- device_game_bests(p_device, p_game): for a pet's check-in (all games) or
-- after a game (p_game), how it stands on each game's leaderboard:
--
--   { "<game>": { "pb": 12 | null,        this pet's best (null: no score above 0 yet)
--                 "rank": 4 | null,       its place among pets (1 + pets with a higher best)
--                 "ladder": [ { "score": 18, "name": "Charlie" }, ... ] } }
--
-- Counted one entry per pet (its best score), like the website's leaderboard,
-- so rank can differ from the legacy per-score yourRank / top 5 in the
-- game-score response. ladder: the next pets above this pet's best, closest
-- first, one per distinct score (beating a tied score passes them all; the
-- name is the one the leaderboard lists first), at most 3, then the 5th place
-- score (the top-5 cutoff) if the pet is below it and it isn't listed yet.
-- With no best yet, ladder is the lowest (up to 3) of the top 5. Only pet
-- names and scores of other pets, as the public leaderboard shows them.
-- Scores of 0 are never a best and never on a ladder.
--
-- Games listed: p_game alone, or every game with a score on the board.
CREATE OR REPLACE FUNCTION public.device_game_bests(p_device UUID, p_game TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH games AS (
    SELECT p_game AS game WHERE p_game IS NOT NULL
    UNION
    SELECT DISTINCT b.game FROM game_pet_bests b WHERE p_game IS NULL
  ),
  board AS (
    SELECT b.game, b.pet_key, b.score,
           COALESCE(d.pet_name, b.pet_name, 'Anonymous Pet') AS name,
           row_number() OVER (PARTITION BY b.game ORDER BY b.score DESC, b.achieved_at ASC, b.pet_key) AS rn
      FROM game_pet_bests b
      JOIN games g ON g.game = b.game
      LEFT JOIN devices d ON d.id = b.pet_key
     WHERE b.score > 0
  ),
  mine AS (
    SELECT g.game, (SELECT b.score FROM game_pet_bests b
                     WHERE b.game = g.game AND b.pet_key = p_device AND b.score > 0) AS pb
      FROM games g
  ),
  cutoff AS (
    SELECT game, score FROM board WHERE rn = 5
  ),
  -- Candidates above the pet's best (or, with none, the top 5), one per score
  steps AS (
    SELECT DISTINCT ON (bo.game, bo.score) bo.game, bo.score, bo.name
      FROM board bo
      JOIN mine m ON m.game = bo.game
     WHERE bo.pet_key <> p_device
       AND bo.score > COALESCE(m.pb, 0)
       AND (m.pb IS NOT NULL OR bo.rn <= 5)
     ORDER BY bo.game, bo.score, bo.rn
  ),
  ladder AS (
    SELECT s.game, s.score, s.name,
           row_number() OVER (PARTITION BY s.game ORDER BY s.score ASC) AS k
      FROM steps s
  ),
  picked AS (
    SELECT l.game, l.score, l.name FROM ladder l WHERE l.k <= 3
    UNION
    SELECT l.game, l.score, l.name
      FROM ladder l JOIN cutoff c ON c.game = l.game AND c.score = l.score
  )
  SELECT COALESCE(jsonb_object_agg(m.game, jsonb_build_object(
           'pb', m.pb,
           'rank', CASE WHEN m.pb IS NULL THEN NULL ELSE 1 + (
             SELECT count(*) FROM board bo
              WHERE bo.game = m.game AND bo.score > m.pb AND bo.pet_key <> p_device) END,
           'ladder', COALESCE((
             SELECT jsonb_agg(jsonb_build_object('score', p.score, 'name', p.name) ORDER BY p.score)
               FROM picked p WHERE p.game = m.game), '[]'::jsonb)
         )), '{}'::jsonb)
    FROM mine m
$$;
REVOKE ALL ON FUNCTION public.device_game_bests(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.device_game_bests(UUID, TEXT) TO service_role;
