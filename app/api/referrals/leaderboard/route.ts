import { NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { referralLeaderboard, type ReferralLeaderboardEntry } from "@/lib/referrals"

export const dynamic = "force-dynamic"

/**
 * GET /api/referrals/leaderboard: the top 10 referrers (kids whose links sold
 * the most Satoshi Pets), shown by their pet only: its name, kind and worn
 * item, and the count. Same privacy as the game leaderboards: no ids, user
 * names, emails or balances.
 */
export async function GET(): Promise<NextResponse<{ success: boolean; leaderboard: ReferralLeaderboardEntry[]; error?: string }>> {
  try {
    const leaderboard = await referralLeaderboard(createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY }), 10)
    return NextResponse.json(
      { success: true, leaderboard },
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=60" } }
    )
  } catch (error) {
    console.error("[referrals] Leaderboard failed:", error)
    return NextResponse.json({ success: false, leaderboard: [], error: "Failed to fetch leaderboard data" }, { status: 500 })
  }
}
