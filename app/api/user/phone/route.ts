import { NextResponse } from "next/server"
import { authenticatedRequestClient } from "@/lib/request-auth"
import { createServerSupabaseClient } from "@/lib/supabase"
import { checkRateLimit } from "@/lib/rate-limiter"
import { sendSms } from "@/lib/sms-alerts"
import {
  canHavePhone,
  confirmPhoneVerification,
  getVerifiedPhone,
  removeVerifiedPhone,
  startPhoneVerification,
} from "@/lib/phone-verification"

export const dynamic = "force-dynamic"
export const revalidate = 0

/**
 * The signed-in parent's phone for texting in chores (lib/phone-verification.ts).
 *
 * GET                                → { eligible, phone, verifiedAt, textNumber, choresEmail }
 * POST { action: "start", phone }    → texts a 6-digit code
 * POST { action: "confirm", code }   → saves the number once the code matches
 * DELETE                             → removes the number
 *
 * SECURITY: always the signed-in user (never an id from the body); managed
 * kid accounts can't add one; send / try limits live in the library (in the
 * database), plus a per-user in-memory limit on calls here.
 */

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } })
const admin = () => createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY })

async function signedIn(request: Request): Promise<string | null> {
  const { user, error } = await authenticatedRequestClient(request)
  return !error && user?.id ? user.id : null
}

export async function GET(request: Request) {
  const userId = await signedIn(request)
  if (!userId) return json({ error: "Not authenticated" }, 401)
  const db = admin()
  const [eligible, current] = await Promise.all([canHavePhone(db, userId), getVerifiedPhone(db, userId)])
  return json({
    eligible,
    phone: current?.phone ?? null,
    verifiedAt: current?.verifiedAt ?? null,
    textNumber: process.env.TWILIO_FROM_NUMBER || null,
    choresEmail: process.env.INBOUND_CHORES_EMAIL || null,
  })
}

export async function POST(request: Request) {
  const userId = await signedIn(request)
  if (!userId) return json({ error: "Not authenticated" }, 401)
  if (!checkRateLimit(`user-phone:${userId}`, { maxRequests: 10, windowMs: 10 * 60 * 1000 }).allowed) {
    return json({ error: "Too many requests. Try again later." }, 429)
  }
  let body: any
  try {
    body = await request.json()
  } catch {
    return json({ error: "Invalid request" }, 400)
  }
  const db = admin()
  const result =
    body?.action === "start"
      ? await startPhoneVerification(db, userId, body.phone, { send: sendSms })
      : body?.action === "confirm"
        ? await confirmPhoneVerification(db, userId, body.code)
        : ({ ok: false, status: 400, error: "Invalid request" } as const)
  if (!result.ok) return json({ error: result.error }, result.status)
  const current = await getVerifiedPhone(db, userId)
  return json({ ok: true, alreadyVerified: !!result.alreadyVerified, phone: current?.phone ?? null })
}

export async function DELETE(request: Request) {
  const userId = await signedIn(request)
  if (!userId) return json({ error: "Not authenticated" }, 401)
  if (!(await removeVerifiedPhone(admin(), userId))) return json({ error: "Couldn't remove it. Try again." }, 500)
  return json({ ok: true })
}
