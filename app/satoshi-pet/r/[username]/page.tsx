import type { Metadata } from "next"
import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { createServerSupabaseClient } from "@/lib/supabase"
import { checkRateLimit } from "@/lib/rate-limiter"
import { hashClientIp } from "@/lib/pet-orders"
import { findReferrer, normalizeReferralUsername, publicReferral } from "@/lib/referrals"
import { SatoshiPetStore } from "../../store"
import { cardCheckoutEnabled, stripeTaxEnabled } from "@/lib/stripe"

/**
 * satoshipet.com/<username> (middleware.ts rewrites it here): a friend's
 * referral link. The store with the referral banner and the friend price.
 *
 * Anything that isn't a valid referrer (no such user, an adult, an inactive
 * account, a reserved name, or too many lookups from this network) goes to
 * the plain homepage, the same for all of them, so the page can't be used to
 * tell which usernames exist. Referral pages carry a kid's first name, so
 * they're kept out of search engines.
 */
export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  robots: { index: false, follow: false },
}

const LOOKUPS_PER_MINUTE = 30

export default async function ReferralPage({ params }: { params: { username: string } }) {
  const h = headers()
  const host = h.get("host") ?? ""
  const home = /(^|\.)(satoshipet\.com|satoshi\.pet)(:\d+)?$/.test(host) ? "/" : "/satoshi-pet"

  const username = normalizeReferralUsername(params.username)
  if (!username) redirect(home)
  const ip = h.get("x-forwarded-for")?.split(",")[0].trim() || h.get("x-real-ip") || "unknown"
  if (!checkRateLimit(`referral-page:${hashClientIp(ip)}`, { maxRequests: LOOKUPS_PER_MINUTE, windowMs: 60_000 }).allowed) {
    redirect(home)
  }
  const referrer = await findReferrer(createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY }), username)
  if (!referrer) redirect(home)

  return (
    <SatoshiPetStore
      referral={publicReferral(referrer)}
      cardCheckout={{ enabled: cardCheckoutEnabled(), taxEnabled: stripeTaxEnabled() }}
    />
  )
}
