/**
 * Satoshi Pet referrals: satoshipet.com/<username> (server-only).
 *
 * A referrer is a managed kid account (an @ganamos.app login, created by a
 * parent) that is active. A friend ordering through the link pays
 * REFERRAL_DISCOUNT_USD_CENTS less (createPetOrder decides, never the browser).
 * When the order is paid (a card order: when it ships), pet_order_referral_reward
 * (SQL, service role only) decides once whether the kid is rewarded: see
 * supabase/migrations/20261224010000_referrals.sql for the rules and
 * 20261226000000_card_payments.sql for card orders.
 *
 * Nothing here returns ids, emails or balances to a browser: the public shape
 * is PublicReferral (first name and the pet) and the leaderboard entries.
 */
import type { SupabaseClient } from "@supabase/supabase-js"
import { getWornItem } from "@/lib/pet-shop/device"
import { getShopItem } from "@/lib/pet-shop/catalog"
import { REFERRAL_DISCOUNT_USD_CENTS, REFERRAL_REWARD_USD_CENTS } from "@/lib/pet-order-constants"
import { MAX_REFERRAL_REWARD_SATS, MIN_REFERRAL_REWARD_SATS, usdCentsToSats } from "@/lib/pet-pricing"
import { orderBtcUsdRate } from "@/lib/pet-order-rate"
import type { PublicReferral } from "@/lib/referral-types"
import { petWearingArt } from "@/lib/pet-shop/pet-art"
import { normalizeReferralUsername } from "@/lib/referral-username"

export { RESERVED_REFERRAL_NAMES, normalizeReferralUsername } from "@/lib/referral-username"

export type { PublicReferral } from "@/lib/referral-types"

/** The referral cookie: the referrer's username, so the discount survives moving around the site */
export const REFERRAL_COOKIE = "sp_ref"
export const REFERRAL_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 3600

/** A managed kid account: an @ganamos.app login nobody signs into with a password */
export function isManagedKidEmail(email: unknown): boolean {
  return typeof email === "string" && email.trim().toLowerCase().endsWith("@ganamos.app")
}

/** "Sam" from "Sam Lopez": the first word only, short and printable */
export function referralFirstName(name: unknown): string {
  const first = String(name ?? "")
    .replace(/[\u0000-\u001f\u007f<>]/g, "")
    .trim()
    .split(/\s+/)[0] ?? ""
  return first.slice(0, 20) || "Your friend"
}

export interface Referrer {
  /** Server-side only: never send to a browser */
  id: string
  username: string
  friendName: string
  petName: string | null
  petType: string | null
  wearing: string | null
}

/**
 * The referrer behind a username, or null when it isn't one: no such
 * profile, not active, or not a managed kid account. All three look the same
 * to the caller.
 */
export async function findReferrer(supabase: SupabaseClient, rawUsername: unknown): Promise<Referrer | null> {
  const username = normalizeReferralUsername(rawUsername)
  if (!username) return null
  const { data: profile, error } = await supabase
    .from("profiles")
    .select("id, name, email, status, username")
    .eq("username", username)
    .maybeSingle()
  if (error || !profile) return null
  const p = profile as { id: string; name: string | null; email: string | null; status: string | null; username: string }
  if ((p.status ?? "active") !== "active" || !isManagedKidEmail(p.email)) return null

  const { data: devices } = await supabase
    .from("devices")
    .select("pet_name, pet_type, created_at")
    .eq("user_id", p.id)
    .eq("status", "paired")
    .order("created_at", { ascending: false })
    .limit(1)
  const pet = (devices as Array<{ pet_name: string | null; pet_type: string | null }> | null)?.[0]
  return {
    id: p.id,
    username,
    friendName: referralFirstName(p.name),
    petName: pet?.pet_name ? String(pet.pet_name).slice(0, 24) : null,
    petType: pet?.pet_type ?? null,
    wearing: pet ? await getWornItem(supabase, p.id) : null,
  }
}

/** What a browser may see about a referrer */
export function publicReferral(r: Referrer): PublicReferral {
  return {
    username: r.username,
    friendName: r.friendName,
    petName: r.petName,
    petType: r.petType,
    wearing: r.wearing,
    petArt: r.petType ? petWearingArt(r.petType, r.wearing) : null,
    discountUsdCents: REFERRAL_DISCOUNT_USD_CENTS,
  }
}

export type ReferralRewardResult = {
  ok: boolean
  status?: "rewarded" | "skipped" | "held"
  reason?: string
  repeat?: boolean
  amount?: number
  referral_number?: number
  /** Rewards in the last 24 hours, this one included (new decisions only) */
  today?: number
}

/**
 * A shipped card order whose reward amount wasn't set when it was created (no
 * usable BTC/USD rate then) gets $3 in sats (REFERRAL_REWARD_USD_CENTS) at the rate now, before the
 * reward is decided. Returns false when it still has no amount (no usable
 * rate now either): the caller leaves the reward undecided, and the sweep
 * tries again. Only fills an empty amount; never changes one.
 */
async function ensureCardReferralRewardSats(supabase: any, orderId: string): Promise<boolean> {
  const { data: o, error } = await supabase
    .from("pet_orders")
    .select("id, payment_method, referral_reward_sats, shipped_at")
    .eq("id", orderId)
    .maybeSingle()
  if (error || !o) return false
  // Not a card order, already has an amount, or not shipped (undecided either way)
  if (o.payment_method !== "card" || o.referral_reward_sats != null || !o.shipped_at) return true
  const rate = await orderBtcUsdRate(supabase)
  if (rate === null) return false
  const sats = usdCentsToSats(REFERRAL_REWARD_USD_CENTS, rate)
  if (sats < MIN_REFERRAL_REWARD_SATS || sats > MAX_REFERRAL_REWARD_SATS) return false
  const { error: updateError } = await supabase
    .from("pet_orders")
    .update({ referral_reward_sats: sats, bitcoin_price_usd: Math.round(rate * 100) / 100 })
    .eq("id", orderId)
    .eq("payment_method", "card")
    .is("referral_reward_sats", null)
  if (updateError) return false
  // A concurrent call may have filled it first: either way it has an amount now
  const { data: after } = await supabase.from("pet_orders").select("referral_reward_sats").eq("id", orderId).maybeSingle()
  return after?.referral_reward_sats != null
}

/**
 * Decide the referral reward for a paid order (idempotent: the database keeps
 * one decision per order). For a card order this is called again when it
 * ships: until then the database answers 'not_shipped' and records nothing.
 * Never throws: a failure here must not undo or hide a recorded payment; the
 * reconcile cron retries undecided orders.
 */
export async function payReferralReward(
  supabase: any,
  order: { id: string; order_number?: string; referrer_id?: string | null; payment_method?: string | null }
): Promise<ReferralRewardResult | null> {
  if (!order?.referrer_id) return null
  try {
    if (order.payment_method === "card" && !(await ensureCardReferralRewardSats(supabase, order.id))) {
      console.warn(`[referrals] Reward for ${order.order_number} not decided yet: no usable BTC/USD rate for the amount`)
      return null
    }
    const { data, error } = await supabase.rpc("pet_order_referral_reward", { p_order_id: order.id })
    if (error || !data) {
      console.error(`[referrals] Reward failed for ${order.order_number}:`, error)
      return null
    }
    const result = data as ReferralRewardResult
    if (result.status === "held") {
      // Only rewards held before holds were removed (20261224050000_referral_notify)
      console.error(`[referrals] Reward for ${order.order_number} is held (${result.reason}); review it in admin Referrals`)
    } else if (result.status === "rewarded" && !result.repeat) {
      console.log(`[referrals] Rewarded the referrer of ${order.order_number} (referral #${result.referral_number})`)
    } else if (result.status === "skipped" && result.reason === "reward_unknown" && !result.repeat) {
      // The order has no stored (or a not-sane) reward amount: nothing paid
      console.error(`[referrals] No reward for ${order.order_number}: no usable stored reward amount`)
    } else if (result.status === "skipped" && !result.repeat) {
      console.warn(`[referrals] No reward for ${order.order_number}: ${result.reason}`)
    }
    // Notify, don't block: tell the admin about a busy referrer (once per
    // referrer per day, retries included), or about a referral order with no
    // recorded payment, which is never rewarded (only the deciding call reports it)
    if (result.status === "rewarded") {
      const notices = await import("@/lib/referral-admin")
      await notices.maybeSendReferralDailyAlert(supabase, order.referrer_id, { orderNumber: order.order_number })
    } else if (result.status === "skipped" && result.reason === "amount_unknown" && !result.repeat) {
      const notices = await import("@/lib/referral-admin")
      await notices.sendReferralAmountUnknownAlert(supabase, order)
    }
    return result
  } catch (e) {
    console.error(`[referrals] Reward error for ${order.order_number}:`, e)
    return null
  }
}

/**
 * Cron: paid, referred orders with no decision yet (the reward call failed
 * after the payment was recorded) get one now: Lightning orders paid in the
 * last `withinDays` days, and card orders shipped in that time (a card
 * order's reward is decided when it ships). Cancelled orders are left alone.
 */
export async function sweepReferralRewards(
  supabase: any,
  options: { now?: Date; withinDays?: number; limit?: number } = {}
): Promise<{ checked: number; decided: number }> {
  const now = options.now ?? new Date()
  const since = new Date(now.getTime() - (options.withinDays ?? 7) * 24 * 3600_000).toISOString()
  // Page through every qualifying order (decided ones are skipped), so a batch
  // of already-decided orders can't hide an undecided one behind a limit
  const pageSize = options.limit ?? 100
  let checked = 0
  let count = 0
  for (let page = 0; page < 50; page++) {
    const { data: orders, error } = await supabase
      .from("pet_orders")
      .select("id, order_number, referrer_id, payment_method")
      .eq("payment_status", "paid")
      .neq("order_status", "cancelled")
      .not("referrer_id", "is", null)
      .or(`and(payment_method.eq.lightning,paid_at.gte."${since}"),and(payment_method.eq.card,shipped_at.gte."${since}")`)
      .order("paid_at", { ascending: true })
      .order("id", { ascending: true })
      .range(page * pageSize, page * pageSize + pageSize - 1)
    if (error || !orders?.length) break
    checked += orders.length
    const ids = (orders as Array<{ id: string }>).map((o) => o.id)
    const { data: decided } = await supabase.from("referral_rewards").select("order_id").in("order_id", ids)
    const done = new Set(((decided as Array<{ order_id: string }> | null) ?? []).map((r) => r.order_id))
    for (const o of orders as Array<{ id: string; order_number: string; referrer_id: string; payment_method: string | null }>) {
      if (done.has(o.id)) continue
      const r = await payReferralReward(supabase, o)
      if (r?.ok && r.status) count++
    }
    if (orders.length < pageSize) break
  }
  return { checked, decided: count }
}

/* ------------------------------ device notice ------------------------------ */

/** How long an unseen referral notice waits for the pet */
export const REFERRAL_NOTICE_MAX_AGE_MS = 7 * 24 * 3600 * 1000

export interface ReferralNotice {
  /** Sats (= pet coins) from the referrals not shown yet */
  amount: number
  /** How many referrals that is (usually 1) */
  new: number
  /** The kid's total successful referrals: the pet sends it back as X-Referral-Seen once shown */
  count: number
  /** When the newest one was rewarded (ISO) */
  at: string
}

/** The pet's "I showed up to referral N" header: a positive integer, or null */
export function parseReferralSeen(header: string | null | undefined): number | null {
  if (!header || !/^\d{1,7}$/.test(header.trim())) return null
  const n = Number(header.trim())
  return n > 0 ? n : null
}

/**
 * For the config sync: the kid's referral count (drawn on the ambassador
 * accessory) and the notice to show, if any. A pet that sends X-Referral-Seen
 * marks every reward up to that number seen, so each one buzzes once.
 */
export async function referralStateForDevice(
  supabase: any,
  userId: string,
  seen: number | null,
  now: Date = new Date()
): Promise<{ count: number; notice: ReferralNotice | null }> {
  if (seen) {
    await supabase
      .from("referral_rewards")
      .update({ notice_seen_at: now.toISOString() })
      .eq("referrer_id", userId)
      .eq("status", "rewarded")
      .is("notice_seen_at", null)
      .lte("referral_number", seen)
  }
  const { count } = await supabase
    .from("referral_rewards")
    .select("id", { count: "exact", head: true })
    .eq("referrer_id", userId)
    .eq("status", "rewarded")
  const since = new Date(now.getTime() - REFERRAL_NOTICE_MAX_AGE_MS).toISOString()
  const { data: unseen } = await supabase
    .from("referral_rewards")
    .select("amount_sats, referral_number, created_at, rewarded_at")
    .eq("referrer_id", userId)
    .eq("status", "rewarded")
    .is("notice_seen_at", null)
    // From when it was paid, not decided: a held reward released late still
    // buzzes the pet (rewarded_at is set for every paid reward, backfilled
    // from created_at in 20261224050000_referral_notify)
    .gte("rewarded_at", since)
    .order("referral_number", { ascending: true })
    .limit(50)
  const rows = (unseen as Array<{ amount_sats: number; referral_number: number; created_at: string; rewarded_at: string | null }> | null) ?? []
  const total = Number(count) || 0
  if (!rows.length) return { count: total, notice: null }
  const newest = rows[rows.length - 1]
  return {
    count: Math.max(total, newest.referral_number),
    notice: {
      amount: rows.reduce((s, r) => s + (Number(r.amount_sats) || 0), 0),
      new: rows.length,
      // What the pet acknowledges: only up to the last reward this notice
      // includes, so rewards past the first 50 are still shown later
      count: newest.referral_number,
      at: newest.rewarded_at ?? newest.created_at,
    },
  }
}

/* -------------------------------- leaderboard ------------------------------- */

export interface ReferralLeaderboardEntry {
  rank: number
  petName: string
  petType: string | null
  wearing: string | null
  referrals: number
}

/** Top referrers by successful referrals: the pet and the count only */
export async function referralLeaderboard(supabase: any, limit = 10): Promise<ReferralLeaderboardEntry[]> {
  const { data, error } = await supabase.rpc("referral_leaderboard", { p_limit: limit })
  if (error) throw new Error(`referral leaderboard: ${error.message}`)
  return ((data as Array<{ pet_name: string | null; pet_type: string | null; wearing: string | null; referrals: number }> | null) ?? [])
    .map((r, i) => ({
      rank: i + 1,
      petName: r.pet_name ? String(r.pet_name).slice(0, 24) : "Anonymous Pet",
      petType: r.pet_type ?? null,
      wearing: getShopItem(r.wearing) ? r.wearing : null,
      referrals: Number(r.referrals) || 0,
    }))
}
