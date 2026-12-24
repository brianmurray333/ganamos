import { NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { currentWeeklyItem, shopItemsForSale } from "@/lib/pet-shop/catalog"
import { authenticateShopDevice, loadShopState, shopError } from "@/lib/pet-shop/device"

export const dynamic = "force-dynamic"
export const revalidate = 0

/**
 * GET /api/device/shop: what's for sale now (the weekly items in their
 * window, newest first, then the starters), what the pet's kid owns
 * (including items no longer sold) and wears, their pet coins, and this
 * week's new item (`newItem`). Headers: X-Device-Id, X-Device-Secret.
 */
export async function GET(request: NextRequest) {
  try {
    const supabase = createServerSupabaseClient()
    const auth = await authenticateShopDevice(request, supabase)
    if ("response" in auth) return auth.response
    const state = await loadShopState(supabase, auth.device.user_id)
    const res = NextResponse.json({
      success: true,
      items: shopItemsForSale().map(({ id, name, price, kind, release }) => ({ id, name, price, kind, ...(release ? { release } : {}) })),
      newItem: currentWeeklyItem()?.id ?? null,
      ...state,
    })
    res.headers.set("Cache-Control", "no-store")
    return res
  } catch (error) {
    console.error("[Pet Shop] List failed:", error)
    return shopError(500, "Internal server error")
  }
}
