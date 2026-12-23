import { NextResponse } from "next/server"
import { cookies } from "next/headers"
import { createServerSupabaseClient } from "@/lib/supabase"
import { createAdminClient } from "@/lib/payouts"
import { clearPairingCodeScanned, recordPairingCodeScanned, wasPairingCodeSeenRecently } from "@/lib/pet-sightings"
import { checkRateLimit } from "@/lib/rate-limiter"

export const dynamic = "force-dynamic"

/**
 * POST /api/device/scanned { code, open? } → { ok }
 * A signed-in grown-up has this pet's setup open (/pet/CODE): the pet swaps
 * its QR code for a rocking egg while they finish (lib/pet-sightings.ts).
 * The open setup sends this again every ~15 s to keep the egg up, and
 * { open: false } when it closes, so the pet goes back to its QR code.
 *
 * Only for a code a pet is showing right now. It toggles that cosmetic flag
 * and nothing else: it pairs nothing, and says nothing about the pet beyond
 * whether a pet is showing the code (as before).
 */
export async function POST(request: Request) {
  const cookieStore = await cookies()
  const supabase = createServerSupabaseClient({ cookieStore })
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ ok: false, error: "Not authenticated" }, { status: 401 })

  // One open sheet: a mark, ~4 refreshes a minute, a clear
  const limit = checkRateLimit(`pet-scanned:${user.id}`, { windowMs: 60_000, maxRequests: 10 })
  if (!limit.allowed) return NextResponse.json({ ok: false, error: "Too many requests" }, { status: 429 })

  const body = await request.json().catch(() => ({}))
  const code = typeof body?.code === "string" ? body.code.trim().toUpperCase() : ""
  if (!/^[A-Z0-9]{6}$/.test(code)) return NextResponse.json({ ok: false, error: "Invalid code" }, { status: 400 })
  const open = body?.open !== false

  const admin = createAdminClient()
  if (!(await wasPairingCodeSeenRecently(admin, code))) return NextResponse.json({ ok: false })
  if (open) await recordPairingCodeScanned(admin, code)
  else await clearPairingCodeScanned(admin, code)
  return NextResponse.json({ ok: true })
}
