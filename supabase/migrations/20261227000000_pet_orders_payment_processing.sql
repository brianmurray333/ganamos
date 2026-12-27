-- Satoshi Pet: card orders paid by a delayed method (Link's bank option,
-- "Instant bank payments") wait as payment_status = 'processing' until Stripe
-- says the payment cleared (checkout.session.async_payment_succeeded, then
-- 'paid') or failed (checkout.session.async_payment_failed, then 'failed').
--
-- Additive: only widens the allowed values. Apply BEFORE deploying the code
-- that writes 'processing' (until then, that write fails, the webhook answers
-- 500 and Stripe retries the event, so nothing is lost; the order just stays
-- 'pending' and the buyer's "payment received" email waits).
--
-- A processing order is never shippable or counted as paid: shipping, the
-- referral reward and revenue all require payment_status = 'paid'.

ALTER TABLE public.pet_orders DROP CONSTRAINT IF EXISTS pet_orders_payment_status_check;
ALTER TABLE public.pet_orders ADD CONSTRAINT pet_orders_payment_status_check
  CHECK (payment_status IN ('pending', 'processing', 'paid', 'expired', 'failed'));

COMMENT ON COLUMN public.pet_orders.payment_status IS
  'pending, processing (card: a bank payment clearing; not shippable), paid, expired, or failed (card: the bank payment failed).';
