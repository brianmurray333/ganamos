-- Satoshi Pet "order shipped" email: send it once per order.
-- Additive and idempotent. Used by markOrderShipped / resendShippedEmail in
-- app/actions/admin-actions.ts (lib/pet-order-shipping.ts); apply before deploying them.
--
-- shipped_email_sent_at is the send-once claim. The admin action sets it with a
-- conditional UPDATE (... WHERE shipped_email_sent_at IS NULL) before sending, so
-- a double-click or a retry can't send twice; a failed send puts it back to NULL.
-- order_status, shipped_at, tracking_number and tracking_carrier already exist
-- (20251216_add_pet_orders.sql).
--
-- Server-only like the rest of pet_orders: RLS allows SELECT/UPDATE to
-- service_role only (20261108030000_money_path_hardening.sql) and anon/
-- authenticated have no INSERT/UPDATE/DELETE (20261224010000_referrals.sql).

ALTER TABLE pet_orders ADD COLUMN IF NOT EXISTS shipped_email_sent_at TIMESTAMPTZ;

-- Orders shipped before this column existed are treated as already emailed,
-- so marking one shipped again (e.g. to add tracking) doesn't send a surprise
-- email. The admin can still send one on purpose with "Resend shipping email".
UPDATE pet_orders
SET shipped_email_sent_at = COALESCE(shipped_at, updated_at, NOW())
WHERE order_status IN ('shipped', 'delivered') AND shipped_email_sent_at IS NULL;

COMMENT ON COLUMN pet_orders.shipped_email_sent_at IS
  'When the "order shipped" email was last sent (send-once claim; NULL = not sent). Service role only.';
