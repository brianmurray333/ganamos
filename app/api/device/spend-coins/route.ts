import { NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { checkRateLimit, RATE_LIMITS } from "@/lib/rate-limiter"
import { getDeviceIdFromRequest, maskDeviceId } from "@/lib/device-identity"

// Force dynamic rendering
export const dynamic = 'force-dynamic'

/**
 * POST endpoint to spend coins for pet care actions
 * Called by device when user feeds pet, heals pet, or plays game
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))
    const deviceId = getDeviceIdFromRequest(request, body)

    if (!deviceId) {
      return NextResponse.json(
        {
          success: false,
          error: "Device ID required",
        },
        { status: 400 }
      )
    }

    // Rate limiting check
    const rateLimit = checkRateLimit(deviceId, RATE_LIMITS.DEVICE_SPEND)
    if (!rateLimit.allowed) {
      console.warn(`[Rate Limit] Device ${maskDeviceId(deviceId)} exceeded spend limit (${rateLimit.totalRequests} requests)`)
      return NextResponse.json(
        {
          success: false,
          error: "Rate limit exceeded. Please try again later.",
          retryAfter: Math.ceil((rateLimit.resetTime - Date.now()) / 1000),
        },
        { status: 429 }
      )
    }

    const { amount, action } = body // action: 'feed', 'heal', or 'game'

    const spendAmount = Number(amount)
    if (!amount || !Number.isInteger(spendAmount) || spendAmount <= 0) {
      return NextResponse.json(
        {
          success: false,
          error: "Valid amount required",
        },
        { status: 400 }
      )
    }

    const supabase = createServerSupabaseClient()

    // Find the device (include coins for per-device tracking)
    const { data: device, error: deviceError } = await supabase
      .from("devices")
      .select("user_id, coins")
      .eq("id", deviceId)
      .eq("status", "paired")
      .single()

    if (deviceError || !device) {
      return NextResponse.json(
        {
          success: false,
          error: "Device not found or not paired",
        },
        { status: 404 }
      )
    }

    // Spend atomically in the database: the profile row is locked, only an
    // active account can spend, and coins are refused (never go negative)
    // when the balance is short.
    const { data: spendData, error: spendError } = await supabase.rpc("spend_pet_coins", {
      p_user_id: device.user_id,
      p_device_id: deviceId,
      p_amount: spendAmount,
      p_action: typeof action === "string" ? action : null,
    })

    if (spendError || !spendData) {
      console.error("Error spending coins:", spendError)
      return NextResponse.json(
        {
          success: false,
          error: "Failed to update coins",
        },
        { status: 500 }
      )
    }

    const result = spendData as { ok: boolean; reason?: string; coins?: number }
    if (!result.ok) {
      if (result.reason === "account_inactive") {
        return NextResponse.json(
          { success: false, error: "account_inactive" },
          { status: 403 }
        )
      }
      if (result.reason === "insufficient") {
        return NextResponse.json(
          {
            success: false,
            error: "Insufficient coins",
            currentCoins: result.coins ?? 0,
            required: spendAmount,
          },
          { status: 400 }
        )
      }
      if (result.reason === "no_profile") {
        return NextResponse.json(
          { success: false, error: "User profile not found" },
          { status: 404 }
        )
      }
      if (result.reason === "bad_amount") {
        return NextResponse.json(
          { success: false, error: "Valid amount required" },
          { status: 400 }
        )
      }
      console.error("Spend coins refused:", result.reason)
      return NextResponse.json(
        { success: false, error: "Failed to update coins" },
        { status: 500 }
      )
    }

    const newCoins = Number(result.coins ?? 0)

    // Also deduct from device.coins (per-device tracking for firmware reconciliation)
    const deviceCoins = device.coins || 0
    const newDeviceCoins = Math.max(0, deviceCoins - spendAmount)
    await supabase
      .from("devices")
      .update({ coins: newDeviceCoins })
      .eq("id", deviceId)
    
    console.log(`[Spend Coins] Device ${maskDeviceId(deviceId)} spent ${spendAmount} coins on ${action}. Device coins: ${deviceCoins} -> ${newDeviceCoins}`)

    return NextResponse.json({
      success: true,
      coinsSpent: spendAmount,
      newCoinBalance: newCoins, // Return profile.pet_coins (backwards compatible)
      action,
    })
  } catch (error) {
    console.error("Error in spend coins API:", error)
    return NextResponse.json(
      {
        success: false,
        error: "Internal server error",
      },
      { status: 500 }
    )
  }
}

