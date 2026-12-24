/**
 * Share links for private (family / group / assigned) posts, so a link
 * preview can show the job instead of the generic card.
 *
 * Public link previews (lib/post-preview.ts) stay generic for private posts:
 * anyone who has a bare /post/<id> URL learns nothing. A link we send to the
 * poster themselves (the texted-chore confirmation) carries
 * ?p=<token>, an HMAC of the post id under a server secret. With a valid
 * token the preview shows ONLY the job's title and reward with Ganamos
 * branding: no photo, place, family or group name, kid, or poster. That is
 * no more than the confirmation text already says.
 *
 * Web Crypto only (no Node APIs): the OG image route runs on the edge.
 * Secret: POST_PREVIEW_SECRET, else SUPABASE_SECRET_API_KEY. Without either,
 * no tokens are issued or accepted. No imports: the middleware uses this too.
 * The token-holder's preview data is getSharedPostPreview (lib/post-preview.ts).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TOKEN = /^[A-Za-z0-9_-]{22}$/

/** Canonical host for links in texts and emails */
export const SHARE_BASE_URL = "https://www.ganamos.earth"
/** Request header the middleware copies ?p= into, for the post layout's metadata */
export const PREVIEW_TOKEN_HEADER = "x-ganamos-preview-token"

function secret(): string | null {
  return process.env.POST_PREVIEW_SECRET || process.env.SUPABASE_SECRET_API_KEY || null
}

const b64url = (bytes: Uint8Array) => {
  let s = ""
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

/** 128-bit HMAC-SHA256 of the post id, base64url (22 chars), or null without a secret */
export async function postPreviewToken(postId: string): Promise<string | null> {
  const key = secret()
  if (!key || !UUID.test(postId)) return null
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`post-preview:v1:${postId.toLowerCase()}`)))
  return b64url(sig.slice(0, 16))
}

export async function verifyPostPreviewToken(postId: string, token: string | null | undefined): Promise<boolean> {
  if (!token || !TOKEN.test(token)) return false
  const expected = await postPreviewToken(postId)
  if (!expected || expected.length !== token.length) return false
  let diff = 0
  for (let i = 0; i < token.length; i++) diff |= token.charCodeAt(i) ^ expected.charCodeAt(i)
  return diff === 0
}

/** https://www.ganamos.earth/post/<id>?p=<token> (or the bare URL without a secret) */
export async function postShareUrl(postId: string): Promise<string> {
  const token = await postPreviewToken(postId)
  return `${SHARE_BASE_URL}/post/${postId}${token ? `?p=${token}` : ""}`
}
