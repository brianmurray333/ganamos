-- Pet coins come from work (job rewards) and family transfers, not deposits:
-- a parent topping up their wallet no longer buys their own pet coins.
-- Same as before otherwise (lib/pet-economy.ts has the coin economy).
CREATE OR REPLACE FUNCTION public.credit_deposit(p_transaction_id uuid, p_user_id uuid, p_amount integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_balance INTEGER;
BEGIN
  IF p_amount IS NULL OR p_amount < 0 THEN
    RAISE EXCEPTION 'invalid_amount' USING ERRCODE = 'P0001';
  END IF;

  UPDATE transactions
  SET status = 'completed', amount = p_amount, updated_at = NOW()
  WHERE id = p_transaction_id
    AND user_id = p_user_id
    AND type = 'deposit'
    AND status = 'pending';

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  UPDATE profiles
  SET balance = COALESCE(balance, 0) + p_amount,
      updated_at = NOW()
  WHERE id = p_user_id
  RETURNING balance INTO v_balance;

  IF NOT FOUND THEN
    -- Roll back the status change so the deposit stays retryable.
    RAISE EXCEPTION 'profile_not_found' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_balance;
END;
$function$;
