-- Games per day: the kids' pet games are limited by how many games they
-- start each day, not by minutes. Replaces game_minutes_per_day (see
-- 20261211020000_game_time.sql), which the app no longer reads; the column,
-- the seconds and the old functions stay for now, unused, and can be dropped
-- later.
--
-- groups.games_per_day: the family's limit (NULL = no limit, the default).
-- Set by a parent through /api/family/game-time (action "limit").
--
-- game_time_daily gets two counters rather than a new table: the same key
-- (kid, local day), the same lifecycle and the same lock-down (RLS on, no
-- policies, no grants), so nothing new to secure.
-- - games_played: the pet's running count of games started that local day;
--   the server keeps the highest count it has seen (a retry or a reset pet
--   never lowers it).
-- - bonus_games: a parent's "+3 today".

ALTER TABLE groups
  ADD COLUMN IF NOT EXISTS games_per_day INTEGER
  CHECK (games_per_day IS NULL OR games_per_day IN (3, 5, 10, 20));

ALTER TABLE game_time_daily
  ADD COLUMN IF NOT EXISTS games_played INTEGER NOT NULL DEFAULT 0 CHECK (games_played BETWEEN 0 AND 200),
  ADD COLUMN IF NOT EXISTS bonus_games INTEGER NOT NULL DEFAULT 0 CHECK (bonus_games BETWEEN 0 AND 60);

-- Record a pet's count of games started for a day (YYYY-MM-DD, the pet's
-- local day), keeping the highest seen. Called by the server for the
-- device's paired owner only.
CREATE OR REPLACE FUNCTION public.ganamos_record_game_started(p_user_id UUID, p_day TEXT, p_count INTEGER)
RETURNS INTEGER
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO game_time_daily (user_id, day, games_played, updated_at)
  VALUES (p_user_id, p_day::date, LEAST(GREATEST(COALESCE(p_count, 0), 0), 200), NOW())
  ON CONFLICT (user_id, day) DO UPDATE
    SET games_played = GREATEST(game_time_daily.games_played, EXCLUDED.games_played),
        updated_at = NOW()
  RETURNING games_played;
$$;

-- A parent's "+3 today" for one kid's day
CREATE OR REPLACE FUNCTION public.ganamos_add_bonus_games(p_user_id UUID, p_day TEXT, p_games INTEGER)
RETURNS INTEGER
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO game_time_daily (user_id, day, bonus_games, updated_at)
  VALUES (p_user_id, p_day::date, LEAST(GREATEST(COALESCE(p_games, 0), 0), 60), NOW())
  ON CONFLICT (user_id, day) DO UPDATE
    SET bonus_games = LEAST(game_time_daily.bonus_games + GREATEST(COALESCE(p_games, 0), 0), 60),
        updated_at = NOW()
  RETURNING bonus_games;
$$;

-- Server only: the routes check who may call them
REVOKE ALL ON FUNCTION public.ganamos_record_game_started(UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ganamos_add_bonus_games(UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
