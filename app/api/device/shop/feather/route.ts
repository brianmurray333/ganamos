import { NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { authenticateShopDevice, shopError } from "@/lib/pet-shop/device"
import { setFeatherOn } from "@/lib/feather"

export const dynamic = "force-dynamic"
export const revalidate = 0

/**
 * POST /api/device/shop/feather { on: boolean }: the kid switches their
 * feather (the weekly top earner's award, lib/feather.ts) on or off. It's
 * worn on top of whatever head item the pet has, so wearing or removing
 * other items doesn't change it. Headers: X-Device-Id, X-Device-Secret.
 *
 * 200 { success: true, feather: { owned: true, on } }
 * 400 when `on` isn't a boolean, 403 when the kid doesn't own a feather.
 */
export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as { on?: unknown }
    const supabase = createServerSupabaseClient()
    const auth = await authenticateShopDevice(request, supabase)
    if ("response" in auth) return auth.response
    if (typeof body.on !== "boolean") return shopError(400, "Say on: true or false")

    const result = await setFeatherOn(supabase, auth.device.user_id, body.on)
    if (!result.ok) return shopError(403, "Not owned", { feather: { owned: false, on: false } })

    const res = NextResponse.json({ success: true, feather: result.feather })
    res.headers.set("Cache-Control", "no-store")
    return res
  } catch (error) {
    console.error("[Pet Shop] Feather toggle error:", error)
    return shopError(500, "Internal server error")
  }
}
