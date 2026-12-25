-- Satoshi Pet "order shipped" email: send it once per order.
-- Additive and idempotent. Used by markOrderShipped / resendShippedEmail in
-- app/actions/admin-actions.ts (lib/pet-order-shipping.ts); apply before deploying them.
--
-- shipped_email_sent_at: when the email was last sent (set only after a
-- successful send). shipped_email_sending_at: in-flight claim taken with a
-- conditional UPDATE before any send, so overlapping requests can't both send.
-- The first send also requires shipped_email_sent_at IS NULL, so a retry after
-- it went out sends nothing. A failed send only clears the in-flight claim.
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
  'When the "order shipped" email was last sent (NULL = never). Service role only.';

-- In-flight marker: set (only when NULL, or older than 2 minutes = a crashed
-- request) before any send, first or resend, and cleared when the send
-- finishes. Two overlapping requests can't both send; the second is refused.
ALTER TABLE pet_orders ADD COLUMN IF NOT EXISTS shipped_email_sending_at TIMESTAMPTZ;

COMMENT ON COLUMN pet_orders.shipped_email_sending_at IS
  'Set while a shipping email is being sent (in-flight claim; stale after 2 minutes). Service role only.';
