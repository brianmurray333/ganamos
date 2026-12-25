import { NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { getShopItem, isForSale } from "@/lib/pet-shop/catalog"
import { authenticateShopDevice, loadShopState, shopError } from "@/lib/pet-shop/device"
import { isUuid } from "@/lib/game-rooms"

export const dynamic = "force-dynamic"
export const revalidate = 0

/**
 * POST /api/device/shop/buy { itemId, purchaseId }: buys an item with the
 * kid's pet coins and wears it. The price is the catalog's (the request has
 * none); purchaseId is the pet's own id for this purchase, so a retry after a
 * lost response returns the first result instead of charging again.
 *
 * 404 unknown item · 403 never sold (exclusive: the ambassador rosette, the feather) · 410 not sold any more (a weekly item past its window,
 * or retired) · 409 already owned · 402 not enough coins.
 */
export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as { itemId?: unknown; purchaseId?: unknown }
    const supabase = createServerSupabaseClient()
    const auth = await authenticateShopDevice(request, supabase)
    if ("response" in auth) return auth.response
    const { device } = auth

    const item = getShopItem(body.itemId)
    if (!item) return shopError(404, "Unknown item")
    // Granted only (the ambassador rosette for referrals, the feather for the week's top earner): never for coins
    if (item.exclusive || item.price <= 0) return shopError(403, "Can't be bought")
    if (!isUuid(body.purchaseId)) return shopError(400, "purchaseId required")
    // Not sold any more (a weekly item past its window, or retired); owned ones
    // stay owned. A retry of a purchase made while it was still sold returns
    // that purchase's result, like any retry.
    if (!isForSale(item)) {
      const { data: earlier } = await supabase
        .from("pet_shop_purchases")
        .select("item_id")
        .eq("user_id", device.user_id)
        .eq("client_purchase_id", body.purchaseId)
        .maybeSingle()
      if (earlier?.item_id !== item.id) return shopError(410, "No longer in the shop")
      const state = await loadShopState(supabase, device.user_id)
      const res = NextResponse.json({ success: true, ...state })
      res.headers.set("Cache-Control", "no-store")
      return res
    }

    const { data, error } = await supabase.rpc("pet_shop_buy", {
      p_user_id: device.user_id,
      p_device_id: device.id,
      p_item_id: item.id,
      p_price: item.price,
      p_memo: null,
      p_client_purchase_id: body.purchaseId,
    })
    if (error || !data) {
      console.error("[Pet Shop] Buy failed:", error)
      return shopError(500, "Internal server error")
    }
    const result = data as { ok: boolean; reason?: string; coins?: number }
    if (!result.ok) {
      if (result.reason === "owned") return shopError(409, "Already owned")
      if (result.reason === "account_inactive" || result.reason === "inactive") return shopError(403, "Account not active")
      if (result.reason === "insufficient") return shopError(402, "Not enough coins", { coins: result.coins ?? 0 })
      console.error("[Pet Shop] Buy refused:", result.reason)
      return shopError(500, "Internal server error")
    }

    const state = await loadShopState(supabase, device.user_id)
    const res = NextResponse.json({ success: true, ...state })
    res.headers.set("Cache-Control", "no-store")
    return res
  } catch (error) {
    console.error("[Pet Shop] Buy error:", error)
    return shopError(500, "Internal server error")
  }
}
