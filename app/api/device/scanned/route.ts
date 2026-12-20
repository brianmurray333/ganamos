import { NextResponse } from "next/server"
import { cookies } from "next/headers"
import { createServerSupabaseClient } from "@/lib/supabase"
import { createAdminClient } from "@/lib/payouts"
import { recordPairingCodeScanned, wasPairingCodeSeenRecently } from "@/lib/pet-sightings"
import { checkRateLimit } from "@/lib/rate-limiter"

export const dynamic = "force-dynamic"

/**
 * POST /api/device/scanned { code } → { ok }
 * The pet's QR link (/pet/CODE) was opened by a signed-in grown-up: the pet
 * swaps its QR code for a rocking egg while they finish setup
 * (lib/pet-sightings.ts). Only for a code a pet is showing right now. It
 * pairs nothing and changes nothing else.
 */
export async function POST(request: Request) {
  const cookieStore = await cookies()
  const supabase = createServerSupabaseClient({ cookieStore })
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ ok: false, error: "Not authenticated" }, { status: 401 })

  const limit = checkRateLimit(`pet-scanned:${user.id}`, { windowMs: 60_000, maxRequests: 10 })
  if (!limit.allowed) return NextResponse.json({ ok: false, error: "Too many requests" }, { status: 429 })

  const body = await request.json().catch(() => ({}))
  const code = typeof body?.code === "string" ? body.code.trim().toUpperCase() : ""
  if (!/^[A-Z0-9]{6}$/.test(code)) return NextResponse.json({ ok: false, error: "Invalid code" }, { status: 400 })

  const admin = createAdminClient()
  if (!(await wasPairingCodeSeenRecently(admin, code))) return NextResponse.json({ ok: false })
  await recordPairingCodeScanned(admin, code)
  return NextResponse.json({ ok: true })
}
