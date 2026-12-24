import { NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { checkRateLimit } from "@/lib/rate-limiter"
import { EMAIL_BASE_URL, EMAIL_GREEN, escapeHtml } from "@/lib/email-layout"
import { setWeeklyDigestByToken, weeklyDigestSettingByToken } from "@/lib/weekly-digest"

export const dynamic = "force-dynamic"
export const revalidate = 0

/**
 * "Turn it off" in the weekly family digest: /api/email/weekly-digest/unsubscribe?t=<token>
 *
 * The token is the parent's own (email_preferences.unsubscribe_token); it
 * turns off this digest only, nothing else. GET shows a page with a button
 * (link checkers in mail apps open links, so a GET changes nothing); the
 * button POSTs. A POST with List-Unsubscribe=One-Click (RFC 8058) also turns
 * it off. The page can turn it back on.
 */

function page(title: string, message: string, form?: { token: string; on: boolean; label: string }, status = 200) {
  const button = form
    ? `<form method="post" action="/api/email/weekly-digest/unsubscribe?t=${encodeURIComponent(form.token)}">
         <input type="hidden" name="on" value="${form.on ? "1" : "0"}">
         <button type="submit" style="margin-top:8px;padding:12px 24px;font-size:16px;font-weight:700;color:#fff;background:${EMAIL_GREEN};border:0;border-radius:10px;cursor:pointer;">${escapeHtml(form.label)}</button>
       </form>`
    : ""
  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title></head>
<body style="margin:0;background:#f3f4f6;font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;">
  <div style="max-width:480px;margin:48px auto;padding:32px;background:#fff;border-radius:14px;text-align:center;">
    <h1 style="margin:0 0 12px;font-size:24px;color:#111827;">${escapeHtml(title)}</h1>
    <p style="margin:0 0 16px;font-size:16px;line-height:1.5;color:#374151;">${escapeHtml(message)}</p>
    ${button}
    <p style="margin:24px 0 0;font-size:14px;"><a href="${EMAIL_BASE_URL}" style="color:${EMAIL_GREEN};text-decoration:none;">Go to Ganamos</a></p>
  </div>
</body></html>`
  return new NextResponse(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } })
}

const unknownLink = () => page("Link not found", "This link doesn't work anymore.", undefined, 404)

function limited(request: NextRequest) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown"
  return !checkRateLimit(`weekly-digest-unsub-${ip}`, { maxRequests: 30, windowMs: 60_000 }).allowed
}

export async function GET(request: NextRequest) {
  if (limited(request)) return page("Slow down a moment", "Try again in a minute.", undefined, 429)
  const token = request.nextUrl.searchParams.get("t")
  try {
    const on = await weeklyDigestSettingByToken(createServerSupabaseClient(), token)
    if (on === null) return unknownLink()
    return on
      ? page("Turn off the weekly digest?", "You'll stop getting the Sunday email about your family's week. Other emails don't change.", {
          token: token!,
          on: false,
          label: "Turn it off",
        })
      : page("The weekly digest is off", "You won't get the Sunday email about your family's week.", { token: token!, on: true, label: "Turn it back on" })
  } catch (error) {
    console.error("[weekly-digest] Unsubscribe page failed:", error)
    return page("Something went wrong", "Please try again later.", undefined, 500)
  }
}

export async function POST(request: NextRequest) {
  if (limited(request)) return page("Slow down a moment", "Try again in a minute.", undefined, 429)
  const token = request.nextUrl.searchParams.get("t")
  // A form post says on=1 to turn it back on; anything else (including a
  // one-click unsubscribe) turns it off
  const form = await request.formData().catch(() => null)
  const on = form?.get("on") === "1"
  try {
    const ok = await setWeeklyDigestByToken(createServerSupabaseClient(), token, on)
    if (!ok) return unknownLink()
    return on
      ? page("The weekly digest is on", "You'll get the Sunday email about your family's week again.", { token: token!, on: false, label: "Turn it off" })
      : page("The weekly digest is off", "You won't get the Sunday email about your family's week.", { token: token!, on: true, label: "Turn it back on" })
  } catch (error) {
    console.error("[weekly-digest] Unsubscribe failed:", error)
    return page("Something went wrong", "Please try again later.", undefined, 500)
  }
}
