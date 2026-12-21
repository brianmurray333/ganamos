/**
 * Shared pieces of the pet shop's device routes (app/api/device/shop/*).
 *
 * Shop calls spend the kid's pet coins, so a pet proves itself with its id plus its
 * claimed device secret (X-Device-Id + X-Device-Secret), like game rooms;
 * the id alone is not enough.
 */
import { NextRequest, NextResponse } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import { checkRateLimit } from "@/lib/rate-limiter"
import { readDeviceSecretHeaders, verifyDeviceSecret, type GameDevice } from "@/lib/game-rooms"
import { getShopItem } from "./catalog"

export function shopError(status: number, error: string, extra: Record<string, unknown> = {}) {
  const res = NextResponse.json({ success: false, error, ...extra }, { status })
  res.headers.set("Cache-Control", "no-store")
  return res
}

// Failed sign-ins per network address in the current minute (per server instance)
const FAIL_LIMIT = 20
const failures = new Map<string, { count: number; resetAt: number }>()
function tooManyFailures(ip: string): boolean {
  const f = failures.get(ip)
  return !!f && f.resetAt > Date.now() && f.count >= FAIL_LIMIT
}
function noteFailure(ip: string) {
  const now = Date.now()
  const f = failures.get(ip)
  if (!f || f.resetAt <= now) {
    if (failures.size > 5000) failures.clear()
    failures.set(ip, { count: 1, resetAt: now + 60_000 })
  } else f.count++
}

/** The paired device behind a shop call, or a ready error response */
export async function authenticateShopDevice(
  request: NextRequest,
  supabase: SupabaseClient
): Promise<{ device: GameDevice } | { response: NextResponse }> {
  // Failed attempts are limited per network address, so guessing is slow and
  // someone who only knows a pet's id can't use up that pet's own limit
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown"
  if (tooManyFailures(ip)) return { response: shopError(429, "Slow down a moment") }
  const creds = readDeviceSecretHeaders(request)
  const device = creds ? await verifyDeviceSecret(supabase, creds) : null
  if (!creds || !device) {
    noteFailure(ip)
    return { response: shopError(401, "Update your pet to use the shop") }
  }
  const rl = checkRateLimit(`pet-shop-${device.id}`, { maxRequests: 30, windowMs: 60 * 1000 })
  if (!rl.allowed) return { response: shopError(429, "Slow down a moment") }
  return { device }
}

/** What the kid owns, wears and their pet coins */
export async function loadShopState(supabase: SupabaseClient, userId: string) {
  const [purchases, outfit, profile] = await Promise.all([
    supabase.from("pet_shop_purchases").select("item_id").eq("user_id", userId),
    supabase.from("pet_outfits").select("item_id").eq("user_id", userId).maybeSingle(),
    supabase.from("profiles").select("pet_coins").eq("id", userId).maybeSingle(),
  ])
  if (purchases.error || outfit.error || profile.error) throw new Error("Couldn't load the shop")
  const owned = ((purchases.data ?? []) as Array<{ item_id: string }>)
    .map((p) => p.item_id)
    .filter((id) => getShopItem(id))
  const worn = (outfit.data as { item_id?: string | null } | null)?.item_id ?? null
  return {
    owned,
    wearing: worn && owned.includes(worn) ? worn : null,
    coins: Number((profile.data as { pet_coins?: number } | null)?.pet_coins ?? 0),
  }
}

/** What a kid's pet wears, for the config sync (null on any problem) */
export async function getWornItem(supabase: SupabaseClient, userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null
  try {
    const { data, error } = await supabase.from("pet_outfits").select("item_id").eq("user_id", userId).maybeSingle()
    if (error) return null
    const id = (data as { item_id?: string | null } | null)?.item_id
    return getShopItem(id) ? (id as string) : null
  } catch {
    return null
  }
}
