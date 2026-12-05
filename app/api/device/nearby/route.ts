import { NextResponse } from "next/server"
import { cookies } from "next/headers"
import { createServerSupabaseClient } from "@/lib/supabase"
import { createAdminClient } from "@/lib/payouts"
import { clientIp, isPetWaitingNear } from "@/lib/pet-sightings"
import { checkRateLimit } from "@/lib/rate-limiter"

export const dynamic = "force-dynamic"
export const revalidate = 0

/**
 * GET /api/device/nearby → { waiting: boolean }
 * Whether an unpaired pet has called in recently from the caller's own
 * network (lib/pet-sightings.ts). Signed-in users only; a hint for the
 * Connect Pet sheet, never a pairing.
 */
export async function GET(request: Request) {
  const cookieStore = await cookies()
  const supabase = createServerSupabaseClient({ cookieStore })
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ waiting: false, error: "Not authenticated" }, { status: 401 })
  }

  // The sheet polls every few seconds while open
  const limit = checkRateLimit(`nearby:${user.id}`, { windowMs: 60_000, maxRequests: 40 })
  if (!limit.allowed) {
    return NextResponse.json({ waiting: false, error: "Too many requests" }, { status: 429 })
  }

  const waiting = await isPetWaitingNear(createAdminClient(), clientIp(request.headers))
  return NextResponse.json({ waiting }, { headers: { "Cache-Control": "no-store" } })
}
