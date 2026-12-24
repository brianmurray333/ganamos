"use server"

import { cookies, headers } from "next/headers"
import { createServerSupabaseClient } from "@/lib/supabase"
import { checkRateLimit } from "@/lib/rate-limiter"
import { hashClientIp } from "@/lib/pet-orders"
import { REFERRAL_COOKIE, findReferrer, publicReferral, type PublicReferral } from "@/lib/referrals"

/**
 * The referral remembered in this browser's referral cookie (set by a
 * satoshipet.com/<username> page), for the homepage's banner and friend
 * price. Public shape only (first name and pet); null when there's none, it
 * isn't a valid referrer any more, or this network asks too often.
 */
export async function getCookieReferral(): Promise<PublicReferral | null> {
  try {
    const raw = cookies().get(REFERRAL_COOKIE)?.value
    if (!raw) return null
    const h = headers()
    const ip = (h.get("x-forwarded-for")?.split(",")[0].trim()) || h.get("x-real-ip") || "unknown"
    if (!checkRateLimit(`referral-lookup:${hashClientIp(ip)}`, { maxRequests: 30, windowMs: 60_000 }).allowed) return null
    const referrer = await findReferrer(createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY }), raw)
    return referrer ? publicReferral(referrer) : null
  } catch {
    return null
  }
}
