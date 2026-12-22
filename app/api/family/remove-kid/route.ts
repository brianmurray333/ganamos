import { NextResponse } from "next/server"
import { cookies } from "next/headers"
import { createRouteHandlerClient } from "@supabase/auth-helpers-nextjs"
import { createAdminClient } from "@/lib/payouts"
import { isUuid, previewKidRemoval, removeKidAccount } from "@/lib/remove-kid"
import { checkRateLimit } from "@/lib/rate-limiter"

export const dynamic = "force-dynamic"

/**
 * A parent removes a kid, which deletes the kid's account (lib/remove-kid.ts).
 *
 * GET ?kidId=…  → what it would do, for the confirmation: the kid's sats that
 *                 go to you, their open jobs (refunded to whoever posted
 *                 them), their pet, and anything stopping it right now
 * POST {kidId}  → do it
 *
 * Only a parent of the kid can do either (checked in lib/remove-kid.ts and in
 * the database function).
 */
async function signedIn() {
  const supabase = createRouteHandlerClient({ cookies })
  const {
    data: { user },
  } = await supabase.auth.getUser()
  return user
}

export async function GET(request: Request) {
  const user = await signedIn()
  if (!user) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
  const limit = checkRateLimit(`remove-kid-preview:${user.id}`, { windowMs: 60_000, maxRequests: 30 })
  if (!limit.allowed) return NextResponse.json({ success: false, error: "Too many requests" }, { status: 429 })
  const kidId = new URL(request.url).searchParams.get("kidId")
  if (!isUuid(kidId)) return NextResponse.json({ success: false, error: "Invalid request" }, { status: 400 })

  const preview = await previewKidRemoval(createAdminClient(), user.id, kidId)
  if (!preview) return NextResponse.json({ success: false, error: "Only a parent of this kid can remove them" }, { status: 403 })
  return NextResponse.json({ success: true, preview })
}

export async function POST(request: Request) {
  const user = await signedIn()
  if (!user) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
  const limit = checkRateLimit(`remove-kid:${user.id}`, { windowMs: 60_000, maxRequests: 10 })
  if (!limit.allowed) return NextResponse.json({ success: false, error: "Too many requests" }, { status: 429 })

  const body = await request.json().catch(() => null)
  const kidId = body?.kidId
  if (!isUuid(kidId)) return NextResponse.json({ success: false, error: "Invalid request" }, { status: 400 })

  const result = await removeKidAccount(createAdminClient(), user.id, kidId)
  if (!result.ok) return NextResponse.json({ success: false, code: result.code, error: result.error }, { status: result.status })
  return NextResponse.json({
    success: true,
    moved: result.moved,
    refundedJobs: result.refundedJobs,
    repeat: result.repeat,
    kidName: result.kidName,
  })
}
