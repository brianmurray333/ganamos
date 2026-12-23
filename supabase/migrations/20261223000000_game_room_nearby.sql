-- =============================================================================
-- Game rooms: nearby play.
--
-- Pets right next to each other can join each other's rooms even when they're
-- in different families (no shared Ganamos group). Proof of being nearby:
--   * When a room is opened, the API makes a random 12-byte "nearby code" and
--     gives it to the host pet only (in the create response). Only its sha256
--     is stored here (game_rooms.nearby_code_hash); the code itself is never
--     stored or returned again.
--   * The host pet puts the code in its ESP-NOW invite ("I opened a room"),
--     which only pets within radio range hear.
--   * A pet that heard the invite presents the room id plus the code. If the
--     code matches and the room is still open, that pet may see and join that
--     one room, with the same bet rules, held bets and settlement as a family
--     room. Without the code (a remote attacker), nothing changes: rooms stay
--     visible to family and shared groups only.
--   * The code dies with the room: it only works while the room is open (not
--     playing, finished, void or expired). Wrong codes are counted per room;
--     after 20 the room no longer accepts any nearby code.
--
-- Backward compatible: the new parameters default to NULL, so calls without
-- them behave exactly as before. Apply this migration before deploying the
-- API code that passes them.
-- =============================================================================

ALTER TABLE game_rooms ADD COLUMN IF NOT EXISTS nearby_code_hash TEXT
  CHECK (nearby_code_hash IS NULL OR nearby_code_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE game_rooms ADD COLUMN IF NOT EXISTS nearby_misses INTEGER NOT NULL DEFAULT 0;
COMMENT ON COLUMN game_rooms.nearby_code_hash IS
  'sha256 hex of the room''s nearby code (given only to the host pet, broadcast over ESP-NOW). Lets a pet in radio range join across families while the room is open.';
COMMENT ON COLUMN game_rooms.nearby_misses IS
  'Wrong nearby codes presented for this room; at 20 the room stops accepting nearby codes.';

-- ---------------------------------------------------------------------------
-- Does this code prove the caller is near this open room? Counts a wrong code
-- against the room (so it must not be called inside a transaction that is
-- then rolled back, or the miss is lost: callers return instead of raising).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION _game_room_nearby_ok(p_room UUID, p_code TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r game_rooms%ROWTYPE;
BEGIN
  IF p_room IS NULL OR p_code IS NULL OR p_code !~ '^[0-9a-f]{24}$' THEN
    RETURN false;
  END IF;
  SELECT * INTO r FROM game_rooms WHERE id = p_room;
  IF NOT FOUND OR r.nearby_code_hash IS NULL OR r.status <> 'open' OR r.expires_at <= now()
     OR r.nearby_misses >= 20 THEN
    RETURN false;
  END IF;
  -- Compares sha256 digests: how long a comparison takes says nothing useful
  -- about the code itself.
  IF encode(sha256(convert_to(p_code, 'UTF8')), 'hex') = r.nearby_code_hash THEN
    RETURN true;
  END IF;
  UPDATE game_rooms SET nearby_misses = nearby_misses + 1 WHERE id = p_room;
  RETURN false;
END; $$;

-- ---------------------------------------------------------------------------
-- game_room_create: + p_nearby_hash (sha256 hex of the code the API made)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS game_room_create(uuid, text, integer, text);
CREATE OR REPLACE FUNCTION game_room_create(p_device UUID, p_game TEXT, p_bet INTEGER, p_mac TEXT,
                                            p_nearby_hash TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d devices%ROWTYPE;
  v_room UUID := gen_random_uuid();
  v_tx UUID;
  v_old RECORD;
BEGIN
  SELECT * INTO d FROM devices WHERE id = p_device;
  IF NOT FOUND THEN RAISE EXCEPTION 'device_not_found'; END IF;
  IF p_game NOT IN ('pickleball', 'flappy', 'satcatcher') THEN RAISE EXCEPTION 'invalid_game'; END IF;
  IF p_bet IS NULL OR p_bet NOT IN (0, 10, 50, 100, 500) THEN RAISE EXCEPTION 'invalid_bet'; END IF;
  IF p_game = 'pickleball' AND (p_mac IS NULL OR p_mac !~ '^([0-9A-F]{2}:){5}[0-9A-F]{2}$') THEN
    RAISE EXCEPTION 'invalid_request';
  END IF;
  IF p_nearby_hash IS NOT NULL AND p_nearby_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_request';
  END IF;

  -- A device that left a room behind (crash, power off) gets out of it first.
  FOR v_old IN SELECT room_id FROM game_room_players WHERE device_id = p_device AND active LOOP
    PERFORM _game_room_tick(v_old.room_id);
  END LOOP;
  IF EXISTS (SELECT 1 FROM game_room_players WHERE device_id = p_device AND active) THEN
    RAISE EXCEPTION 'already_in_room';
  END IF;

  INSERT INTO game_rooms (id, game_type, host_device_id, host_user_id, bet_sats, max_players, expires_at, nearby_code_hash)
  VALUES (v_room, p_game, p_device, d.user_id, p_bet,
          CASE WHEN p_game = 'pickleball' THEN 4 ELSE 6 END,
          now() + interval '5 minutes', p_nearby_hash);
  IF p_bet > 0 THEN
    v_tx := _game_room_debit(d.user_id, p_bet, 'Bet held: ' || _game_label(p_game));
  END IF;
  INSERT INTO game_room_players (room_id, device_id, user_id, pet_name, mac_address, seat, stake_sats, stake_tx_id)
  VALUES (v_room, p_device, d.user_id, d.pet_name, p_mac, 0, p_bet, v_tx);
  RETURN _game_room_view(v_room, p_device);
END; $$;

-- ---------------------------------------------------------------------------
-- game_room_list: + the one room a pet heard nearby (room id + code). That
-- room is listed too if the code proves it; 'nearby' marks a room listed only
-- because of the code.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS game_room_list(uuid, text);
CREATE OR REPLACE FUNCTION game_room_list(p_device UUID, p_game TEXT,
                                          p_nearby_room UUID DEFAULT NULL, p_nearby_code TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d devices%ROWTYPE;
  v_balance BIGINT;
  v_out JSONB;
  v_room RECORD;
  v_nearby UUID;
BEGIN
  SELECT * INTO d FROM devices WHERE id = p_device;
  IF NOT FOUND THEN RAISE EXCEPTION 'device_not_found'; END IF;
  -- Close out expired rooms first so they never show.
  FOR v_room IN SELECT id FROM game_rooms WHERE status = 'open' AND expires_at <= now() LIMIT 50 LOOP
    PERFORM _game_room_tick(v_room.id);
  END LOOP;
  IF p_nearby_room IS NOT NULL AND _game_room_nearby_ok(p_nearby_room, p_nearby_code) THEN
    v_nearby := p_nearby_room;
  END IF;
  SELECT p.balance - COALESCE((SELECT SUM(amount) FROM transactions t
           WHERE t.user_id = p.id AND t.type = 'withdrawal' AND t.status IN ('pending', 'pending_approval')), 0)
    INTO v_balance FROM profiles p WHERE p.id = d.user_id;
  SELECT COALESCE(jsonb_agg(x ORDER BY (x->>'createdAt') DESC), '[]'::jsonb) INTO v_out FROM (
    SELECT jsonb_build_object(
             'roomId', r.id,
             'game', r.game_type,
             'bet', r.bet_sats,
             'hostPetName', (SELECT pet_name FROM game_room_players WHERE room_id = r.id AND seat = 0),
             'players', (SELECT COUNT(*) FROM game_room_players WHERE room_id = r.id AND status = 'joined'),
             'maxPlayers', r.max_players,
             'canAfford', r.bet_sats <= COALESCE(v_balance, 0),
             'secondsLeft', GREATEST(0, EXTRACT(EPOCH FROM (r.expires_at - now()))::INTEGER),
             'nearby', NOT game_room_can_see(d.user_id, r.host_user_id),
             'createdAt', r.created_at
           ) AS x
      FROM game_rooms r
     WHERE r.status = 'open'
       AND r.expires_at > now()
       AND (p_game IS NULL OR r.game_type = p_game)
       AND r.host_device_id <> p_device
       AND (SELECT COUNT(*) FROM game_room_players WHERE room_id = r.id AND status = 'joined') < r.max_players
       AND (game_room_can_see(d.user_id, r.host_user_id) OR r.id = v_nearby)
     -- The room proven nearby always gets a slot, ahead of newer family rooms
     ORDER BY (r.id = v_nearby) DESC NULLS LAST, r.created_at DESC
     LIMIT 10
  ) s;
  RETURN jsonb_build_object('rooms', v_out, 'balance', COALESCE(v_balance, 0));
END; $$;

-- ---------------------------------------------------------------------------
-- game_room_join: + p_nearby_code. A pet that can't see the room (not family,
-- no shared group) may join only with the room's nearby code. A wrong code
-- returns {error: 'room_not_found'} rather than raising, so the miss counted
-- against the room is kept.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS game_room_join(uuid, uuid, text);
CREATE OR REPLACE FUNCTION game_room_join(p_room UUID, p_device UUID, p_mac TEXT, p_nearby_code TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d devices%ROWTYPE;
  r game_rooms%ROWTYPE;
  v_count INTEGER;
  v_seat INTEGER;
  v_tx UUID;
  v_old RECORD;
BEGIN
  SELECT * INTO d FROM devices WHERE id = p_device;
  IF NOT FOUND THEN RAISE EXCEPTION 'device_not_found'; END IF;
  PERFORM _game_room_tick(p_room);
  SELECT * INTO r FROM game_rooms WHERE id = p_room FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'room_not_found'; END IF;
  IF EXISTS (SELECT 1 FROM game_room_players WHERE room_id = p_room AND device_id = p_device AND status = 'joined') THEN
    RETURN _game_room_view(p_room, p_device);  -- already in (retry)
  END IF;
  IF r.status <> 'open' OR r.expires_at <= now() THEN RAISE EXCEPTION 'room_closed'; END IF;
  IF NOT game_room_can_see(d.user_id, r.host_user_id) THEN
    IF p_nearby_code IS NULL THEN RAISE EXCEPTION 'room_not_found'; END IF;
    IF NOT _game_room_nearby_ok(p_room, p_nearby_code) THEN
      RETURN jsonb_build_object('error', 'room_not_found');
    END IF;
  END IF;
  -- Pickleball needs every pet's radio address; refuse before holding a bet
  IF r.game_type = 'pickleball' AND (p_mac IS NULL OR p_mac !~ '^([0-9A-F]{2}:){5}[0-9A-F]{2}$') THEN
    RAISE EXCEPTION 'invalid_request';
  END IF;

  FOR v_old IN SELECT room_id FROM game_room_players WHERE device_id = p_device AND active LOOP
    PERFORM _game_room_tick(v_old.room_id);
  END LOOP;
  IF EXISTS (SELECT 1 FROM game_room_players WHERE device_id = p_device AND active) THEN
    RAISE EXCEPTION 'already_in_room';
  END IF;

  SELECT COUNT(*) INTO v_count FROM game_room_players WHERE room_id = p_room;
  IF v_count >= r.max_players THEN
    RAISE EXCEPTION 'room_full';
  END IF;
  -- Lowest free seat (a player who leaves frees theirs). Pickleball sides follow seats.
  SELECT MIN(s) INTO v_seat FROM generate_series(0, r.max_players - 1) s
   WHERE NOT EXISTS (SELECT 1 FROM game_room_players WHERE room_id = p_room AND seat = s);
  IF r.bet_sats > 0 THEN
    v_tx := _game_room_debit(d.user_id, r.bet_sats, 'Bet held: ' || _game_label(r.game_type));
  END IF;
  INSERT INTO game_room_players (room_id, device_id, user_id, pet_name, mac_address, seat, stake_sats, stake_tx_id)
  VALUES (p_room, p_device, d.user_id, d.pet_name, p_mac, v_seat, r.bet_sats, v_tx);
  UPDATE game_rooms SET updated_at = now() WHERE id = p_room;
  RETURN _game_room_view(p_room, p_device);
END; $$;

-- ---------------------------------------------------------------------------
-- Permissions: service_role only
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    '_game_room_nearby_ok(uuid, text)',
    'game_room_create(uuid, text, integer, text, text)',
    'game_room_list(uuid, text, uuid, text)',
    'game_room_join(uuid, uuid, text, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;
