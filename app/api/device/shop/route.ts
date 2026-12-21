import { NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { SHOP_ITEMS } from "@/lib/pet-shop/catalog"
import { authenticateShopDevice, loadShopState, shopError } from "@/lib/pet-shop/device"

export const dynamic = "force-dynamic"
export const revalidate = 0

/**
 * GET /api/device/shop: the shop list with what the pet's kid owns and
 * wears, and their pet coins. Headers: X-Device-Id, X-Device-Secret.
 */
export async function GET(request: NextRequest) {
  try {
    const supabase = createServerSupabaseClient()
    const auth = await authenticateShopDevice(request, supabase)
    if ("response" in auth) return auth.response
    const state = await loadShopState(supabase, auth.device.user_id)
    const res = NextResponse.json({
      success: true,
      items: SHOP_ITEMS.map(({ id, name, price, kind }) => ({ id, name, price, kind })),
      ...state,
    })
    res.headers.set("Cache-Control", "no-store")
    return res
  } catch (error) {
    console.error("[Pet Shop] List failed:", error)
    return shopError(500, "Internal server error")
  }
}
