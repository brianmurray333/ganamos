/**
 * Adapter for Resend inbound (receiving) email. Server-only.
 *
 * Everything we assume about Resend's payloads lives in this file, so it can
 * be adjusted after a live test without touching the chore logic. Parsing is
 * defensive: unknown shapes yield nulls, and the route then refuses.
 *
 * ASSUMED (not verifiable from here; check against a real delivery):
 *
 * 1. Webhook: POST, Svix-signed (svix-id / svix-timestamp / svix-signature),
 *    JSON body
 *      { "type": "email.received", "created_at": "...",
 *        "data": { "email_id": "<uuid>", "from": "Name <a@b.com>",
 *                  "to": ["chores@..."], "cc": [], "subject": "...",
 *                  "message_id": "<...>", "attachments": [...] } }
 *    `data.id` is accepted in place of `data.email_id`. `from` may also be
 *    an object { email, name } or an array of either.
 * 2. The webhook may omit the body and headers. Then the full message is
 *    fetched with GET https://api.resend.com/emails/receiving/{email_id}
 *    (Authorization: Bearer RESEND_API_KEY), expected to return the same
 *    fields plus `text`, `html` and `headers` (an object of name -> value
 *    or value[], or an array of { name, value }). The response may also be
 *    wrapped as { data: {...} }. Override the URL with
 *    RESEND_RECEIVING_API_URL (a template containing {id}).
 * 3. Sender authentication: a structured `dmarc` field, if Resend sends one
 *    (a string or { result | status | verdict }, top level or inside an
 *    `authentication` / `auth` / `authentication_results` / `verdicts`
 *    object), decides on its own: pass or fail. Otherwise the
 *    `Authentication-Results` headers decide, but ONLY those whose
 *    authserv-id equals INBOUND_EMAIL_AUTHSERV_ID (any other could have been
 *    written by the sender): DMARC pass, or DKIM / SPF pass for a domain
 *    aligned with From. With no trustworthy result the message is refused:
 *    set INBOUND_EMAIL_AUTHSERV_ID to the id seen on a real delivery (mail
 *    received through Amazon SES carries "amazonses.com").
 */

export interface InboundEmail {
  id: string
  /** Lowercased bare address from From */
  from: string | null
  to: string[]
  subject: string
  text: string
  messageId: string | null
  headers: Record<string, string[]>
  /** Structured auth results straight from Resend, if it sent any */
  authFields: { spf?: string; dkim?: string; dmarc?: string } | null
}

export const RESEND_RECEIVED_EVENT = "email.received"

const obj = (v: unknown): Record<string, any> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : null)
const str = (v: unknown): string => (typeof v === "string" ? v : "")

/** "Name <a@b.com>" / "a@b.com" / { email } -> "a@b.com" (lowercased), or null */
export function extractAddress(v: unknown): string | null {
  if (Array.isArray(v)) return v.length === 1 ? extractAddress(v[0]) : null
  const o = obj(v)
  if (o) return extractAddress(o.email ?? o.address)
  const s = str(v).trim()
  if (!s || s.length > 512) return null
  const angle = s.match(/<([^<>\s]+@[^<>\s]+)>\s*$/)
  const addr = (angle ? angle[1] : s).trim().toLowerCase()
  // A display name holding a second address ("a@b.com" <x@y.com>) is fine: the angle part wins.
  if (!angle && /[\s<>,;]/.test(addr)) return null
  return /^[^\s@<>"(),;:]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(addr) ? addr : null
}

function addressList(v: unknown): string[] {
  const list = Array.isArray(v) ? v : v == null ? [] : [v]
  return list.map((x) => extractAddress(x)).filter((x): x is string => !!x)
}

export function normalizeHeaders(v: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  const add = (name: unknown, value: unknown) => {
    const n = str(name).trim().toLowerCase()
    if (!n) return
    const values = Array.isArray(value) ? value : [value]
    for (const val of values) if (typeof val === "string") (out[n] ||= []).push(val)
  }
  if (Array.isArray(v)) for (const h of v) add(obj(h)?.name ?? obj(h)?.key, obj(h)?.value)
  else if (obj(v)) for (const [k, val] of Object.entries(obj(v)!)) add(k, val)
  return out
}

function authValue(v: unknown): string | undefined {
  if (typeof v === "string") return v.trim().toLowerCase() || undefined
  const o = obj(v)
  if (o) return authValue(o.result ?? o.status ?? o.verdict)
  return undefined
}

function authFieldsFrom(d: Record<string, any>): InboundEmail["authFields"] {
  const holders = [d, obj(d.authentication), obj(d.auth), obj(d.authentication_results), obj(d.verdicts)].filter(Boolean) as Record<string, any>[]
  const out: { spf?: string; dkim?: string; dmarc?: string } = {}
  for (const h of holders) {
    out.spf ??= authValue(h.spf ?? h.spfVerdict)
    out.dkim ??= authValue(h.dkim ?? h.dkimVerdict)
    out.dmarc ??= authValue(h.dmarc ?? h.dmarcVerdict)
  }
  return out.spf || out.dkim || out.dmarc ? out : null
}

/** Pull what we can out of a webhook `data` or a fetched email (merged, first wins) */
export function emailFromPayload(...sources: unknown[]): InboundEmail | null {
  const ds = sources.map((s) => obj(obj(s)?.data) ?? obj(s)).filter(Boolean) as Record<string, any>[]
  if (!ds.length) return null
  const pick = (...keys: string[]) => {
    for (const d of ds) for (const k of keys) if (d[k] !== undefined && d[k] !== null && d[k] !== "") return d[k]
    return undefined
  }
  const id = str(pick("email_id", "id")).trim()
  if (!id) return null
  let headers: Record<string, string[]> = {}
  for (const d of ds) {
    const h = normalizeHeaders(d.headers)
    if (Object.keys(h).length) {
      headers = h
      break
    }
  }
  let authFields: InboundEmail["authFields"] = null
  for (const d of ds) authFields ??= authFieldsFrom(d)
  const text = str(pick("text", "plain", "body_text")) || htmlToText(str(pick("html", "body_html")))
  return {
    id,
    from: extractAddress(pick("from")),
    to: [...addressList(pick("to")), ...addressList(pick("cc"))],
    subject: str(pick("subject")),
    text,
    messageId: str(pick("message_id", "messageId")) || headers["message-id"]?.[0] || null,
    headers,
    authFields,
  }
}

/** Parse the webhook body: the event type and the email id, or null */
export function parseResendWebhook(body: unknown): { type: string; emailId: string | null; data: Record<string, any> | null } | null {
  const o = obj(body)
  if (!o) return null
  const data = obj(o.data)
  const emailId = str(data?.email_id ?? data?.id).trim() || null
  return { type: str(o.type), emailId, data }
}

export const hasBodyAndHeaders = (e: InboundEmail | null) => !!e && (!!e.text || !!e.subject) && Object.keys(e.headers).length > 0

export async function fetchReceivedEmail(
  emailId: string,
  opts: { apiKey?: string; fetchImpl?: typeof fetch; urlTemplate?: string } = {},
): Promise<Record<string, any> | null> {
  const apiKey = opts.apiKey ?? process.env.RESEND_API_KEY
  if (!apiKey || !/^[A-Za-z0-9_-]{1,100}$/.test(emailId)) return null
  const template = opts.urlTemplate ?? process.env.RESEND_RECEIVING_API_URL ?? "https://api.resend.com/emails/receiving/{id}"
  const url = template.replace("{id}", encodeURIComponent(emailId))
  const res = await (opts.fetchImpl ?? fetch)(url, { headers: { Authorization: `Bearer ${apiKey}` }, cache: "no-store" } as RequestInit)
  if (!res.ok) throw new Error(`Resend receiving API ${res.status}`)
  return obj(await res.json())
}

/* ------------------------------------------------------------------------ */
/* Sender authentication                                                     */
/* ------------------------------------------------------------------------ */

const domainOf = (addr: string) => addr.split("@")[1] || ""
/** Relaxed alignment: same domain or one is a subdomain of the other */
const aligned = (a: string, b: string) => !!a && !!b && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`))

interface AuthResult { method: string; result: string; props: Record<string, string> }

/** Results from one Authentication-Results header (RFC 8601), with its authserv-id */
export function parseAuthenticationResults(value: string): { authservId: string; results: AuthResult[] } {
  const clean = value.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim()
  const parts = clean.split(";").map((p) => p.trim()).filter(Boolean)
  const authservId = (parts.shift() || "").split(" ")[0].toLowerCase()
  const results: AuthResult[] = []
  for (const part of parts) {
    const tokens = part.split(" ")
    const m = tokens[0]?.match(/^([a-z0-9_-]+)=([a-z0-9_-]+)$/i)
    if (!m) continue
    const props: Record<string, string> = {}
    for (const t of tokens.slice(1)) {
      const kv = t.match(/^([a-z0-9_.-]+)=(.+)$/i)
      if (kv) props[kv[1].toLowerCase()] = kv[2].replace(/^"|"$/g, "").toLowerCase()
    }
    results.push({ method: m[1].toLowerCase(), result: m[2].toLowerCase(), props })
  }
  return { authservId, results }
}

export type AuthVerdict = "pass" | "fail" | "none"

/**
 * Did the From domain authenticate? pass: DMARC passed, or DKIM / SPF passed
 * for a domain aligned with From. fail: results exist but none of those (or
 * DMARC failed). none: no trustworthy results at all.
 */
export function senderAuthVerdict(email: InboundEmail, trustedAuthservId: string | undefined = process.env.INBOUND_EMAIL_AUTHSERV_ID): AuthVerdict {
  const fromDomain = email.from ? domainOf(email.from) : ""
  // Structured fields don't say WHICH domain passed SPF / DKIM (it could be
  // the sender's own, not the From domain), so only DMARC decides from them
  const structured = email.authFields
  if (structured?.dmarc === "fail") return "fail"
  if (structured?.dmarc === "pass") return "pass"
  const otherwise: AuthVerdict = structured ? "fail" : "none"

  const trusted = (trustedAuthservId || "").trim().toLowerCase()
  if (!trusted) return otherwise
  const results = (email.headers["authentication-results"] || [])
    .map(parseAuthenticationResults)
    .filter((h) => h.authservId === trusted)
    .flatMap((h) => h.results)
  if (!results.length) return otherwise
  if (results.some((r) => r.method === "dmarc" && r.result === "fail")) return "fail"
  if (results.some((r) => r.method === "dmarc" && r.result === "pass")) return "pass"
  const dkimOk = results.some((r) => r.method === "dkim" && r.result === "pass" && aligned(r.props["header.d"] || r.props["header.i"]?.split("@").pop() || "", fromDomain))
  const spfOk = results.some((r) => r.method === "spf" && r.result === "pass" && aligned(domainOf(r.props["smtp.mailfrom"] || "") || r.props["smtp.mailfrom"] || "", fromDomain))
  return dkimOk || spfOk ? "pass" : "fail"
}

/** Auto-replies, bounces and list mail: never chores, never answered */
export function isAutoGenerated(email: InboundEmail, ownAddresses: string[] = []): boolean {
  const h = email.headers
  const first = (n: string) => (h[n]?.[0] || "").trim().toLowerCase()
  if (first("auto-submitted") && first("auto-submitted") !== "no") return true
  if (["bulk", "junk", "list", "auto_reply"].includes(first("precedence"))) return true
  if (h["list-id"] || h["list-unsubscribe"] || h["x-autoreply"] || h["x-autorespond"] || h["x-auto-response-suppress"]) return true
  const from = email.from || ""
  if (!from || /^(mailer-daemon|postmaster|no-?reply|bounce[s]?)@/.test(from)) return true
  return ownAddresses.map((a) => a.toLowerCase()).includes(from) || from.endsWith("@ganamos.earth") || from.endsWith("@ganamos.app")
}

/* ------------------------------------------------------------------------ */
/* The chore text                                                            */
/* ------------------------------------------------------------------------ */

export function htmlToText(html: string): string {
  if (!html) return ""
  return html
    .slice(0, 100_000)
    .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
}

/** The new part of a body: up to the signature, quoted reply or "Sent from my phone" */
export function stripReplyAndSignature(text: string): string {
  const out: string[] = []
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const t = line.trim()
    if (/^--\s*$/.test(t) || /^_{5,}$/.test(t)) break
    if (/^sent from my /i.test(t) || /^get outlook for /i.test(t)) break
    if (/^on .{0,200} wrote:$/i.test(t) || /^-{2,}\s*original message\s*-{2,}$/i.test(t)) break
    if (/^(from|de|von):\s/i.test(t) && out.length) break
    if (t.startsWith(">")) continue
    out.push(line)
  }
  return out.join("\n").trim()
}

const stripSubjectPrefixes = (s: string) => s.replace(/^\s*((re|fw|fwd|aw|tr)\s*:\s*)+/i, "").trim()

/**
 * The chore: the subject, plus the body's new text when it fits within
 * `max` (a long signature or disclaimer then just drops off). No subject:
 * the body alone.
 */
export function choreTextFromEmail(email: Pick<InboundEmail, "subject" | "text">, max: number): string {
  const subject = stripSubjectPrefixes(email.subject || "").replace(/\s+/g, " ")
  const body = stripReplyAndSignature(email.text || "")
  if (!subject) return body
  if (!body || body.toLowerCase() === subject.toLowerCase()) return subject
  const both = `${subject}\n${body}`
  return both.length <= max ? both : subject
}
