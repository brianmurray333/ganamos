-- "Bolt beat your score! You're #4": when another pet's new best pushes a
-- pet down a game's leaderboard, the pet is told at its next check-in
-- (GET /api/device/config, `rankDrop`; lib/rank-drops.ts has the contract).
--
-- game_rank_drops holds one row per pet and game: the latest drop, unseen
-- until the pet acks it (X-RankDrop-Seen). Drops in a row merge into the
-- unseen one (the latest rival, passed_count + 1). At most one new notice per
-- pet and game a day: a drop within 24 hours of the pet having seen one for
-- that game is dropped.
--
-- Rows are written in the same transaction as the scorer's best, by the
-- insert trigger on flappy_bird_game, from the board as it was before the
-- new best. Only pets that are on the device list (devices) are told.
--
-- Server-only: RLS on, no policies, no grants to anon/authenticated. Written
-- by the trigger (SECURITY DEFINER) and read/acked by the config route
-- (service_role).

CREATE TABLE IF NOT EXISTS public.game_rank_drops (
  pet_key UUID NOT NULL,             -- the pet pushed down (its device id)
  game TEXT NOT NULL,
  rival_name TEXT NOT NULL,          -- the latest rival's name, as the public board shows it
  rival_score INTEGER NOT NULL,      -- that rival's new best
  new_rank INTEGER NOT NULL,         -- this pet's rank after that drop (1 + pets with a higher best)
  passed_count INTEGER NOT NULL DEFAULT 1, -- how many times this pet was passed since the notice began
  first_at TIMESTAMPTZ NOT NULL,     -- the first drop of this notice
  updated_at TIMESTAMPTZ NOT NULL,   -- the latest drop (ms precision: the pet echoes it to ack)
  seen_at TIMESTAMPTZ,               -- when the pet acked it (NULL: unseen)
  PRIMARY KEY (pet_key, game)
);

ALTER TABLE public.game_rank_drops ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.game_rank_drops FROM PUBLIC, anon, authenticated;

-- _game_rank_drops_record: the pets the scorer just passed on p_game's board,
-- going from its old best (p_old, reached at p_old_at; NULL: no best yet) to
-- p_new. Called by the insert trigger below, under the scorer's best lock and
-- before its best is written, so the board read here is the one before the
-- new best.
--
-- Passed: pets with p_old <= best < p_new, other than the scorer, with a best
-- above 0, ranked 10 or better before the new best. At p_old the board's tie
-- rule decides (score DESC, achieved_at ASC, pet_key): a pet tied with the
-- scorer's old best was ahead of it only if it got there first. A pet tied
-- with the new best keeps its rank (rank counts only higher bests), so it
-- isn't told. Each passed pet's rank goes up by exactly one (the scorer is now
-- above it and wasn't before), so new_rank = its rank before + 1.
--
-- Locking: this writes only other pets' game_rank_drops rows (no advisory
-- locks, no game_pet_bests writes), in one statement, in pet_key order. Two
-- scorers passing overlapping pets lock those rows in the same order and so
-- can't deadlock; config acks lock only their own pet's rows, and a trigger
-- locks at most one row per pet, so no cycle with them either. Bests read
-- here may be changing under other pets' locks; READ COMMITTED's statement
-- snapshot is good enough for a notice.
--
-- An unseen notice is merged into for 3 days (the config route sends it for
-- as long; lib/rank-drops.ts); after that, or once seen over 24 h ago, a new
-- drop starts a new notice.
CREATE OR REPLACE FUNCTION public._game_rank_drops_record(
  p_game TEXT,
  p_scorer UUID,
  p_old INTEGER,
  p_old_at TIMESTAMPTZ,
  p_new INTEGER,
  p_rival_name TEXT
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  ts TIMESTAMPTZ := date_trunc('milliseconds', now());
  cutoff INTEGER;
BEGIN
  IF p_new IS NULL OR p_new <= 0 OR (p_old IS NOT NULL AND p_new <= p_old) THEN
    RETURN;
  END IF;
  -- The 10th place best (board index): a pet ranks 10 or better iff its best
  -- is at least this (ties at 10th share rank 10). Fewer than 10: everyone.
  SELECT b.score INTO cutoff
    FROM game_pet_bests b
   WHERE b.game = p_game AND b.score > 0
   ORDER BY b.score DESC, b.achieved_at ASC
   OFFSET 9 LIMIT 1;

  INSERT INTO game_rank_drops AS r
         (pet_key, game, rival_name, rival_score, new_rank, passed_count, first_at, updated_at, seen_at)
  SELECT t.pet_key, p_game, p_rival_name, p_new, t.rk + 1, 1, ts, ts, NULL
    FROM (
      -- The top of the board (rank 10 or better), ranked like device_game_bests
      SELECT b.pet_key, b.score, b.achieved_at,
             rank() OVER (ORDER BY b.score DESC) AS rk
        FROM game_pet_bests b
       WHERE b.game = p_game AND b.score > 0 AND b.score >= COALESCE(cutoff, 1)
    ) t
    JOIN devices d ON d.id = t.pet_key
   WHERE t.pet_key <> p_scorer
     AND t.rk <= 10
     AND t.score < p_new
     AND (p_old IS NULL
          OR t.score > p_old
          OR (t.score = p_old AND (t.achieved_at, t.pet_key) < (p_old_at, p_scorer)))
   ORDER BY t.pet_key
  ON CONFLICT (pet_key, game) DO UPDATE
    SET rival_name = EXCLUDED.rival_name,
        rival_score = EXCLUDED.rival_score,
        new_rank = EXCLUDED.new_rank,
        -- Merged into a live unseen notice; a seen (over 24 h ago) or expired
        -- one starts over
        passed_count = CASE WHEN r.seen_at IS NULL AND r.updated_at >= ts - interval '3 days'
                            THEN r.passed_count + 1 ELSE 1 END,
        first_at = CASE WHEN r.seen_at IS NULL AND r.updated_at >= ts - interval '3 days'
                        THEN r.first_at ELSE EXCLUDED.first_at END,
        updated_at = EXCLUDED.updated_at,
        seen_at = NULL
    -- Rate limit: one new notice per pet and game a day
    WHERE r.seen_at IS NULL OR r.seen_at <= ts - interval '24 hours';
END;
$$;
REVOKE ALL ON FUNCTION public._game_rank_drops_record(TEXT, UUID, INTEGER, TIMESTAMPTZ, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;

-- The insert path now also records rank drops (DELETE/UPDATE unchanged from
-- 20261226010000_game_pet_bests: admin cleanup never notifies).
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
  prev_score INTEGER;
  prev_at TIMESTAMPTZ;
  rival TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- The normal path (/api/device/game-score): a new score only ever raises
    -- the pet's best. A tie keeps the earlier one, like the leaderboard.
    new_pet := COALESCE(NEW.pet_ref, NEW.id);
    PERFORM _game_pet_best_lock(NEW.game, new_pet);

    -- A new best (strictly higher) tells the pets it passed, from the board
    -- before it's written
    SELECT b.score, b.achieved_at INTO prev_score, prev_at
      FROM game_pet_bests b
     WHERE b.game = NEW.game AND b.pet_key = new_pet;
    IF NEW.score > 0 AND (prev_score IS NULL OR NEW.score > prev_score) THEN
      SELECT COALESCE(d.pet_name, NEW.pet_name, 'Anonymous Pet') INTO rival
        FROM (SELECT 1) one LEFT JOIN devices d ON d.id = new_pet;
      PERFORM _game_rank_drops_record(NEW.game, new_pet, prev_score, prev_at, NEW.score, rival);
    END IF;

    INSERT INTO game_pet_bests (game, pet_key, score, achieved_at, pet_name)
    VALUES (NEW.game, new_pet, NEW.score, NEW.created_at, NEW.pet_name)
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
