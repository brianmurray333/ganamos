import { NextRequest, NextResponse } from "next/server"
import { isAuthorizedCronRequest } from "@/lib/cron-auth"
import { createServerSupabaseClient } from "@/lib/supabase"
import { payOwedDonations } from "@/lib/pet-shop/donations"

export const dynamic = "force-dynamic"
// A payment can wait on Lightning routing; an unfinished one is settled next run
export const maxDuration = 60

/**
 * Every minute (vercel.json): pays the pet shop's owed donations to bitcoin
 * developers (OpenSats; see lib/pet-shop/donations.ts for the address, the
 * limits and the off switch).
 */
export async function GET(request: NextRequest) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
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
