-- Signed-in clients may change only a pet's own settings directly.
-- Everything else on devices (pairing, status, coins, check-in telemetry,
-- game credentials) is written by the server with the service role, after
-- its own checks. Reads and deletes are unchanged (RLS still limits them to
-- the owner and linked parents).

REVOKE INSERT, UPDATE ON public.devices FROM anon, authenticated;

GRANT UPDATE (pet_name, pet_type, button_right, updated_at, last_rejection_id, rejection_message)
  ON public.devices TO authenticated;
