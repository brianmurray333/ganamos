import { NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { authenticateShopDevice, shopError } from "@/lib/pet-shop/device"
import { isUuid } from "@/lib/game-rooms"

export const dynamic = "force-dynamic"
export const revalidate = 0

/** What reviving a fainted pet costs, in pet coins (also fixed in pet_revive) */
const REVIVE_COST = 100

/**
 * POST /api/device/pet/revive { reviveId }: brings a fainted pet back for
 * 100 pet coins. The cost is the server's (the request has none); reviveId
 * is the pet's own id for this revive, so a retry after a lost response
 * returns the first result instead of charging again. Signed in like the
 * shop (device id + device secret).
 *
 * 200 { success, coins, cost } · 402 not enough coins (with coins, cost) ·
 * 403 account not active.
 */
export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as { reviveId?: unknown }
    const supabase = createServerSupabaseClient()
    const auth = await authenticateShopDevice(request, supabase)
    if ("response" in auth) return auth.response
    const { device } = auth

    if (!isUuid(body.reviveId)) return shopError(400, "reviveId required")

    const { data, error } = await supabase.rpc("pet_revive", {
      p_user_id: device.user_id,
      p_device_id: device.id,
      p_client_revive_id: body.reviveId,
    })
    if (error || !data) {
      console.error("[Pet Revive] Failed:", error)
      return shopError(500, "Internal server error")
    }
    const result = data as { ok: boolean; reason?: string; coins?: number }
    if (!result.ok) {
      if (result.reason === "account_inactive" || result.reason === "inactive") return shopError(403, "Account not active")
      if (result.reason === "insufficient")
        return shopError(402, "Not enough coins", { coins: Number(result.coins ?? 0), cost: REVIVE_COST })
      console.error("[Pet Revive] Refused:", result.reason)
      return shopError(500, "Internal server error")
    }

    const res = NextResponse.json({ success: true, coins: Number(result.coins ?? 0), cost: REVIVE_COST })
    res.headers.set("Cache-Control", "no-store")
    return res
  } catch (error) {
    console.error("[Pet Revive] Error:", error)
    return shopError(500, "Internal server error")
  }
}
