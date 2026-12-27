import { NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { verifyTwilioSignature } from "@/lib/inbound/signatures"
import { handleInboundChore, userIdForPhone } from "@/lib/inbound/chores"
import { normalizeInboundPhone } from "@/lib/phone-verification"

export const dynamic = "force-dynamic"

/**
 * POST /api/inbound/sms: Twilio's incoming-message webhook (form-encoded).
 * A parent texts a job title and gets a menu of rewards; their 1-4 answer
 * posts it to their family with that reward (lib/inbound/chores.ts).
 *
 * SECURITY
 * - X-Twilio-Signature must be valid for TWILIO_AUTH_TOKEN over the public
 *   URL (TWILIO_INBOUND_SMS_URL if set, else this request's URL) and every
 *   POST param. Anything else is a 403 and is never read further.
 * - AccountSid must be ours (when TWILIO_ACCOUNT_SID is set).
 * - The sender is only ever matched by a verified number (parent_phones).
 * - MessageSid is claimed once: Twilio retries never post twice.
 * - Both texts (title and answer) pass every check above and the parent
 *   checks. An answer only claims the sender's own pending draft for this
 *   verified number, once; the amount comes from the digit's fixed map.
 * - The reply is TwiML to the number that texted, i.e. the verified number.
 */

const MAX_BODY_BYTES = 64 * 1024

const escapeXml = (s: string) =>
  s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c] as string)

function twiml(message: string | null): NextResponse {
  const body = message
    ? `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escapeXml(message)}</Message></Response>`
    : `<?xml version="1.0" encoding="UTF-8"?><Response></Response>`
  return new NextResponse(body, { status: 200, headers: { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" } })
}

/** The URL Twilio called, as it saw it (behind Vercel's proxy) */
function publicUrl(request: Request): string {
  const url = new URL(request.url)
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host")
  const proto = request.headers.get("x-forwarded-proto")
  if (host) url.host = host.split(",")[0].trim()
  if (proto) url.protocol = `${proto.split(",")[0].trim()}:`
  return url.toString()
}

export async function POST(request: Request) {
  const raw = await request.text()
  if (raw.length > MAX_BODY_BYTES) return new NextResponse(null, { status: 413 })
  const params: Record<string, string> = {}
  for (const [k, v] of new URLSearchParams(raw)) params[k] = v

  const ok = verifyTwilioSignature({
    authToken: process.env.TWILIO_AUTH_TOKEN,
    signature: request.headers.get("x-twilio-signature"),
    urls: [process.env.TWILIO_INBOUND_SMS_URL, publicUrl(request), request.url],
    params,
  })
  if (!ok) {
    console.warn("[Inbound SMS] Rejected: bad or missing signature")
    return new NextResponse(null, { status: 403 })
  }

  const accountSid = process.env.TWILIO_ACCOUNT_SID
  if (accountSid && params.AccountSid !== accountSid) {
    console.warn("[Inbound SMS] Rejected: wrong AccountSid")
    return new NextResponse(null, { status: 403 })
  }

  const messageSid = params.MessageSid || params.SmsSid || ""
  const from = normalizeInboundPhone(params.From)
  if (!messageSid || !from) return twiml(null)

  const db = createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY })
  try {
    const outcome = await handleInboundChore({
      db,
      channel: "sms",
      externalId: messageSid,
      sender: from,
      text: params.Body || "",
      findUserId: () => userIdForPhone(db, from),
    })
    console.log(`[Inbound SMS] ${messageSid}: ${outcome.status}`)
    return twiml(outcome.reply)
  } catch (error) {
    console.error("[Inbound SMS] Error:", error)
    // Twilio retries on 5xx; nothing was posted unless the claim was kept
    return new NextResponse(null, { status: 500 })
  }
}
