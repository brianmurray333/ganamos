import { NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { getShopItem } from "@/lib/pet-shop/catalog"
import { authenticateShopDevice, loadShopState, shopError } from "@/lib/pet-shop/device"
import { FEATHER_ITEM_ID } from "@/lib/feather"

export const dynamic = "force-dynamic"
export const revalidate = 0

/**
 * POST /api/device/shop/wear { itemId }: puts on an item the kid owns, or
 * takes everything off with itemId null. One item at a time. The feather
 * isn't worn here: it goes on top of the item (POST /api/device/shop/feather).
 */
export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as { itemId?: unknown }
    const supabase = createServerSupabaseClient()
    const auth = await authenticateShopDevice(request, supabase)
    if ("response" in auth) return auth.response
    const userId = auth.device.user_id

    let itemId: string | null = null
    if (body.itemId === FEATHER_ITEM_ID) return shopError(400, "Use the feather switch")
    if (body.itemId !== null && body.itemId !== undefined) {
      const item = getShopItem(body.itemId)
      if (!item) return shopError(404, "Unknown item")
      const { data: owned, error } = await supabase
        .from("pet_shop_purchases")
        .select("id")
        .eq("user_id", userId)
        .eq("item_id", item.id)
        .limit(1)
      if (error) return shopError(500, "Internal server error")
      if (!owned?.length) return shopError(403, "Not owned")
      itemId = item.id
    }

    const { error: saveError } = await supabase
      .from("pet_outfits")
      .upsert({ user_id: userId, item_id: itemId, updated_at: new Date().toISOString() }, { onConflict: "user_id" })
    if (saveError) {
      console.error("[Pet Shop] Wear failed:", saveError)
      return shopError(500, "Internal server error")
    }

    const state = await loadShopState(supabase, userId)
    const res = NextResponse.json({ success: true, ...state })
    res.headers.set("Cache-Control", "no-store")
    return res
  } catch (error) {
    console.error("[Pet Shop] Wear error:", error)
    return shopError(500, "Internal server error")
  }
}
