import { NextRequest, NextResponse } from "next/server"
import { isAuthorizedCronRequest } from "@/lib/cron-auth"
import { createServerSupabaseClient } from "@/lib/supabase"
import { runWeeklyDigest } from "@/lib/weekly-digest"

export const dynamic = "force-dynamic"
export const maxDuration = 300

/**
 * Hourly (vercel.json): the weekly family digest. Each family is due from
 * Sunday 12:00 noon in its time zone (America/Los_Angeles when unknown), for
 * the 7 days ending then, with the rest of Sunday and Monday as catch-up.
 * The top earner(s) get the feather and every parent who hasn't turned it
 * off gets the email, once per family per week (see
 * lib/weekly-digest.ts). Takes no input besides the cron secret.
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
    const summary = await runWeeklyDigest(supabase)
    if (summary.due > 0) console.log("[weekly-digest]", summary)
    return NextResponse.json({ success: true, ...summary })
  } catch (error) {
    console.error("Error in weekly-digest cron:", error)
    return NextResponse.json({ error: "Failed to send the weekly digest" }, { status: 500 })
  }
}
