import { isAuthorizedCronRequest } from "@/lib/cron-auth"
import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@supabase/supabase-js"
import { INGEST_COMPARE_WINDOW_MS, INGEST_MIN_MEDIAN_READINGS, checkIncomingBtcUsdPrice } from "@/lib/pet-pricing"

// This endpoint is called by Vercel Cron every 30 minutes
// It fetches the current Bitcoin price from DIA Data and stores it in the database.
// Price feed sanity check: a price that is not finite, is outside the sane
// range ($10k to $500k), or is more than 25% from the median of the readings
// stored in the last 6 hours
// is not stored (checkIncomingBtcUsdPrice in lib/pet-pricing.ts); an ALERT is
// logged instead.

// Force dynamic rendering
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    // Only Vercel Cron (Bearer CRON_SECRET) or an operator with the secret
    if (!isAuthorizedCronRequest(request)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Fetch current Bitcoin price from DIA Data (free, no API key required)
    console.log("Fetching Bitcoin price from DIA Data...")
    const response = await fetch(
      "https://api.diadata.org/v1/assetQuotation/Bitcoin/0x0000000000000000000000000000000000000000",
      {
        headers: {
          Accept: "application/json",
        },
        cache: "no-store",
      }
    )

    if (!response.ok) {
      throw new Error(`DIA Data API request failed with status ${response.status}`)
    }

    const data = await response.json()
    const btcPrice = data.Price

    if (!btcPrice || typeof btcPrice !== 'number' || !Number.isFinite(btcPrice)) {
      console.error(`[bitcoin-price] ALERT: invalid price from DIA Data, not stored: ${btcPrice}`)
      throw new Error(`Invalid price data received: ${btcPrice}`)
    }

    console.log(`Fetched BTC price: $${btcPrice.toFixed(2)}`)

    // Store the price in the database using service role
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
    const supabaseServiceKey = process.env.SUPABASE_SECRET_API_KEY

    if (!supabaseUrl || !supabaseServiceKey) {
      console.error("Supabase configuration missing")
      return NextResponse.json(
        { error: "Database configuration missing" },
        { status: 500 }
      )
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    })

    // The readings stored in the last 6 hours, to catch a bad price before it
    // is stored. If they can't be read the price is still stored when it is
    // in range: the pricing-time check (lib/pet-pricing.ts) still guards orders.
    let recent: Array<{ price: string | number; created_at: string }> = []
    try {
      const { data: recentRows, error: recentError } = await supabase
        .from("bitcoin_prices")
        .select("price, created_at")
        .eq("currency", "USD")
        .gte("created_at", new Date(Date.now() - INGEST_COMPARE_WINDOW_MS).toISOString())
        .order("created_at", { ascending: false })
        .limit(48)
      if (recentError) console.warn("Could not read the recent Bitcoin prices:", recentError)
      else if (Array.isArray(recentRows)) recent = recentRows
    } catch (recentError) {
      console.warn("Could not read the recent Bitcoin prices:", recentError)
    }

    const sanity = checkIncomingBtcUsdPrice(btcPrice, recent)
    if (!sanity.ok) {
      const detail =
        sanity.reason === "jump"
          ? `$${btcPrice} is ${((sanity.change ?? 0) * 100).toFixed(1)}% from $${sanity.reference} (${(sanity.referenceCount ?? 0) >= INGEST_MIN_MEDIAN_READINGS ? "median of" : "newest of"} ${sanity.referenceCount} readings in the last 6 hours)`
          : `$${btcPrice} is ${sanity.reason === "out_of_range" ? "outside the sane range" : "not a finite number"}`
      console.error(`[bitcoin-price] ALERT: price rejected by the sanity check, not stored: ${detail}`)
      return NextResponse.json(
        { error: "Price rejected by sanity check", reason: sanity.reason, details: detail },
        { status: 502 }
      )
    }

    // Insert the new price record
    const { data: insertedPrice, error: insertError } = await supabase
      .from("bitcoin_prices")
      .insert({
        price: btcPrice,
        currency: "USD",
        source: "diadata.org",
      })
      .select()
      .single()

    if (insertError) {
      console.error("Error inserting Bitcoin price:", insertError)
      return NextResponse.json(
        { error: "Failed to store price", details: insertError.message },
        { status: 500 }
      )
    }

    console.log("Successfully stored Bitcoin price:", insertedPrice)

    try {
      const { data: cleanupResult, error: cleanupError } = await supabase.rpc(
        "trim_old_bitcoin_prices", { days_to_keep: 2 }
      )
      if (!cleanupError && cleanupResult > 0) {
        console.log(`Cleaned up ${cleanupResult} old price records`)
      }
    } catch (cleanupError) {
      console.warn("Cleanup failed:", cleanupError)
    }

    return NextResponse.json({
      success: true,
      price: btcPrice,
      currency: "USD",
      timestamp: insertedPrice.created_at,
      message: "Bitcoin price updated successfully",
    })
  } catch (error) {
    console.error("Error in Bitcoin price cron job:", error)
    return NextResponse.json(
      {
        error: "Failed to update Bitcoin price",
        details: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 }
    )
  }
}

