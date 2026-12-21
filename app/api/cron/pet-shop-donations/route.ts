import { NextRequest, NextResponse } from "next/server"
import { isAuthorizedCronRequest } from "@/lib/cron-auth"
import { createServerSupabaseClient } from "@/lib/supabase"
import { payOwedDonations } from "@/lib/pet-shop/donations"

export const dynamic = "force-dynamic"

/**
 * Every 10 minutes (vercel.json): pays the pet shop's owed donations to
 * bitcoin developers. Does nothing until OPENSATS_LIGHTNING_ADDRESS is set.
 */
export async function GET(request: NextRequest) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  if (!process.env.OPENSATS_LIGHTNING_ADDRESS?.trim()) {
    return NextResponse.json({ success: true, skipped: "no_address" })
  }
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SECRET_API_KEY) {
    return NextResponse.json({ error: "Database configuration missing" }, { status: 500 })
  }
  try {
    const supabase = createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY })
    const result = await payOwedDonations(supabase)
    return NextResponse.json({ success: true, ...result })
  } catch (error) {
    console.error("[pet-shop-donations] failed:", error)
    return NextResponse.json({ error: "Donation run failed" }, { status: 500 })
  }
}
