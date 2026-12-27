// Satoshi Pet pricing, in US cents (integers: no float maths on money).
//
// The device is priced in dollars and paid in bitcoin at the live rate:
// createPetOrder converts each amount to sats, rounded to the nearest 1,000,
// when the order is created (lib/pet-pricing.ts) and stores the dollars, the
// rate and the sats on the order. The invoice is in sats; an order keeps its sats once created.
//
//   list price                 $33  (the card price; $30 by card with a friend's link)
//   paying in bitcoin          $3 off -> $30 (the headline price)
//   a friend's referral link   another $3 off -> $27 in bitcoin
//   shipping (added at checkout) $6 US, $11 Alaska/Hawaii
export const PET_LIST_PRICE_USD_CENTS = 3300
export const BITCOIN_DISCOUNT_USD_CENTS = 300
export const REFERRAL_DISCOUNT_USD_CENTS = 300
/** The headline price: the list price, paid in bitcoin */
export const BITCOIN_PRICE_USD_CENTS = PET_LIST_PRICE_USD_CENTS - BITCOIN_DISCOUNT_USD_CENTS

// Referrals (satoshipet.com/<username>). A friend ordering through a kid's
// link pays REFERRAL_DISCOUNT_USD_CENTS less; when that order is paid the kid
// gets REFERRAL_REWARD_USD_CENTS worth of sats (and as many pet coins) and
// the ambassador accessory. The sats are worked out at the order's rate when
// it is created and stored on it (pet_orders.referral_reward_sats); the SQL
// payout pays that stored amount (20261225040000_usd_pricing.sql; bounds in
// 20261227020000_referral_reward_min.sql). Orders keep the reward stored on them.
export const REFERRAL_REWARD_USD_CENTS = 300
// Alert threshold, not a cap: nothing is held. When a referrer passes this
// many rewards in 24 hours the admin is emailed (lib/referral-admin.ts).
export const REFERRAL_DAILY_CAP = 20

/** Device price in bitcoin, in US cents: the list price less the bitcoin discount, less the friend discount for a referred order. Server-decided. */
export function petDevicePriceUsdCents(referred: boolean): number {
  return PET_LIST_PRICE_USD_CENTS - BITCOIN_DISCOUNT_USD_CENTS - (referred ? REFERRAL_DISCOUNT_USD_CENTS : 0)
}

/** Device price by card, in US cents: the list price, less the friend discount for a referred order. Server-decided. */
export function petCardDevicePriceUsdCents(referred: boolean): number {
  return PET_LIST_PRICE_USD_CENTS - (referred ? REFERRAL_DISCOUNT_USD_CENTS : 0)
}

/** "$45" from 4500, "$45.50" from 4550 */
export function formatUsdCents(cents: number): string {
  const whole = cents % 100 === 0
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`
}

// Before an order ships (order page and confirmation email). Shipping timing is
// kept non-committal on purpose (no "ships right away" or day counts); the
// shipping email says when it's sent.
export const SHIPS_NOTICE_TEXT = "We'll email you when it ships"

// Flat US shipping, in US cents, added at checkout (converted to sats with the device price)
export const SHIPPING_US_USD_CENTS = 600
export const SHIPPING_AK_HI_USD_CENTS = 1100 // Alaska/Hawaii

// Lightning invoice lifetime. Must match the expiry createInvoice() sets in lib/lightning.ts.
export const PET_INVOICE_EXPIRY_SECONDS = 3600

export const SUPPORT_EMAIL = "support@ganamos.earth"

// Where satoshipet.com sends people in the Ganamos app (absolute: another site).
// Sign-up comes straight back to Connect Pet afterwards (allow-listed redirect).
export const GANAMOS_CONNECT_PET_URL = "https://ganamos.earth/connect-pet"
export const GANAMOS_SIGNUP_FOR_PET_URL = "https://ganamos.earth/auth/register?redirect=/connect-pet"
// The Satoshi Pet store (the landing page's order flow)
export const SATOSHI_PET_STORE_URL = "https://satoshipet.com"

// Valid US state codes
export const VALID_US_STATES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA',
  'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD',
  'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
  'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC',
  'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY', 'DC'
]
