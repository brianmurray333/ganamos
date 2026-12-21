/**
 * Shared pieces of the pet shop's device routes (app/api/device/shop/*).
 *
 * Shop calls move real sats, so a pet proves itself with its id plus its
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

/** The paired device behind a shop call, or a ready error response */
export async function authenticateShopDevice(
  request: NextRequest,
  supabase: SupabaseClient
): Promise<{ device: GameDevice } | { response: NextResponse }> {
  const creds = readDeviceSecretHeaders(request)
  if (!creds) return { response: shopError(401, "Update your pet to use the shop") }
  const rl = checkRateLimit(`pet-shop-${creds.deviceId}`, { maxRequests: 30, windowMs: 60 * 1000 })
  if (!rl.allowed) return { response: shopError(429, "Slow down a moment") }
  const device = await verifyDeviceSecret(supabase, creds)
  if (!device) return { response: shopError(401, "Update your pet to use the shop") }
  return { device }
}

/** What the kid owns, wears and can spend */
export async function loadShopState(supabase: SupabaseClient, userId: string) {
  const [purchases, outfit, profile] = await Promise.all([
    supabase.from("pet_shop_purchases").select("item_id").eq("user_id", userId),
    supabase.from("pet_outfits").select("item_id").eq("user_id", userId).maybeSingle(),
    supabase.from("profiles").select("balance").eq("id", userId).maybeSingle(),
  ])
  if (purchases.error || outfit.error || profile.error) throw new Error("Couldn't load the shop")
  const owned = ((purchases.data ?? []) as Array<{ item_id: string }>)
    .map((p) => p.item_id)
    .filter((id) => getShopItem(id))
  const worn = (outfit.data as { item_id?: string | null } | null)?.item_id ?? null
  return {
    owned,
    wearing: worn && owned.includes(worn) ? worn : null,
    balance: Number((profile.data as { balance?: number } | null)?.balance ?? 0),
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
