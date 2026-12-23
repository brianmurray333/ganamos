-- Scores for the two new pet games, Pong and Sat Fighter.
-- (Multiplayer rooms for them come later, with their own bet rules.)
ALTER TABLE public.flappy_bird_game DROP CONSTRAINT IF EXISTS flappy_bird_game_game_check;
ALTER TABLE public.flappy_bird_game
  ADD CONSTRAINT flappy_bird_game_game_check
  CHECK (game IN ('flappy', 'pickleball', 'satcatcher', 'pong', 'satfighter'));
