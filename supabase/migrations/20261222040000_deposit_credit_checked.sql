-- Deposits: one locked step that checks everything before crediting, and a
-- few bookkeeping columns (app/actions/lightning-actions.ts,
-- lib/deposit-settlement.ts, app/api/cron/settle-deposits).
--
-- transactions (deposits only; set by the server, never by clients: RLS on
-- transactions has no insert/update policy):
--   created_by           the signed-in account that made the invoice. Only
--                        the new code sets it, so it marks rows made under
--                        the new rules: a parent may check a kid's deposit,
--                        and the cron may settle it, only when it's set.
--                        Older rows keep the old rule (owner only, never
--                        settled automatically).
--   settle_next_check_at when the cron may look at the row again (so rows
--                        that are held don't sit at the front of its queue).
--   held_reason          'balance_cap' once a paid deposit was held back by
--                        the cap: the admin is told once, not on every retry.
--
-- credit_deposit_checked(transaction, amount), with the owner's profile row
-- locked:
--   - the deposit must still be this owner's pending deposit (the owner comes
--     from the row, never from the caller);
--   - the owner must be live (not deleted or suspended, no deleted_at). The
--     one exception is a kid removed by a parent (public.removed_kids, from
--     the remove-kid migration, if it exists): credit_deposit then credits
--     and hands the sats on to that parent, who must be live;
--   - the hard balance cap is checked on whoever ends up with the sats (the
--     owner, or for a removed kid the parent). Held back: nothing is credited,
--     the deposit stays pending, and one violation row is written the first
--     time only;
--   - then credit_deposit (pending -> completed once, balance credited).
-- Two checks for the same account are serialised by the profile lock, so they
-- can't both pass the cap. Locks: owner, then (removed kid) the parent, then
-- the deposit row; the same order as credit_deposit and the hand-on.
--
-- Server-only (service role). Apply BEFORE deploying the code that uses it:
-- the new code writes created_by when it makes an invoice.

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS settle_next_check_at timestamptz,
  ADD COLUMN IF NOT EXISTS held_reason text;

COMMENT ON COLUMN public.transactions.created_by IS
  'Deposits: the signed-in account that made the invoice (server-set). NULL = made before the new deposit rules.';
COMMENT ON COLUMN public.transactions.settle_next_check_at IS
  'Deposits: when the settle-deposits cron may check this row again.';
COMMENT ON COLUMN public.transactions.held_reason IS
  'Deposits: why a paid deposit is held back (balance_cap). Set once.';

CREATE INDEX IF NOT EXISTS transactions_pending_deposits_idx
  ON public.transactions (created_at)
  WHERE type = 'deposit' AND status = 'pending' AND created_by IS NOT NULL;

CREATE OR REPLACE FUNCTION public.credit_deposit_checked(p_transaction_id uuid, p_amount integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO public, pg_temp
AS $function$
DECLARE
  v_owner uuid;
  v_owner_row record;
  v_tx record;
  v_receiver uuid;
  v_parent uuid;
  v_parent_row record;
  v_new_balance bigint;
  v_hard integer;
  v_first boolean;
  v_balance integer;
BEGIN
  IF p_transaction_id IS NULL OR p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'invalid_amount' USING ERRCODE = 'P0001';
  END IF;

  SELECT user_id INTO v_owner FROM transactions WHERE id = p_transaction_id AND type = 'deposit';
  IF v_owner IS NULL THEN
    RETURN jsonb_build_object('result', 'not_found');
  END IF;

  -- The owner's row first: serialises every credit and removal for them
  SELECT id, balance, status, deleted_at INTO v_owner_row FROM profiles WHERE id = v_owner FOR UPDATE;
  IF v_owner_row.id IS NULL THEN
    RETURN jsonb_build_object('result', 'not_found');
  END IF;

  v_receiver := v_owner;
  v_new_balance := COALESCE(v_owner_row.balance, 0)::bigint + p_amount;

  IF NOT (v_owner_row.status IS NULL OR v_owner_row.status = 'active') OR v_owner_row.deleted_at IS NOT NULL THEN
    -- Only a kid removed by a parent is credited (and handed on to that parent)
    IF to_regclass('public.removed_kids') IS NOT NULL THEN
      EXECUTE 'SELECT parent_id FROM public.removed_kids WHERE kid_id = $1' INTO v_parent USING v_owner;
    END IF;
    IF v_parent IS NULL THEN
      RETURN jsonb_build_object('result', 'owner_inactive');
    END IF;
    SELECT id, balance, status, deleted_at INTO v_parent_row FROM profiles WHERE id = v_parent FOR UPDATE;
    IF v_parent_row.id IS NULL
       OR NOT (v_parent_row.status IS NULL OR v_parent_row.status = 'active')
       OR v_parent_row.deleted_at IS NOT NULL THEN
      RETURN jsonb_build_object('result', 'owner_inactive');
    END IF;
    v_receiver := v_parent;
    -- The hand-on moves the kid's whole balance, this deposit included
    v_new_balance := COALESCE(v_parent_row.balance, 0)::bigint + COALESCE(v_owner_row.balance, 0) + p_amount;
  END IF;

  SELECT user_id, status, held_reason INTO v_tx FROM transactions WHERE id = p_transaction_id FOR UPDATE;
  IF v_tx.user_id IS DISTINCT FROM v_owner THEN
    RETURN jsonb_build_object('result', 'not_found');
  END IF;
  IF v_tx.status = 'completed' THEN
    RETURN jsonb_build_object('result', 'already');
  END IF;
  IF v_tx.status IS DISTINCT FROM 'pending' THEN
    RETURN jsonb_build_object('result', 'not_found');
  END IF;

  -- Hard cap on whoever ends up with the sats (same rule as check_balance_cap)
  IF NOT is_user_grandfathered(v_receiver) THEN
    SELECT balance_cap_hard INTO v_hard FROM system_settings WHERE id = 'main';
    IF v_hard IS NOT NULL AND v_new_balance > v_hard THEN
      v_first := v_tx.held_reason IS DISTINCT FROM 'balance_cap';
      IF v_first THEN
        UPDATE transactions SET held_reason = 'balance_cap', updated_at = NOW() WHERE id = p_transaction_id;
        INSERT INTO submission_rate_limits (user_id, submission_count, flagged, flagged_at, cap_type, cap_value_attempted, cap_limit, violation_metadata)
        VALUES (v_receiver, 1, TRUE, NOW(), 'balance_hard', LEAST(v_new_balance, 2147483647)::integer, v_hard,
                jsonb_build_object('is_earning', false, 'transaction_id', p_transaction_id, 'deposit_owner', v_owner));
      END IF;
      RETURN jsonb_build_object('result', 'capped', 'first', v_first, 'receiver', v_receiver,
                                'attempted', v_new_balance, 'limit', v_hard);
    END IF;
  END IF;
  IF v_new_balance > 2147483647 THEN
    RETURN jsonb_build_object('result', 'capped', 'first', false, 'receiver', v_receiver,
                              'attempted', v_new_balance, 'limit', 2147483647);
  END IF;

  -- Soft-cap warning row, as before (only when the deposit is credited)
  PERFORM check_balance_cap(v_receiver, v_new_balance::integer, FALSE);

  v_balance := credit_deposit(p_transaction_id, v_owner, p_amount);
  IF v_balance IS NULL THEN
    RETURN jsonb_build_object('result', 'already');
  END IF;

  RETURN jsonb_build_object('result', 'credited', 'balance', v_balance, 'user_id', v_owner, 'receiver', v_receiver);
END;
$function$;

REVOKE ALL ON FUNCTION public.credit_deposit_checked(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_deposit_checked(uuid, integer) TO service_role;
