-- Deposits: one locked step that checks everything before crediting
-- (app/actions/lightning-actions.ts and app/api/cron/settle-deposits).
--
-- credit_deposit_checked(transaction, amount): with the owner's profile row
-- locked, re-reads the deposit and refuses unless it is still this owner's
-- pending deposit, the owner is a live account (not deleted or suspended, no
-- deleted_at), and the balance cap allows it; then credits through
-- credit_deposit (pending -> completed once, balance credited).
--
-- The owner comes from the deposit row, never from the caller. Two checks of
-- different invoices for the same account are serialised by the profile
-- lock, so they can't both pass the cap. Lock order: owner's profile, then
-- the deposit row (credit_deposit then touches the same two rows).
--
-- Server-only (service role). Apply BEFORE deploying the code that calls it:
-- until it exists deposits stay pending (nothing is credited or lost), and
-- the settlement cron credits them once it's in.

CREATE INDEX IF NOT EXISTS transactions_pending_deposits_idx
  ON public.transactions (created_at)
  WHERE type = 'deposit' AND status = 'pending';

CREATE OR REPLACE FUNCTION public.credit_deposit_checked(p_transaction_id uuid, p_amount integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO public, pg_temp
AS $function$
DECLARE
  v_owner uuid;
  v_owner_again uuid;
  v_tx_status text;
  v_tx_type text;
  v_balance integer;
  v_profile_status text;
  v_deleted_at timestamptz;
  v_cap record;
  v_new_balance integer;
BEGIN
  IF p_transaction_id IS NULL OR p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'invalid_amount' USING ERRCODE = 'P0001';
  END IF;

  SELECT user_id INTO v_owner FROM transactions WHERE id = p_transaction_id;
  IF v_owner IS NULL THEN
    RETURN jsonb_build_object('result', 'not_found');
  END IF;

  -- The owner's row first: serialises every credit and removal for them
  SELECT balance, status, deleted_at INTO v_balance, v_profile_status, v_deleted_at
  FROM profiles WHERE id = v_owner FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('result', 'not_found');
  END IF;

  SELECT user_id, status, type INTO v_owner_again, v_tx_status, v_tx_type
  FROM transactions WHERE id = p_transaction_id FOR UPDATE;
  IF v_owner_again IS DISTINCT FROM v_owner OR v_tx_type IS DISTINCT FROM 'deposit' THEN
    RETURN jsonb_build_object('result', 'not_found');
  END IF;
  IF v_tx_status = 'completed' THEN
    RETURN jsonb_build_object('result', 'already');
  END IF;
  IF v_tx_status IS DISTINCT FROM 'pending' THEN
    RETURN jsonb_build_object('result', 'not_found');
  END IF;

  -- A deleted or suspended account isn't credited: left pending for an admin
  IF NOT (v_profile_status IS NULL OR v_profile_status = 'active') OR v_deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('result', 'owner_inactive');
  END IF;

  v_new_balance := COALESCE(v_balance, 0) + p_amount;
  SELECT * INTO v_cap FROM check_balance_cap(v_owner, v_new_balance, FALSE) LIMIT 1;
  IF v_cap IS NULL OR v_cap.allowed IS NOT TRUE THEN
    RETURN jsonb_build_object('result', 'capped', 'cap_level', COALESCE(v_cap.cap_level, 'unknown'));
  END IF;

  v_balance := credit_deposit(p_transaction_id, v_owner, p_amount);
  IF v_balance IS NULL THEN
    RETURN jsonb_build_object('result', 'already');
  END IF;

  RETURN jsonb_build_object('result', 'credited', 'balance', v_balance, 'user_id', v_owner);
END;
$function$;

REVOKE ALL ON FUNCTION public.credit_deposit_checked(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_deposit_checked(uuid, integer) TO service_role;
