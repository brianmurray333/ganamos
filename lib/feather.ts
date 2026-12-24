/**
 * "A feather in your cap": the weekly top earner's award (server-only).
 *
 * Each week the kid (or kids, on a tie) in a family who earned the most sats
 * gets a feather for their pet's cap. The feather is an exclusive accessory,
 * never sold: owning it is a pet_shop_purchases row with price 0 (like the
 * ambassador rosette), and each week won is a feather_awards row, so a kid
 * can win many times and the count is kept. The feather is an overlay worn on
 * top of whatever head item the pet wears, switched on or off by the kid
 * (pet_outfits.feather_on, true when first awarded).
 *
 * See supabase/migrations/20261224030000_weekly_digest_feather.sql.
 *
 * Device contract (GET /api/device/config, firmware is built to this):
 *   feather:      { owned: boolean, on: boolean }   always
 *   featherAward: { week: "2026-12-20", sats: 33000 } while an award is unseen
 *                 (up to 7 days); week is the Sunday (YYYY-MM-DD) whose noon
 *                 ended the week won. The pet acks with X-Feather-Seen: 2026-12-20
 * and POST /api/device/shop/feather { on: boolean } switches it.
 */
import { randomUUID } from "crypto"
import type { SupabaseClient } from "@supabase/supabase-js"

/** The feather's item id. Listed in lib/pet-shop/catalog.ts as exclusive (never sold). */
export const FEATHER_ITEM_ID = "feather"

/** How long an award the pet hasn't shown yet keeps being sent */
export const FEATHER_AWARD_NOTICE_DAYS = 7

export type FeatherState = { owned: boolean; on: boolean }
export type FeatherAwardNotice = { week: string; sats: number }

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** A YYYY-MM-DD date that really exists, or null */
export function parseIsoDate(value: unknown): string | null {
  if (typeof value !== "string") return null
  const v = value.trim()
  if (!ISO_DATE.test(v)) return null
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null
}

/** X-Feather-Seen: the week (YYYY-MM-DD) of the award the pet showed, or null */
export const parseFeatherSeen = parseIsoDate

/**
 * Give a kid this week's feather. Idempotent per (kid, week): a retry adds
 * no second award, keeps the purchase row, and leaves the kid's on/off choice.
 * Returns whether this call recorded the award.
 */
export async function grantFeatherAward(
  supabase: SupabaseClient,
  award: { userId: string; week: string; sats: number },
  now: Date = new Date()
): Promise<{ awarded: boolean }> {
  const { data: inserted, error } = await supabase
    .from("feather_awards")
    .upsert(
      { user_id: award.userId, week_ending: award.week, sats: Math.max(0, Math.round(award.sats)), created_at: now.toISOString() },
      { onConflict: "user_id,week_ending", ignoreDuplicates: true }
    )
    .select("user_id")
  if (error) throw new Error(`feather award failed: ${error.message}`)

  // Owning it: the exclusive item at price 0 (kept if already owned)
  const { error: ownError } = await supabase.from("pet_shop_purchases").upsert(
    { user_id: award.userId, device_id: null, client_purchase_id: randomUUID(), item_id: FEATHER_ITEM_ID, price: 0 },
    { onConflict: "user_id,item_id", ignoreDuplicates: true }
  )
  if (ownError) throw new Error(`feather ownership failed: ${ownError.message}`)

  // On the first award the feather goes on; later awards keep the kid's choice
  const { error: outfitError } = await supabase
    .from("pet_outfits")
    .upsert({ user_id: award.userId, item_id: null, feather_on: true, updated_at: now.toISOString() }, { onConflict: "user_id", ignoreDuplicates: true })
  if (outfitError) throw new Error(`feather outfit failed: ${outfitError.message}`)
  const { error: onError } = await supabase
    .from("pet_outfits")
    .update({ feather_on: true, updated_at: now.toISOString() })
    .eq("user_id", award.userId)
    .is("feather_on", null)
  if (onError) throw new Error(`feather outfit failed: ${onError.message}`)

  return { awarded: (inserted?.length ?? 0) > 0 }
}

/** Whether the kid owns the feather and has it on */
export async function featherStateFor(supabase: SupabaseClient, userId: string | null | undefined): Promise<FeatherState> {
  if (!userId) return { owned: false, on: false }
  const [owned, outfit] = await Promise.all([
    supabase.from("pet_shop_purchases").select("id").eq("user_id", userId).eq("item_id", FEATHER_ITEM_ID).limit(1),
    supabase.from("pet_outfits").select("feather_on").eq("user_id", userId).maybeSingle(),
  ])
  if (owned.error || outfit.error) throw new Error("Couldn't load the feather")
  const isOwned = (owned.data?.length ?? 0) > 0
  // An owned feather with no choice recorded yet counts as on (the default)
  const choice = (outfit.data as { feather_on?: boolean | null } | null)?.feather_on
  return { owned: isOwned, on: isOwned && choice !== false }
}

/** How many weeks the kid has won the feather */
export async function featherCount(supabase: SupabaseClient, userId: string): Promise<number> {
  const { data, error } = await supabase.from("feather_awards").select("week_ending").eq("user_id", userId)
  if (error) throw new Error("Couldn't count feathers")
  return data?.length ?? 0
}

/**
 * The device config's feather fields. `seenWeek` (X-Feather-Seen) marks that
 * award and any earlier one as shown first, so an acked award isn't sent in
 * the same reply. The newest unseen award from the last 7 days is the notice.
 */
export async function featherStateForDevice(
  supabase: SupabaseClient,
  userId: string | null | undefined,
  seenWeek: string | null,
  now: Date = new Date()
): Promise<{ feather: FeatherState; featherAward: FeatherAwardNotice | null }> {
  if (!userId) return { feather: { owned: false, on: false }, featherAward: null }
  if (seenWeek) {
    const { error } = await supabase
      .from("feather_awards")
      .update({ seen_at: now.toISOString() })
      .eq("user_id", userId)
      .lte("week_ending", seenWeek)
      .is("seen_at", null)
    if (error) console.warn("[feather] Could not mark the award seen:", error.message)
  }
  const since = new Date(now.getTime() - FEATHER_AWARD_NOTICE_DAYS * 86400_000).toISOString()
  const [feather, unseen] = await Promise.all([
    featherStateFor(supabase, userId),
    supabase
      .from("feather_awards")
      .select("week_ending, sats, created_at")
      .eq("user_id", userId)
      .is("seen_at", null)
      .gte("created_at", since),
  ])
  if (unseen.error) throw new Error("Couldn't load feather awards")
  const rows = ((unseen.data ?? []) as Array<{ week_ending: string; sats: number }>)
    .slice()
    .sort((a, b) => String(b.week_ending).localeCompare(String(a.week_ending)))
  const newest = rows[0]
  return {
    feather,
    featherAward: newest ? { week: String(newest.week_ending).slice(0, 10), sats: Number(newest.sats) || 0 } : null,
  }
}

/** Switch the feather on or off (the kid must own it) */
export async function setFeatherOn(
  supabase: SupabaseClient,
  userId: string,
  on: boolean,
  now: Date = new Date()
): Promise<{ ok: true; feather: FeatherState } | { ok: false; reason: "not_owned" }> {
  const state = await featherStateFor(supabase, userId)
  if (!state.owned) return { ok: false, reason: "not_owned" }
  // Insert a row if the kid has none (wearing nothing), else change only feather_on
  const { error: rowError } = await supabase
    .from("pet_outfits")
    .upsert({ user_id: userId, item_id: null, feather_on: on, updated_at: now.toISOString() }, { onConflict: "user_id", ignoreDuplicates: true })
  if (rowError) throw new Error(`feather toggle failed: ${rowError.message}`)
  const { error } = await supabase
    .from("pet_outfits")
    .update({ feather_on: on, updated_at: now.toISOString() })
    .eq("user_id", userId)
  if (error) throw new Error(`feather toggle failed: ${error.message}`)
  return { ok: true, feather: { owned: true, on } }
}
