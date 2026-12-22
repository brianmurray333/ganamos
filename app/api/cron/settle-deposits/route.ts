import { NextRequest, NextResponse } from "next/server"
import { isAuthorizedCronRequest } from "@/lib/cron-auth"
import { createServerSupabaseClient } from "@/lib/supabase"
import { settlePendingDeposits } from "@/lib/deposit-settlement"

export const dynamic = "force-dynamic"

/**
 * Every 5 minutes (vercel.json): deposits paid after the app stopped
 * checking (screen closed, phone locked) are credited here, to the account on
 * the deposit row, for the amount the node says was paid, once. Unpaid
 * invoices well past their expiry are marked failed. See
 * lib/deposit-settlement.ts. Takes no input besides the cron secret.
 */
export async function GET(request: NextRequest) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SECRET_API_KEY) {
    console.error("Supabase configuration missing")
    return NextResponse.json({ error: "Database configuration missing" }, { status: 500 })
  }

  try {
    const supabase = createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY })
    const summary = await settlePendingDeposits(supabase)
    if (summary.checked > 0) console.log("[settle-deposits]", summary)
    return NextResponse.json({ success: true, ...summary })
  } catch (error) {
    console.error("Error in settle-deposits cron:", error)
    return NextResponse.json({ error: "Failed to settle deposits" }, { status: 500 })
  }
}
