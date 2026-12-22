-- Reviving a fainted Satoshi Pet costs 100 pet coins (fake coins, never sats).
--
-- The pet faints on the device (food and happiness both at zero); only a paid
-- revive brings it back. The coins are taken here, by the server, so a pet
-- can't revive for free. A retry of the same client revive id returns the
-- first result without charging again.
--
-- Server-only: written by the device API (service role) through pet_revive.
-- A kid and their linked parents can read the kid's revives.

CREATE TABLE IF NOT EXISTS public.pet_revives (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  device_id UUID REFERENCES devices(id) ON DELETE SET NULL,
  -- The pet's own id for this revive: a retried request returns the first result
  client_revive_id UUID NOT NULL,
  cost INTEGER NOT NULL CHECK (cost > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, client_revive_id)
);
CREATE INDEX IF NOT EXISTS pet_revives_user_idx ON public.pet_revives (user_id, created_at DESC);

ALTER TABLE public.pet_revives ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pet_revives FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.pet_revives TO service_role;

GRANT SELECT ON public.pet_revives TO authenticated;
DROP POLICY IF EXISTS pet_revives_select_own_or_child ON public.pet_revives;
CREATE POLICY pet_revives_select_own_or_child ON public.pet_revives
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM connected_accounts ca
      WHERE ca.primary_user_id = auth.uid() AND ca.connected_user_id = pet_revives.user_id
    )
  );

-- Revives a kid's pet: locks the kid's profile, refuses an inactive account,
-- returns the first result for a repeated client revive id, checks the coins
-- are there, takes exactly 100, makes sure they really came off, and records
-- the revive. Coins never go below zero.
CREATE OR REPLACE FUNCTION public.pet_revive(
  p_user_id UUID,
  p_device_id UUID,
  p_client_revive_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  c_cost CONSTANT INTEGER := 100;
  v_coins INTEGER;
  v_status TEXT;
  v_after INTEGER;
  v_rows INTEGER;
BEGIN
  IF p_user_id IS NULL OR p_client_revive_id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_request');
  END IF;

  -- Serializes this kid's coin changes
  SELECT pet_coins, status INTO v_coins, v_status FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'no_profile');
  END IF;
  IF COALESCE(v_status, 'active') <> 'active' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'inactive');
  END IF;

  IF EXISTS (SELECT 1 FROM pet_revives WHERE user_id = p_user_id AND client_revive_id = p_client_revive_id) THEN
    RETURN jsonb_build_object('ok', TRUE, 'repeat', TRUE, 'coins', COALESCE(v_coins, 0), 'cost', c_cost);
  END IF;

  IF COALESCE(v_coins, 0) < c_cost THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'insufficient', 'coins', COALESCE(v_coins, 0), 'cost', c_cost);
  END IF;

  UPDATE profiles SET pet_coins = pet_coins - c_cost, updated_at = NOW()
  WHERE id = p_user_id AND pet_coins >= c_cost;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RAISE EXCEPTION 'pet_revive: coin update failed';
  END IF;
  -- The balance guard trigger silently keeps old values for callers it
  -- doesn't trust: make sure the coins really came off
  SELECT pet_coins INTO v_after FROM profiles WHERE id = p_user_id;
  IF v_after IS DISTINCT FROM v_coins - c_cost THEN
    RAISE EXCEPTION 'pet_revive: coins did not change';
  END IF;

  INSERT INTO pet_revives (user_id, device_id, client_revive_id, cost)
  VALUES (p_user_id, p_device_id, p_client_revive_id, c_cost);

  RETURN jsonb_build_object('ok', TRUE, 'repeat', FALSE, 'coins', v_coins - c_cost, 'cost', c_cost);
END;
$$;

REVOKE ALL ON FUNCTION public.pet_revive(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pet_revive(UUID, UUID, UUID) TO service_role;
