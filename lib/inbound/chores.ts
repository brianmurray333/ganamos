/**
 * Server-only: a chore a parent texted or emailed, posted to their family.
 * NOT a "use server" module. Used by app/api/inbound/sms and /email after
 * they have verified the provider's webhook signature.
 *
 * Order of checks (each outcome is recorded once in inbound_chore_messages):
 *  1. Claim the provider's message id (UNIQUE): a retry or a second delivery
 *     of the same message is a duplicate and does nothing at all.
 *  2. Channel prechecks the route decided (email authentication failed,
 *     auto-reply, wrong address, carrier keyword): no reply.
 *  3. Who sent it: ONLY a verified phone (parent_phones) or a parent's
 *     confirmed login email. Unknown senders learn nothing: SMS gets one
 *     generic line a day per number, email gets no reply (no backscatter to
 *     forged addresses).
 *  4. A parent: active, not a managed kid (@ganamos.app, or an account
 *     someone created), an approved admin of exactly one family.
 *  5. Length (500) and the per-parent limits (10 an hour, 30 a day).
 *  6. Email: post through createFundedPost (create_post_atomic: balance
 *     lock, pending withdrawals, live-post and reward caps, ledger), the
 *     default reward from the cached BTC price. Insufficient balance is a
 *     rejection.
 *
 * SMS asks first (steps 1-4 gate both texts):
 *  a. A title: nothing is posted or reserved. A draft is saved (one per
 *     parent, a new title replaces it; bound to the verified number; 30
 *     minutes) and the reply is a menu of four rewards. Drafts count against
 *     the limits in step 5.
 *  b. "1".."4" (or "1)"): the parent's own draft for this number is claimed
 *     with one conditional UPDATE (unclaimed and unexpired), so it is used at
 *     most once even if two replies race, then posted as in step 6 with the
 *     reward for that digit from REWARD_CHOICES. The amount never comes from
 *     the text. The draft's post id is fixed when it is made, so a second
 *     post for one draft is impossible anyway (posts.id). Refused for balance:
 *     the claim is released and the draft works again until it expires
 *     (top up, reply again), up to MAX_DRAFT_ATTEMPTS refusals. Any other
 *     outcome uses the draft up. No usable draft: "That request expired."
 *
 * Replies always go to the verified address (the parent's number or their
 * account email), never to a From / Reply-To the message claims.
 */
import { randomUUID } from "crypto"
import { defaultJobRewardSats } from "@/lib/job-reward"
import { createFundedPost } from "@/lib/post-create"
import { postShareUrl, SHARE_BASE_URL } from "@/lib/post-share-link"
import { isManagedKidEmail } from "@/lib/remove-kid"
import { isActiveProfileStatus } from "@/lib/connected-account-access"

type Db = any

export type Channel = "sms" | "email"
export type InboundStatus =
  | "received"
  | "posted"
  | "insufficient_balance"
  | "rate_limited"
  | "unknown_sender"
  | "not_parent"
  | "auth_failed"
  | "too_long"
  | "empty"
  | "ignored"
  | "failed"
  | "drafted"
  | "expired"

export const MAX_CHORE_CHARS = 500
export const MAX_TITLE_CHARS = 50
export const CHORES_PER_HOUR = 10
export const CHORES_PER_DAY = 30
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
/** A cached price older than this isn't used (the fallback reward is) */
const MAX_PRICE_AGE_MS = 6 * HOUR
/**
 * A cached price outside this range is treated as bad data and the fallback
 * reward is used. A bogus low price (say $100) would otherwise make the
 * "about $2" default 2,000,000 sats, which create_post_atomic's reward cap
 * rightly refuses, so every texted chore would fail.
 */
export const MIN_SANE_BTC_PRICE_USD = 1_000
export const MAX_SANE_BTC_PRICE_USD = 10_000_000

/** How long a texted title waits for its reward */
export const DRAFT_TTL_MS = 30 * 60 * 1000
/** Answers a draft can be refused for balance before it is used up (bounds the replies) */
export const MAX_DRAFT_ATTEMPTS = 3
/** The title as quoted in the menu reply (the post keeps the full title) */
export const MENU_TITLE_CHARS = 40

/**
 * The reward for each menu digit. The ONLY source of a texted chore's
 * amount: the reply is matched against the digits, never parsed for a number.
 */
export const REWARD_CHOICES: Readonly<Record<string, number>> = Object.freeze({
  "1": 1_000,
  "2": 2_500,
  "3": 5_000,
  "4": 10_000,
})

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface Parent {
  id: string
  name: string
  avatarUrl: string | null
  email: string
  familyId: string
}

export interface Kid {
  id: string
  name: string
  username: string | null
}

export type InboundOutcome = {
  status: InboundStatus | "duplicate"
  /** Text to send back, or null for no reply */
  reply: string | null
  /** Set once the sender is known: the verified address to reply to (email channel) */
  parentEmail?: string
  postId?: string
  /** The job, for a rich reply (posted, or refused for balance) */
  job?: {
    title: string
    reward: number
    /** USD value at the cached price, or null when there's no usable price */
    rewardUsd: number | null
    /** "the family" or the kid's first name */
    forWho: string
    /** Share link with a preview token (posted only) */
    url?: string
  }
}

export const formatSats = (n: number) => n.toLocaleString("en-US")

/* ------------------------------------------------------------------------ */
/* Text                                                                      */
/* ------------------------------------------------------------------------ */

/** Twilio / carrier keywords: handled by Twilio, never a chore */
const CARRIER_KEYWORDS = new Set([
  "stop", "stopall", "unsubscribe", "cancel", "end", "quit", "start", "unstop", "yes", "help", "info",
  "revoke", "optout", "opt-out", "opt out",
])
export const isCarrierKeyword = (text: string) => CARRIER_KEYWORDS.has(text.trim().toLowerCase().replace(/[.!]+$/, ""))

/** Trim, drop control characters (keep newlines), collapse runs of spaces and blank lines */
export function cleanChoreText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, " ")
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

/** The job title: the first line, cut at a word to at most 50 characters */
export function choreTitle(text: string): string {
  const first = text.split("\n")[0].trim()
  if (first.length <= MAX_TITLE_CHARS) return first
  const cut = first.slice(0, MAX_TITLE_CHARS)
  const space = cut.lastIndexOf(" ")
  return (space >= 20 ? cut.slice(0, space) : cut).replace(/[\s,.;:-]+$/, "")
}

const firstName = (name: string | null | undefined) => (name || "").trim().split(/\s+/)[0] || ""
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * "Ava: clean your room", "For Ava - clean your room", "@ava clean your room"
 * or "Clean your room for Ava" assigns it to the kid whose first name (or
 * username) that is. No match, or more than one kid it could be: the whole
 * family, text unchanged.
 */
export function parseAssignment(text: string, kids: Kid[]): { text: string; kid: Kid | null } {
  const keysFor = (k: Kid) =>
    [firstName(k.name), k.username || ""].map((s) => s.trim().toLowerCase()).filter((s) => s.length >= 2)

  const candidates = new Map<string, Kid[]>()
  for (const kid of kids) {
    for (const key of new Set(keysFor(kid))) {
      const list = candidates.get(key) || []
      if (!list.some((k) => k.id === kid.id)) list.push(kid)
      candidates.set(key, list)
    }
  }

  const tryMatch = (re: RegExp): { text: string; kid: Kid } | null | "ambiguous" => {
    const m = text.match(re)
    if (!m?.groups?.name) return null
    const list = candidates.get(m.groups.name.toLowerCase()) || []
    if (list.length !== 1) return list.length > 1 ? "ambiguous" : null
    const kept = (m.groups.line ?? "") + (m.groups.keep ?? "")
    const rest = cleanChoreText(text.replace(re, () => kept))
    if (!rest) return null
    return { text: rest.charAt(0).toUpperCase() + rest.slice(1), kid: list[0] }
  }

  const names = [...candidates.keys()].sort((a, b) => b.length - a.length).map(escapeRe)
  if (!names.length) return { text, kid: null }
  const alt = names.join("|")
  const patterns = [
    // Prefix: "Ava: ...", "for Ava - ...", "@ava ..."
    new RegExp(`^\\s*(?:for\\s+)?@?(?<name>${alt})\\s*[:\\-\u2013\u2014,]\\s*`, "i"),
    new RegExp(`^\\s*@(?<name>${alt})\\b\\s*`, "i"),
    // Suffix of the first line: "... for Ava", "... for @ava."
    new RegExp(`^(?<line>[^\\n]*?)\\s+for\\s+@?(?<name>${alt})(?<keep>[.!]*)[ \\t]*(?=\\n|$)`, "i"),
  ]
  for (const re of patterns) {
    const r = tryMatch(re)
    if (r === "ambiguous") return { text, kid: null }
    if (r) return r
  }
  return { text, kid: null }
}

/** "1".."4" or "1)".."4)" (whitespace trimmed): the menu digit, else null */
export function rewardChoice(text: string): "1" | "2" | "3" | "4" | null {
  const m = text.trim().match(/^([1-4])\)?$/)
  return m ? (m[1] as "1" | "2" | "3" | "4") : null
}

/** The menu reply for a texted title. Long titles are shortened here only. */
export function rewardMenu(title: string): string {
  let shown = title
  if (shown.length > MENU_TITLE_CHARS) {
    // One extra character, so a word ending exactly at the limit is kept
    const cut = shown.slice(0, MENU_TITLE_CHARS + 1)
    const space = cut.lastIndexOf(" ")
    shown = (space >= 20 ? cut.slice(0, space) : cut.slice(0, MENU_TITLE_CHARS)).replace(/[\s,.;:-]+$/, "") + "..."
  }
  return `How many sats for "${shown}"? Reply 1, 2, 3 or 4:\n1) 1k\n2) 2.5k\n3) 5k\n4) 10k`
}

/* ------------------------------------------------------------------------ */
/* Who sent it                                                               */
/* ------------------------------------------------------------------------ */

/** The account whose VERIFIED phone this is, or null */
/**
 * A database read failed. Thrown (never turned into "unknown sender" or "not
 * a parent") so the pre-posting catch releases the message's claim and the
 * provider's retry gets another go.
 */
export class InboundLookupError extends Error {
  constructor(what: string, cause?: unknown) {
    super(`inbound lookup failed: ${what}${cause && typeof cause === "object" && "message" in cause ? `: ${(cause as any).message}` : ""}`)
    this.name = "InboundLookupError"
  }
}

/** The account whose VERIFIED phone this is; null only when there truly is none. Throws on a database error. */
export async function userIdForPhone(db: Db, phoneE164: string): Promise<string | null> {
  const { data, error } = await db.from("parent_phones").select("user_id, verified_at").eq("phone_e164", phoneE164).limit(2)
  if (error || !Array.isArray(data)) throw new InboundLookupError("parent_phones", error)
  if (data.length !== 1 || !data[0].verified_at) return null
  return data[0].user_id
}

export const normalizeEmail = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null
  const v = raw.trim().toLowerCase()
  return v.length <= 254 && /^[^\s@<>"(),;:]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(v) ? v : null
}

const escapeIlike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

/**
 * The account whose CONFIRMED login email this is, or null. Matched exactly
 * (case-insensitive); the login (auth.users) must have the same address and
 * have confirmed it. Managed kid addresses never match. Throws on a database
 * error; `getAuthUser` returns null only for a login that doesn't exist and
 * throws on any other failure.
 */
export async function userIdForEmail(
  db: Db,
  email: string,
  getAuthUser: (id: string) => Promise<{ email?: string | null; email_confirmed_at?: string | null } | null>,
): Promise<string | null> {
  const normalized = normalizeEmail(email)
  if (!normalized || isManagedKidEmail(normalized)) return null
  const { data, error } = await db.from("profiles").select("id, email").ilike("email", escapeIlike(normalized)).limit(3)
  if (error || !Array.isArray(data)) throw new InboundLookupError("profiles by email", error)
  const exact = (data as Array<{ id: string; email: string | null }>).filter((p) => (p.email || "").trim().toLowerCase() === normalized)
  if (exact.length !== 1) return null
  const authUser = await getAuthUser(exact[0].id)
  if (!authUser || (authUser.email || "").trim().toLowerCase() !== normalized || !authUser.email_confirmed_at) return null
  return exact[0].id
}

/**
 * The parent behind `userId`, or null: an active adult (not a managed kid,
 * not an account someone created) who is an approved admin of exactly one
 * family group. Throws on a database error (see InboundLookupError).
 */
export async function familyParent(db: Db, userId: string): Promise<Parent | null> {
  if (!UUID_RE.test(userId)) return null
  const { data: profile, error: profileError } = await db.from("profiles").select("id, name, avatar_url, email, status").eq("id", userId).maybeSingle()
  if (profileError) throw new InboundLookupError("profile", profileError)
  if (!profile || !isActiveProfileStatus(profile.status) || !profile.email || isManagedKidEmail(profile.email)) return null

  const { data: createdBy, error: linkError } = await db
    .from("connected_accounts")
    .select("id")
    .eq("connected_user_id", userId)
    .is("via_family", null)
    .limit(1)
  if (linkError) throw new InboundLookupError("connected_accounts", linkError)
  if ((createdBy || []).length > 0) return null

  const { data: memberships, error: memberError } = await db
    .from("group_members")
    .select("group_id, role, status")
    .eq("user_id", userId)
    .eq("status", "approved")
    .eq("role", "admin")
  if (memberError) throw new InboundLookupError("group_members", memberError)
  if (!memberships?.length) return null
  const groupIds = [...new Set((memberships as Array<{ group_id: string }>).map((m) => m.group_id))]
  const { data: families, error: groupError } = await db.from("groups").select("id, kind").in("id", groupIds).eq("kind", "family")
  if (groupError) throw new InboundLookupError("groups", groupError)
  if (!families || families.length !== 1) return null

  return {
    id: profile.id,
    name: profile.name || "",
    avatarUrl: profile.avatar_url ?? null,
    email: String(profile.email).trim().toLowerCase(),
    familyId: families[0].id,
  }
}

/** The family's kids: approved, active, non-admin members other than the parent */
export async function familyKids(db: Db, familyId: string, parentId: string): Promise<Kid[]> {
  const { data: members, error: membersError } = await db
    .from("group_members")
    .select("user_id, role, status")
    .eq("group_id", familyId)
    .eq("status", "approved")
  if (membersError) throw new InboundLookupError("family members", membersError)
  const ids = [...new Set(((members || []) as Array<{ user_id: string; role: string }>)
    .filter((m) => m.role !== "admin" && m.user_id !== parentId)
    .map((m) => m.user_id))]
  if (!ids.length) return []
  const { data: profiles, error: kidsError } = await db.from("profiles").select("id, name, username, status").in("id", ids)
  if (kidsError) throw new InboundLookupError("kid profiles", kidsError)
  return ((profiles || []) as Array<{ id: string; name: string | null; username: string | null; status?: string | null }>)
    .filter((p) => isActiveProfileStatus(p.status))
    .map((p) => ({ id: p.id, name: p.name || "", username: p.username }))
}

/* ------------------------------------------------------------------------ */
/* Reward                                                                    */
/* ------------------------------------------------------------------------ */

/** The cached BTC price (bitcoin_prices, refreshed by cron), or null when missing, stale or implausible */
export async function latestBtcPrice(db: Db, now = Date.now()): Promise<number | null> {
  const { data, error } = await db
    .from("bitcoin_prices")
    .select("price, created_at")
    .eq("currency", "USD")
    .order("created_at", { ascending: false })
    .limit(1)
  if (error || !data?.length) return null
  const row = data[0] as { price: string | number; created_at: string }
  const price = typeof row.price === "number" ? row.price : parseFloat(row.price)
  if (!Number.isFinite(price) || price < MIN_SANE_BTC_PRICE_USD || price > MAX_SANE_BTC_PRICE_USD) return null
  if (now - new Date(row.created_at).getTime() > MAX_PRICE_AGE_MS) return null
  return price
}

/* ------------------------------------------------------------------------ */
/* Records                                                                   */
/* ------------------------------------------------------------------------ */

async function claim(db: Db, channel: Channel, externalId: string, sender: string | null, now: number): Promise<string | "duplicate"> {
  const id = randomUUID()
  const { error } = await db.from("inbound_chore_messages").insert({
    id,
    channel,
    external_id: externalId,
    sender,
    status: "received",
    created_at: new Date(now).toISOString(),
  })
  if (error) {
    if (error.code === "23505") return "duplicate"
    throw new Error(`inbound claim failed: ${error.message || error.code}`)
  }
  return id
}

async function mark(db: Db, rowId: string, patch: Record<string, unknown>) {
  const { error } = await db.from("inbound_chore_messages").update(patch).eq("id", rowId)
  if (error) console.error("[Inbound chores] Couldn't record outcome:", error)
}

async function recent(db: Db, column: string, value: string, sinceMs: number, now: number, excludeId: string) {
  const { data, error } = await db
    .from("inbound_chore_messages")
    .select("id, status, created_at, draft_id")
    .eq(column, value)
    .gte("created_at", new Date(now - sinceMs).toISOString())
  if (error) throw new Error(`inbound count failed: ${error.message}`)
  return ((data || []) as Array<{ id: string; status: string; draft_id?: string | null }>).filter((r) => r.id !== excludeId)
}

/* ------------------------------------------------------------------------ */
/* SMS drafts (inbound_chore_drafts)                                         */
/* ------------------------------------------------------------------------ */

interface Draft {
  id: string
  user_id: string
  family_id: string
  phone_e164: string
  title: string
  description: string
  assigned_to: string | null
  post_id: string
  attempts: number
  claimed_at: string | null
  expires_at: string
}

const DRAFT_COLUMNS = "id, user_id, family_id, phone_e164, title, description, assigned_to, post_id, attempts, claimed_at, expires_at"

/** Save the parent's one pending draft (replacing any other), and drop expired ones */
async function saveDraft(db: Db, draft: Omit<Draft, "id" | "claimed_at" | "attempts"> & { message_id: string; created_at: string }) {
  const { error } = await db
    .from("inbound_chore_drafts")
    .upsert({ id: randomUUID(), claimed_at: null, attempts: 0, ...draft }, { onConflict: "user_id" })
  if (error) throw new Error(`inbound draft failed: ${error.message || error.code}`)
  // Housekeeping only; a failure here changes nothing
  const { error: sweepError } = await db.from("inbound_chore_drafts").delete().lt("expires_at", draft.created_at)
  if (sweepError) console.error("[Inbound chores] Couldn't sweep expired drafts:", sweepError)
}

/**
 * Claim this parent's draft from this verified number: one conditional UPDATE
 * (unclaimed, unexpired), so of two concurrent replies only one gets the row.
 */
async function claimDraft(db: Db, userId: string, phone: string, now: number): Promise<Draft | null> {
  const { data, error } = await db
    .from("inbound_chore_drafts")
    .update({ claimed_at: new Date(now).toISOString() })
    .eq("user_id", userId)
    .eq("phone_e164", phone)
    .is("claimed_at", null)
    .gt("expires_at", new Date(now).toISOString())
    .select(DRAFT_COLUMNS)
  if (error) throw new Error(`inbound draft claim failed: ${error.message || error.code}`)
  const rows = (data || []) as Draft[]
  return rows.length === 1 ? rows[0] : null
}

/** Use the claimed draft up (only that draft: a newer title may have replaced it) */
async function finishDraft(db: Db, draft: Draft) {
  const { error } = await db.from("inbound_chore_drafts").delete().eq("id", draft.id).eq("claimed_at", draft.claimed_at)
  if (error) console.error("[Inbound chores] Couldn't remove a used draft:", error)
}

/**
 * Make the claimed draft usable again, unless it was replaced. `refused`: it
 * was refused for balance, which a draft may be MAX_DRAFT_ATTEMPTS times
 * before it is used up (so answers can't be farmed for replies).
 */
async function releaseDraft(db: Db, draft: Draft, refused: boolean) {
  const attempts = (draft.attempts || 0) + (refused ? 1 : 0)
  if (attempts >= MAX_DRAFT_ATTEMPTS) return finishDraft(db, draft)
  const { error } = await db
    .from("inbound_chore_drafts")
    .update({ claimed_at: null, attempts })
    .eq("id", draft.id)
    .eq("claimed_at", draft.claimed_at)
  if (error) console.error("[Inbound chores] Couldn't release a draft:", error)
}

/* ------------------------------------------------------------------------ */
/* The whole flow                                                            */
/* ------------------------------------------------------------------------ */

export interface HandleInboundChoreInput {
  db: Db
  channel: Channel
  /** Twilio MessageSid / Resend email id */
  externalId: string
  /** Normalized sender (E.164 / lowercased email), recorded for limits */
  sender: string | null
  /** The chore as written (SMS body; email subject + body from the adapter) */
  text: string
  /** Resolves the sender to an account id (verified phone / confirmed email) */
  findUserId: () => Promise<string | null>
  /** A reason the route already refused the message for (no reply is sent) */
  precheck?: "auth_failed" | "ignored" | null
  now?: number
}

const REPLY = {
  unknownSms: "Ganamos: this number isn't set up to post chores. Add and verify it in the app under Profile > Account.",
  notParent: "Chores by text or email post to your family. Set up a family in Ganamos first.",
  tooLong: `That chore is too long. Keep it under ${MAX_CHORE_CHARS} characters.`,
  empty: "Send the chore itself, like: Clean your room. Or: Ava: feed the dog.",
  rateLimited: `You've posted a lot of chores by text/email. Limit: ${CHORES_PER_HOUR} an hour, ${CHORES_PER_DAY} a day. Try again later or use the app.`,
  failed: "Couldn't post that chore right now. Please try in the app.",
  expired: "That request expired. Text the job again.",
}

/**
 * Post the chore and reserve its reward (createFundedPost), record the
 * outcome and build the reply. The caller sets its `posting` flag first:
 * from here on the message's claim is never released.
 */
async function postChore(
  db: Db,
  p: {
    rowId: string
    parent: Parent
    kid: Kid | null
    title: string
    description: string
    postId: string
    reward: number
    /** For the USD figure in email replies (SMS replies don't show it) */
    btcPrice: number | null
    base: { parentEmail: string }
    onRefusedForBalance?: () => Promise<void>
    onDone?: () => Promise<void>
  },
): Promise<InboundOutcome> {
  const { rowId, parent, kid, title, reward, postId, base } = p
  const forWho = kid ? firstName(kid.name) || kid.username || "your kid" : "the family"

  const result = await createFundedPost(db, {
    postId,
    userId: parent.id,
    title,
    description: p.description,
    imageUrl: null,
    hasImage: false,
    reward,
    // Same as the app: a job for one kid goes to them, not the whole group
    groupId: kid ? null : parent.familyId,
    assignedTo: kid ? kid.id : null,
    createdBy: parent.name || null,
    createdByAvatar: parent.avatarUrl,
    memo: `Post reward for: ${title}`,
  })
  const rewardUsd = p.btcPrice ? (reward / 100_000_000) * p.btcPrice : null

  if (!result.success) {
    if (result.insufficientBalance) {
      await p.onRefusedForBalance?.()
      await mark(db, rowId, { status: "insufficient_balance" })
      return {
        status: "insufficient_balance",
        reply: `Not posted: '${title}' needs ${formatSats(reward)} sats and your Ganamos balance is too low. Add sats in the app, then send it again.`,
        job: { title, reward, rewardUsd, forWho },
        ...base,
      }
    }
    await p.onDone?.()
    await mark(db, rowId, { status: "failed" })
    return { status: "failed", reply: REPLY.failed, ...base }
  }

  await p.onDone?.()
  await mark(db, rowId, { status: "posted", post_id: postId })
  // The link goes last, so iMessage / Android show its preview card
  const url = await postShareUrl(postId).catch(() => `${SHARE_BASE_URL}/post/${postId}`)
  return {
    status: "posted",
    reply: `Posted! ${title}, ${formatSats(reward)} sats for ${forWho}: ${url}`,
    postId,
    job: { title, reward, rewardUsd, forWho, url },
    ...base,
  }
}

export async function handleInboundChore(input: HandleInboundChoreInput): Promise<InboundOutcome> {
  const { db, channel } = input
  const now = input.now ?? Date.now()
  const externalId = String(input.externalId || "").trim().slice(0, 200)
  if (!externalId) return { status: "ignored", reply: null }

  const rowId = await claim(db, channel, externalId, input.sender, now)
  if (rowId === "duplicate") return { status: "duplicate", reply: null }

  // Nothing below has moved money until createFundedPost is called. If
  // anything throws before that, release the claim so the provider's retry
  // can process the message; after it, never.
  let posting = false
  try {
    if (input.precheck) {
      await mark(db, rowId, { status: input.precheck })
      return { status: input.precheck, reply: null }
    }
    const text = cleanChoreText(input.text || "")
    if (channel === "sms" && isCarrierKeyword(text)) {
      await mark(db, rowId, { status: "ignored" })
      return { status: "ignored", reply: null }
    }

    const userId = await input.findUserId()
    if (!userId) {
      await mark(db, rowId, { status: "unknown_sender" })
      if (channel !== "sms" || !input.sender) return { status: "unknown_sender", reply: null }
      // One generic line a day per number; it says nothing about any account
      const earlier = await recent(db, "sender", input.sender, DAY, now, rowId)
      const repliedToday = earlier.some((r) => r.status === "unknown_sender")
      return { status: "unknown_sender", reply: repliedToday ? null : REPLY.unknownSms }
    }

    await mark(db, rowId, { user_id: userId })
    const parent = await familyParent(db, userId)
    if (!parent) {
      await mark(db, rowId, { status: "not_parent" })
      // A kid account (or anything that isn't an adult's login) gets nothing back
      const { data: p } = await db.from("profiles").select("email").eq("id", userId).maybeSingle()
      const adultEmail = p?.email && !isManagedKidEmail(p.email) ? String(p.email).trim().toLowerCase() : undefined
      if (!adultEmail) return { status: "not_parent", reply: null }
      const { data: kidLink } = await db.from("connected_accounts").select("id").eq("connected_user_id", userId).is("via_family", null).limit(1)
      if ((kidLink || []).length > 0) return { status: "not_parent", reply: null }
      return { status: "not_parent", reply: REPLY.notParent, parentEmail: adultEmail }
    }
    const base = { parentEmail: parent.email }

    // SMS, second text: a menu digit answers this parent's pending draft
    const choice = channel === "sms" ? rewardChoice(text) : null
    if (choice && input.sender) {
      const draft = await claimDraft(db, parent.id, input.sender, now)
      if (draft) {
        // Excluded from the limits from here on: the draft already counted
        await mark(db, rowId, { draft_id: draft.id })
        // A lookup error here gives the draft back before the claim is released
        const kids = draft.assigned_to
          ? await familyKids(db, parent.familyId, parent.id).catch(async (e) => {
              await releaseDraft(db, draft, false)
              throw e
            })
          : []
        const kid = draft.assigned_to ? kids.find((k) => k.id === draft.assigned_to) ?? null : null
        if (draft.family_id !== parent.familyId || (draft.assigned_to && !kid)) {
          // The family changed since the title was texted
          await finishDraft(db, draft)
          await mark(db, rowId, { status: "expired" })
          return { status: "expired", reply: REPLY.expired, ...base }
        }
        posting = true
        return await postChore(db, {
          rowId, parent, kid, title: draft.title, description: draft.description, postId: draft.post_id,
          reward: REWARD_CHOICES[choice], btcPrice: null, base,
          onRefusedForBalance: () => releaseDraft(db, draft, true),
          onDone: () => finishDraft(db, draft),
        })
      }
    }

    if (text.length > MAX_CHORE_CHARS) {
      await mark(db, rowId, { status: "too_long" })
      return { status: "too_long", reply: REPLY.tooLong, ...base }
    }
    if (!text) {
      await mark(db, rowId, { status: "empty" })
      return { status: "empty", reply: REPLY.empty, ...base }
    }

    // Per-parent limits, on top of the caps create_post_atomic applies.
    // In-flight messages count too, so a burst can't slip past.
    // A digit that answered a draft isn't counted: its draft (title) was.
    const lastDay = await recent(db, "user_id", parent.id, DAY, now, rowId)
    const counted = lastDay.filter((r) => r.status !== "rate_limited" && !r.draft_id)
    const lastHour = counted.filter((r: any) => now - new Date(r.created_at).getTime() <= HOUR)
    if (lastHour.length >= CHORES_PER_HOUR || counted.length >= CHORES_PER_DAY) {
      await mark(db, rowId, { status: "rate_limited" })
      const toldThisHour = lastDay.some((r: any) => r.status === "rate_limited" && now - new Date(r.created_at).getTime() <= HOUR)
      return { status: "rate_limited", reply: toldThisHour ? null : REPLY.rateLimited, ...base }
    }

    if (choice) {
      // A digit, but no pending draft for this parent and number
      await mark(db, rowId, { status: "expired" })
      return { status: "expired", reply: REPLY.expired, ...base }
    }

    const kids = await familyKids(db, parent.familyId, parent.id)
    const { text: choreText, kid } = parseAssignment(text, kids)
    const title = choreTitle(choreText)

    if (channel === "sms") {
      // SMS, first text: nothing is posted or reserved; ask for the reward
      if (!input.sender) throw new Error("inbound sms without a sender")
      await saveDraft(db, {
        user_id: parent.id,
        family_id: parent.familyId,
        phone_e164: input.sender,
        title,
        description: choreText,
        assigned_to: kid ? kid.id : null,
        post_id: randomUUID(),
        message_id: rowId,
        created_at: new Date(now).toISOString(),
        expires_at: new Date(now + DRAFT_TTL_MS).toISOString(),
      })
      await mark(db, rowId, { status: "drafted" })
      return { status: "drafted", reply: rewardMenu(title), ...base }
    }

    const btcPrice = await latestBtcPrice(db, now)
    posting = true
    return await postChore(db, {
      rowId, parent, kid, title, description: choreText, postId: randomUUID(),
      reward: defaultJobRewardSats(btcPrice), btcPrice, base,
    })
  } catch (error) {
    if (!posting) {
      await db.from("inbound_chore_messages").delete().eq("id", rowId)
    } else {
      await mark(db, rowId, { status: "failed" })
    }
    throw error
  }
}
