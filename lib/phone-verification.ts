/**
 * Server-only: prove a parent owns a phone number, so texted chores can be
 * matched to their account (app/api/inbound/sms). NOT a "use server" module.
 *
 * - The user is always the signed-in caller (the API passes the session
 *   user's id); a managed kid account can't add a number.
 * - A 6-digit code (crypto random) is texted through the existing Twilio
 *   sender. Only a hash is stored; it expires in 10 minutes and allows 5
 *   tries. Each try first wins a compare-and-set on the attempt counter, so
 *   parallel guesses can't exceed the 5.
 * - Sends are limited per user (3 an hour, 6 a day) and per number (5 a day,
 *   whoever asks), so nobody can use this to text a stranger over and over.
 *   Only numbers with an allowed country prefix (default +1) are accepted,
 *   against SMS pumping to premium international numbers.
 * - Confirming moves the number to the caller: possession is the proof, and
 *   numbers get recycled. Whoever had it before stops matching.
 * - parent_phones / phone_verifications are server-only tables.
 */
import { createHash, randomInt, randomUUID, timingSafeEqual } from "crypto"
import { isManagedKidEmail } from "@/lib/remove-kid"
import { isActiveProfileStatus } from "@/lib/connected-account-access"

type Db = any

export const CODE_TTL_MS = 10 * 60 * 1000
export const MAX_CODE_ATTEMPTS = 5
export const SENDS_PER_USER_HOUR = 3
export const SENDS_PER_USER_DAY = 6
export const SENDS_PER_PHONE_DAY = 5
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

const E164 = /^\+[1-9]\d{7,14}$/

export function allowedPhonePrefixes(): string[] {
  const raw = process.env.PHONE_VERIFY_ALLOWED_PREFIXES
  const list = (raw ?? "+1")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => /^\+\d{1,4}$/.test(p))
  return list.length ? list : ["+1"]
}

/**
 * A phone number as E.164, or null. Bare 10-digit numbers (and 11 starting
 * with 1) are taken as North American. Must start with an allowed prefix.
 */
export function normalizePhone(input: unknown, prefixes: string[] = allowedPhonePrefixes()): string | null {
  if (typeof input !== "string" || input.length > 32) return null
  const trimmed = input.trim()
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) return null
  const digits = trimmed.replace(/\D/g, "")
  let e164: string
  if (trimmed.startsWith("+")) e164 = `+${digits}`
  else if (digits.length === 10) e164 = `+1${digits}`
  else if (digits.length === 11 && digits.startsWith("1")) e164 = `+${digits}`
  else return null
  if (!E164.test(e164)) return null
  if (!prefixes.some((p) => e164.startsWith(p))) return null
  return e164
}

/** Twilio's From, as E.164 (no default country, no prefix filter: it's an exact match key) */
export function normalizeInboundPhone(input: unknown): string | null {
  if (typeof input !== "string") return null
  const v = input.trim()
  return E164.test(v) ? v : null
}

function codeHash(rowId: string, userId: string, phone: string, code: string): string {
  const pepper = process.env.PHONE_CODE_PEPPER || ""
  return createHash("sha256").update(`${pepper}:${rowId}:${userId}:${phone}:${code}`).digest("hex")
}

function sameHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, "hex")
  const bb = Buffer.from(b, "hex")
  return ab.length === bb.length && ab.length > 0 && timingSafeEqual(ab, bb)
}

/** May this signed-in user hold a chore phone? Active, and not a managed kid account. */
export async function canHavePhone(db: Db, userId: string): Promise<boolean> {
  const { data: profile, error } = await db.from("profiles").select("id, email, status").eq("id", userId).maybeSingle()
  if (error || !profile) return false
  if (!isActiveProfileStatus(profile.status) || isManagedKidEmail(profile.email)) return false
  // A kid: someone created their account (direct link, via_family null)
  const { data: links, error: linkError } = await db
    .from("connected_accounts")
    .select("id")
    .eq("connected_user_id", userId)
    .is("via_family", null)
    .limit(1)
  if (linkError) return false
  return (links || []).length === 0
}

export async function getVerifiedPhone(db: Db, userId: string): Promise<{ phone: string; verifiedAt: string } | null> {
  const { data } = await db.from("parent_phones").select("phone_e164, verified_at").eq("user_id", userId).maybeSingle()
  return data?.phone_e164 ? { phone: data.phone_e164, verifiedAt: data.verified_at } : null
}

export type PhoneResult = { ok: true; alreadyVerified?: boolean } | { ok: false; status: number; error: string }

async function countSince(db: Db, column: string, value: string, sinceMs: number, now: number): Promise<number | null> {
  const { data, error } = await db
    .from("phone_verifications")
    .select("id, created_at")
    .eq(column, value)
    .gte("created_at", new Date(now - sinceMs).toISOString())
  if (error) return null
  return (data || []).length
}

export async function startPhoneVerification(
  db: Db,
  userId: string,
  rawPhone: unknown,
  deps: { send: (to: string, body: string) => Promise<{ success: boolean }>; now?: number },
): Promise<PhoneResult> {
  const now = deps.now ?? Date.now()
  const phone = normalizePhone(rawPhone)
  if (!phone) return { ok: false, status: 400, error: "Enter a US or Canadian mobile number." }
  if (!(await canHavePhone(db, userId))) return { ok: false, status: 403, error: "This account can't add a phone number." }

  const current = await getVerifiedPhone(db, userId)
  if (current?.phone === phone) return { ok: true, alreadyVerified: true }

  const [userHour, userDay, phoneDay] = await Promise.all([
    countSince(db, "user_id", userId, HOUR, now),
    countSince(db, "user_id", userId, DAY, now),
    countSince(db, "phone_e164", phone, DAY, now),
  ])
  if (userHour === null || userDay === null || phoneDay === null) {
    return { ok: false, status: 500, error: "Couldn't send a code. Try again." }
  }
  if (userHour >= SENDS_PER_USER_HOUR || userDay >= SENDS_PER_USER_DAY || phoneDay >= SENDS_PER_PHONE_DAY) {
    return { ok: false, status: 429, error: "Too many codes requested. Try again later." }
  }

  const id = randomUUID()
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0")
  const { error: insertError } = await db.from("phone_verifications").insert({
    id,
    user_id: userId,
    phone_e164: phone,
    code_hash: codeHash(id, userId, phone, code),
    attempts: 0,
    expires_at: new Date(now + CODE_TTL_MS).toISOString(),
    created_at: new Date(now).toISOString(),
  })
  if (insertError) return { ok: false, status: 500, error: "Couldn't send a code. Try again." }

  const sent = await deps.send(phone, `Your Ganamos code is ${code}. It expires in 10 minutes. Don't share it.`)
  if (!sent.success) return { ok: false, status: 502, error: "Couldn't text that number. Check it and try again." }
  return { ok: true }
}

export async function confirmPhoneVerification(db: Db, userId: string, rawCode: unknown, opts: { now?: number } = {}): Promise<PhoneResult> {
  const now = opts.now ?? Date.now()
  const code = typeof rawCode === "string" ? rawCode.trim() : ""
  if (!/^\d{6}$/.test(code)) return { ok: false, status: 400, error: "Enter the 6-digit code." }
  if (!(await canHavePhone(db, userId))) return { ok: false, status: 403, error: "This account can't add a phone number." }

  const { data: rows, error } = await db
    .from("phone_verifications")
    .select("id, user_id, phone_e164, code_hash, attempts, expires_at, consumed_at, created_at")
    .eq("user_id", userId)
    .is("consumed_at", null)
    .gte("created_at", new Date(now - DAY).toISOString())
  if (error) return { ok: false, status: 500, error: "Couldn't check the code. Try again." }
  const latest = ((rows || []) as any[]).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0]
  if (!latest || new Date(latest.expires_at).getTime() <= now) {
    return { ok: false, status: 400, error: "That code has expired. Request a new one." }
  }
  if (latest.attempts >= MAX_CODE_ATTEMPTS) {
    return { ok: false, status: 429, error: "Too many tries. Request a new code." }
  }

  // Count the try before checking it; losing the race counts as a wrong try
  const { data: bumped } = await db
    .from("phone_verifications")
    .update({ attempts: latest.attempts + 1 })
    .eq("id", latest.id)
    .eq("attempts", latest.attempts)
    .is("consumed_at", null)
    .select("id")
  if (!bumped || bumped.length !== 1) return { ok: false, status: 409, error: "Try again." }

  if (!sameHex(codeHash(latest.id, userId, latest.phone_e164, code), latest.code_hash)) {
    const left = MAX_CODE_ATTEMPTS - (latest.attempts + 1)
    return { ok: false, status: 400, error: left > 0 ? "That code isn't right." : "Too many tries. Request a new code." }
  }

  const { data: consumed } = await db
    .from("phone_verifications")
    .update({ consumed_at: new Date(now).toISOString() })
    .eq("id", latest.id)
    .is("consumed_at", null)
    .select("id")
  if (!consumed || consumed.length !== 1) return { ok: false, status: 409, error: "Try again." }

  // The number moves to whoever just proved they have it
  const { error: freeError } = await db.from("parent_phones").delete().eq("phone_e164", latest.phone_e164).neq("user_id", userId)
  if (freeError) return { ok: false, status: 500, error: "Couldn't save the number. Try again." }
  const { error: saveError } = await db
    .from("parent_phones")
    .upsert({ user_id: userId, phone_e164: latest.phone_e164, verified_at: new Date(now).toISOString() }, { onConflict: "user_id" })
  if (saveError) return { ok: false, status: 500, error: "Couldn't save the number. Try again." }
  return { ok: true }
}

export async function removeVerifiedPhone(db: Db, userId: string): Promise<boolean> {
  const { error } = await db.from("parent_phones").delete().eq("user_id", userId)
  return !error
}
