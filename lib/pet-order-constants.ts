// Satoshi Pet pricing constants (in sats)
export const PET_DEVICE_LIST_PRICE_SATS = 120000

// Referrals (satoshipet.com/<username>). A friend ordering through a kid's
// link pays REFERRAL_DISCOUNT_SATS less; when that order is paid the kid gets
// REFERRAL_REWARD_SATS (and as many pet coins) and the ambassador accessory.
// The reward is also fixed in the SQL functions pet_order_referral_reward and
// admin_resolve_referral_reward (supabase/migrations/20261224050000_referral_notify.sql):
// change them together.
export const REFERRAL_DISCOUNT_SATS = 10000
export const REFERRAL_REWARD_SATS = 10000
// Alert threshold, not a cap: nothing is held. When a referrer passes this
// many rewards in 24 hours the admin is emailed (lib/referral-admin.ts).
export const REFERRAL_DAILY_CAP = 20

/** Device price for a new order: the list price, less the referral discount for a referred order. Server-decided. */
export function petDevicePriceSats(referred: boolean): number {
  return PET_DEVICE_LIST_PRICE_SATS - (referred ? REFERRAL_DISCOUNT_SATS : 0)
}

// Devices are in stock. Shipping timing is kept non-committal on purpose
// (no "ships right away" or day counts); the shipping email says when it's sent.
export const IN_STOCK_TEXT = "In stock and ready to ship"

// Flat US shipping, in sats. These are not pegged to USD: their dollar value
// moves with the BTC price.
export const SHIPPING_BASE_SATS = 12000
export const SHIPPING_AK_HI_SATS = 22000 // Alaska/Hawaii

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
