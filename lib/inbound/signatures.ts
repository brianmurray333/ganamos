/**
 * Webhook signature checks for inbound chores. Server-only, no SDKs.
 *
 * Twilio: X-Twilio-Signature = base64(HMAC-SHA1(auth token, URL + each POST
 * param name and value, sorted by name)). The URL is exactly the one Twilio
 * was configured to call (scheme, host, path and query).
 *
 * Svix (what Resend signs its webhooks with): svix-signature holds one or
 * more "v1,<base64 HMAC-SHA256>" entries, separated by spaces, over
 * "<svix-id>.<svix-timestamp>.<raw body>", keyed with the base64 part of the
 * "whsec_..." signing secret. The timestamp must be within 5 minutes.
 */
import { createHmac, timingSafeEqual } from "crypto"

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}

export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key], url)
  return createHmac("sha1", authToken).update(Buffer.from(data, "utf-8")).digest("base64")
}

/**
 * True only when the signature matches one of the candidate URLs. Missing
 * token, signature or URL is always false (fail closed).
 */
export function verifyTwilioSignature(opts: {
  authToken: string | undefined
  signature: string | null | undefined
  urls: Array<string | null | undefined>
  params: Record<string, string>
}): boolean {
  const { authToken, signature, params } = opts
  if (!authToken || !signature) return false
  const urls = [...new Set(opts.urls.filter((u): u is string => !!u))]
  return urls.some((url) => safeEqual(twilioSignature(authToken, url, params), signature))
}

export const SVIX_TOLERANCE_SECONDS = 5 * 60

export function svixSignature(secret: string, id: string, timestamp: string, body: string): string | null {
  const key = secret.startsWith("whsec_") ? secret.slice(6) : secret
  let keyBytes: Buffer
  try {
    keyBytes = Buffer.from(key, "base64")
  } catch {
    return null
  }
  if (!keyBytes.length) return null
  return createHmac("sha256", keyBytes).update(`${id}.${timestamp}.${body}`).digest("base64")
}

export function verifySvixSignature(opts: {
  secret: string | undefined
  id: string | null | undefined
  timestamp: string | null | undefined
  signature: string | null | undefined
  body: string
  nowSeconds?: number
}): boolean {
  const { secret, id, timestamp, signature, body } = opts
  if (!secret || !id || !timestamp || !signature) return false
  if (!/^\d{1,12}$/.test(timestamp)) return false
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000)
  if (Math.abs(now - Number(timestamp)) > SVIX_TOLERANCE_SECONDS) return false
  const expected = svixSignature(secret, id, timestamp, body)
  if (!expected) return false
  return signature
    .split(" ")
    .map((s) => s.trim())
    .filter(Boolean)
    .some((entry) => {
      const [version, sig] = entry.split(",", 2)
      return version === "v1" && !!sig && safeEqual(sig, expected)
    })
}
