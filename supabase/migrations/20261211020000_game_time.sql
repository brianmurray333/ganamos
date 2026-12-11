-- Game time: a family-wide daily limit on the kids' pet games.
--
-- groups.game_minutes_per_day: the family's limit (NULL = no limit, the
-- default). Set by a parent through /api/family/game-time.
--
-- game_time_daily: one row per kid per local day, as the pet counts it.
-- seconds is the pet's running total for that day; the server keeps the
-- highest total it has seen, so a reset pet comes back with the right count.
-- bonus_minutes is a parent's "+15 min today".
--
-- Only the server reads and writes game_time_daily (RLS on, no policies).

ALTER TABLE groups
  ADD COLUMN IF NOT EXISTS game_minutes_per_day INTEGER
  CHECK (game_minutes_per_day IS NULL OR game_minutes_per_day BETWEEN 1 AND 600);

CREATE TABLE IF NOT EXISTS game_time_daily (
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  seconds INTEGER NOT NULL DEFAULT 0 CHECK (seconds BETWEEN 0 AND 86400),
  bonus_minutes INTEGER NOT NULL DEFAULT 0 CHECK (bonus_minutes BETWEEN 0 AND 600),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, day)
);

ALTER TABLE game_time_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON game_time_daily FROM PUBLIC, anon, authenticated;

-- Record a pet's total for a day, keeping the highest seen (a retry or a
-- reset pet never lowers it). Called by the server for the device's owner.
CREATE OR REPLACE FUNCTION public.ganamos_record_game_seconds(p_user_id UUID, p_day DATE, p_seconds INTEGER)
RETURNS INTEGER
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO game_time_daily (user_id, day, seconds, updated_at)
  VALUES (p_user_id, p_day, LEAST(GREATEST(p_seconds, 0), 86400), NOW())
  ON CONFLICT (user_id, day) DO UPDATE
    SET seconds = GREATEST(game_time_daily.seconds, EXCLUDED.seconds),
        updated_at = NOW()
  RETURNING seconds;
$$;

-- A parent's extension for one kid's day
CREATE OR REPLACE FUNCTION public.ganamos_add_game_bonus(p_user_id UUID, p_day DATE, p_minutes INTEGER)
RETURNS INTEGER
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO game_time_daily (user_id, day, bonus_minutes, updated_at)
  VALUES (p_user_id, p_day, LEAST(GREATEST(p_minutes, 0), 600), NOW())
  ON CONFLICT (user_id, day) DO UPDATE
    SET bonus_minutes = LEAST(game_time_daily.bonus_minutes + GREATEST(p_minutes, 0), 600),
        updated_at = NOW()
  RETURNING bonus_minutes;
$$;

-- Server only: the routes check who may call them
REVOKE ALL ON FUNCTION public.ganamos_record_game_seconds(UUID, DATE, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ganamos_add_game_bonus(UUID, DATE, INTEGER) FROM PUBLIC, anon, authenticated;
