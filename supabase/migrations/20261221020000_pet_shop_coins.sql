-- The pet shop sells hats and accessories for pet coins, like food: no
-- bitcoin moves and nothing is donated. (The donation tables stay, unused
-- and empty, so the payout work can come back later.)
--
-- pet_shop_buy keeps its signature; p_memo is no longer used.

CREATE OR REPLACE FUNCTION public.pet_shop_buy(
  p_user_id UUID,
  p_device_id UUID,
  p_item_id TEXT,
  p_price INTEGER,
  p_memo TEXT,
  p_client_purchase_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_coins INTEGER;
  v_status TEXT;
  v_after INTEGER;
  v_existing pet_shop_purchases%ROWTYPE;
  v_rows INTEGER;
BEGIN
  IF p_user_id IS NULL OR p_item_id IS NULL OR p_client_purchase_id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_request');
  END IF;
  IF p_price IS NULL OR p_price <= 0 THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'bad_price');
  END IF;

  -- Serializes this kid's purchases (and any other change to the row)
  SELECT pet_coins, status INTO v_coins, v_status FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'no_profile');
  END IF;
  IF COALESCE(v_status, 'active') <> 'active' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'inactive');
  END IF;

  SELECT * INTO v_existing FROM pet_shop_purchases
  WHERE user_id = p_user_id AND client_purchase_id = p_client_purchase_id;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', TRUE, 'repeat', TRUE, 'item_id', v_existing.item_id, 'coins', v_coins);
  END IF;

  IF EXISTS (SELECT 1 FROM pet_shop_purchases WHERE user_id = p_user_id AND item_id = p_item_id) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'owned', 'coins', v_coins);
  END IF;

  IF COALESCE(v_coins, 0) < p_price THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'insufficient', 'coins', COALESCE(v_coins, 0));
  END IF;

  UPDATE profiles SET pet_coins = pet_coins - p_price, updated_at = NOW()
  WHERE id = p_user_id AND pet_coins >= p_price;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RAISE EXCEPTION 'pet_shop_buy: coin update failed';
  END IF;
  -- The balance guard trigger silently keeps old values for callers it
  -- doesn't trust: make sure the coins really came off
  SELECT pet_coins INTO v_after FROM profiles WHERE id = p_user_id;
  IF v_after IS DISTINCT FROM v_coins - p_price THEN
    RAISE EXCEPTION 'pet_shop_buy: coins did not change';
  END IF;

  INSERT INTO pet_shop_purchases (user_id, device_id, client_purchase_id, item_id, price)
  VALUES (p_user_id, p_device_id, p_client_purchase_id, p_item_id, p_price);

  INSERT INTO pet_outfits (user_id, item_id, updated_at)
  VALUES (p_user_id, p_item_id, NOW())
  ON CONFLICT (user_id) DO UPDATE SET item_id = EXCLUDED.item_id, updated_at = NOW();

  RETURN jsonb_build_object('ok', TRUE, 'repeat', FALSE, 'item_id', p_item_id, 'coins', v_coins - p_price);
END;
$$;

REVOKE ALL ON FUNCTION public.pet_shop_buy(UUID, UUID, TEXT, INTEGER, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pet_shop_buy(UUID, UUID, TEXT, INTEGER, TEXT, UUID) TO service_role;
