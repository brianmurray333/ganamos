/**
 * The weekly family digest (server-only): every Sunday at noon each parent
 * gets a summary of their kids' week, and the family's top earner(s) get a
 * feather for their pet's cap (lib/feather.ts).
 *
 * Rules:
 *  - The week is the 7 days ending Sunday 12:00 noon in the family's time
 *    zone (groups.timezone, an IANA name), or America/Los_Angeles when it
 *    isn't set or isn't valid. It is keyed by that Sunday's date (YYYY-MM-DD).
 *    The cron (app/api/cron/weekly-digest) runs hourly; a family is due from
 *    Sunday noon local time, and the rest of Sunday and Monday catch up if
 *    the cron missed it.
 *  - Kids are the family's approved members with a managed kid account
 *    (@ganamos.app). Parents (recipients) are approved admins with a real
 *    email who haven't turned the digest off (email_preferences).
 *  - A kid's week: the jobs they completed (posts fixed_by them, fixed_at in
 *    the week, not deleted), the sats those jobs paid, the dollar value at the
 *    latest BTC price, and any new personal best in a pet game (a best score
 *    this week above every earlier score of theirs in that game; a game played
 *    for the first time doesn't count). Bests are computed in the database
 *    (weekly_digest_game_bests), never from a truncated list of scores.
 *  - Kids are listed by sats, most first. The top earner is whoever earned
 *    the most in that same week; a tie gives every tied kid a feather; no
 *    award when nobody earned anything.
 *  - Idempotent per family per week: weekly_digests (family_id, week_ending)
 *    is claimed before any email goes out, so a retry never sends twice, and
 *    feather_awards (user_id, week_ending) never awards twice.
 */
import { randomBytes } from "crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { sendEmail } from "@/lib/email"
import { EMAIL_BASE_URL } from "@/lib/email-layout"
import { isManagedKidEmail } from "@/lib/referrals"
import { grantFeatherAward } from "@/lib/feather"
import { petKindFromType, type PetKind } from "@/lib/pet-stickers"
import { SITE_GAMES } from "@/app/satoshi-pet/games"
import { renderWeeklyDigestEmail, weeklyDigestSubject, type DigestEmailOptions } from "@/lib/weekly-digest-email"

/** Local hour on Sunday from which a family's digest is due (12:00 noon) */
export const SEND_HOUR = 12

/** The time zone of a family that hasn't set one */
export const DEFAULT_TIME_ZONE = "America/Los_Angeles"

// ---------------------------------------------------------------------------
// Time zones and the week
// ---------------------------------------------------------------------------

/** The family's time zone if it's a real IANA name, else DEFAULT_TIME_ZONE */
export function familyTimeZone(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) return DEFAULT_TIME_ZONE
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value.trim() })
    return value.trim()
  } catch {
    return DEFAULT_TIME_ZONE
  }
}

type LocalParts = { y: number; m: number; d: number; hour: number; minute: number; second: number; weekday: number }

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }

/** Wall-clock parts of an instant in a time zone (weekday: Monday 1 .. Sunday 7) */
export function localParts(instant: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
  }).formatToParts(instant)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ""
  return {
    y: Number(get("year")),
    m: Number(get("month")),
    d: Number(get("day")),
    hour: Number(get("hour")) % 24,
    minute: Number(get("minute")),
    second: Number(get("second")),
    weekday: WEEKDAYS[get("weekday")] ?? 1,
  }
}

function offsetMs(instant: Date, timeZone: string): number {
  const p = localParts(instant, timeZone)
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.hour, p.minute, p.second)
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000
}

/** The instant a local date and hour happen in a time zone */
export function zonedTime(isoDate: string, hour: number, timeZone: string): Date {
  const [y, m, d] = isoDate.split("-").map(Number)
  const guess = Date.UTC(y, m - 1, d, hour)
  let t = guess - offsetMs(new Date(guess), timeZone)
  // Across a DST change the offset at the result can differ from the guess's
  const second = guess - offsetMs(new Date(t), timeZone)
  if (second !== t) t = second
  return new Date(t)
}

function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

const pad = (n: number) => String(n).padStart(2, "0")

export interface DigestWeek {
  timeZone: string
  /** The week's key: the Sunday (YYYY-MM-DD, local) whose noon ends it */
  week: string
  /** The local date the week starts on (the Sunday before), for the email's label */
  weekStart: string
  /** The local date the week ends on (= week), for the email's label */
  weekEnd: string
  /** The Sunday before at noon local, as an instant (inclusive) */
  start: Date
  /** `week` at noon local, as an instant (exclusive) */
  end: Date
  /** Whether the digest for that week is due now (from Sunday noon through Monday) */
  due: boolean
}

/**
 * The latest week that has ended by `now`: the 7 days ending at the most
 * recent Sunday noon in the family's time zone. It is due from that noon
 * until Monday ends; Tuesday to Sunday morning nothing is due.
 */
export function digestWeek(now: Date, timeZoneValue?: unknown): DigestWeek {
  const timeZone = familyTimeZone(timeZoneValue)
  const p = localParts(now, timeZone)
  const today = `${p.y}-${pad(p.m)}-${pad(p.d)}`
  const afterNoon = p.hour >= SEND_HOUR
  // Most recent Sunday whose noon has passed
  const week = p.weekday === 7 ? (afterNoon ? today : addDays(today, -7)) : addDays(today, -p.weekday)
  const weekStart = addDays(week, -7)
  return {
    timeZone,
    week,
    weekStart,
    weekEnd: week,
    start: zonedTime(weekStart, SEND_HOUR, timeZone),
    end: zonedTime(week, SEND_HOUR, timeZone),
    due: (p.weekday === 7 && afterNoon) || p.weekday === 1,
  }
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

export interface DigestKidInput {
  id: string
  name: string | null
  petType?: string | null
  petName?: string | null
}

export interface DigestJobInput {
  fixed_by: string
  title: string | null
  reward: number | string | null
  fixed_at: string
}

export interface DigestScoreInput {
  user_id: string
  game: string | null
  score: number
}

export interface DigestJob {
  title: string
  sats: number
  usd: number | null
}

export interface DigestHighScore {
  game: string
  gameName: string
  score: number
}

export interface DigestKid {
  id: string
  name: string
  petKind: PetKind | null
  petName: string | null
  jobs: DigestJob[]
  jobCount: number
  sats: number
  usd: number | null
  highScores: DigestHighScore[]
  topEarner: boolean
}

export interface FamilyWeekStats {
  /** The week's key: the Sunday whose noon ends it */
  week: string
  weekStart: string
  weekEnd: string
  kids: DigestKid[]
  totalJobs: number
  totalSats: number
  totalUsd: number | null
  btcPrice: number | null
  topEarnerIds: string[]
}

/** First name only, printable and short */
export function digestFirstName(name: unknown): string {
  const first =
    String(name ?? "")
      .replace(/[\u0000-\u001f\u007f<>]/g, "")
      .trim()
      .split(/\s+/)[0] ?? ""
  return first.slice(0, 24) || "Your kid"
}

/** Dollars for an amount of sats at a BTC price (USD per bitcoin), or null without a price */
export function satsToUsd(sats: number, btcPrice: number | null | undefined): number | null {
  if (!btcPrice || !Number.isFinite(btcPrice) || btcPrice <= 0) return null
  return Math.round((sats / 100_000_000) * btcPrice * 100) / 100
}

export function gameName(game: string): string {
  return SITE_GAMES.find((g) => g.id === game)?.name ?? game
}

/**
 * The best score per (kid, game) this week that beats everything that kid
 * scored in that game before the week. `priorBest` is each kid's best before
 * the week, keyed `${userId}:${game}` (absent: never played it before).
 */
export function detectHighScores(
  weekScores: DigestScoreInput[],
  priorBest: Map<string, number>
): Map<string, DigestHighScore[]> {
  const best = new Map<string, number>()
  for (const s of weekScores) {
    const game = s.game || "flappy"
    const key = `${s.user_id}:${game}`
    const score = Number(s.score)
    if (!Number.isFinite(score)) continue
    if (!best.has(key) || score > (best.get(key) as number)) best.set(key, score)
  }
  const out = new Map<string, DigestHighScore[]>()
  for (const [key, score] of best) {
    const before = priorBest.get(key)
    if (before === undefined || score <= before) continue
    const [userId, game] = [key.slice(0, key.lastIndexOf(":")), key.slice(key.lastIndexOf(":") + 1)]
    const list = out.get(userId) ?? []
    list.push({ game, gameName: gameName(game), score })
    out.set(userId, list)
  }
  for (const list of out.values()) list.sort((a, b) => b.score - a.score)
  return out
}

/** Whoever earned the most sats (all of them on a tie); nobody when nobody earned */
export function topEarners(kids: Array<{ id: string; sats: number }>): string[] {
  const max = Math.max(0, ...kids.map((k) => k.sats))
  if (max <= 0) return []
  return kids.filter((k) => k.sats === max).map((k) => k.id)
}

/** A family's week from its kids, their completed jobs and their new high scores */
export function computeFamilyWeek(input: {
  week: { week: string; weekStart: string; weekEnd: string; start: Date; end: Date }
  kids: DigestKidInput[]
  jobs: DigestJobInput[]
  highScores?: Map<string, DigestHighScore[]>
  btcPrice: number | null
}): FamilyWeekStats {
  const { week, btcPrice } = input
  const startMs = week.start.getTime()
  const endMs = week.end.getTime()
  const kidIds = new Set(input.kids.map((k) => k.id))
  const jobsByKid = new Map<string, DigestJobInput[]>()
  for (const j of input.jobs) {
    if (!kidIds.has(j.fixed_by)) continue // parents and others are never earners here
    const t = new Date(j.fixed_at).getTime()
    if (!(t >= startMs && t < endMs)) continue
    const list = jobsByKid.get(j.fixed_by) ?? []
    list.push(j)
    jobsByKid.set(j.fixed_by, list)
  }

  const kids: DigestKid[] = input.kids.map((k) => {
    const jobs = (jobsByKid.get(k.id) ?? [])
      .slice()
      .sort((a, b) => Number(b.reward ?? 0) - Number(a.reward ?? 0) || String(a.fixed_at).localeCompare(String(b.fixed_at)))
      .map((j) => {
        const sats = Math.max(0, Math.round(Number(j.reward ?? 0)) || 0)
        return { title: String(j.title ?? "").trim().slice(0, 80) || "A job", sats, usd: satsToUsd(sats, btcPrice) }
      })
    const sats = jobs.reduce((s, j) => s + j.sats, 0)
    return {
      id: k.id,
      name: digestFirstName(k.name),
      petKind: k.petType ? petKindFromType(k.petType) : null,
      petName: k.petName ? String(k.petName).slice(0, 24) : null,
      jobs,
      jobCount: jobs.length,
      sats,
      usd: satsToUsd(sats, btcPrice),
      highScores: input.highScores?.get(k.id) ?? [],
      topEarner: false,
    }
  })

  const winners = topEarners(kids)
  for (const k of kids) k.topEarner = winners.includes(k.id)
  kids.sort((a, b) => b.sats - a.sats || b.jobCount - a.jobCount || a.name.localeCompare(b.name))

  const totalSats = kids.reduce((s, k) => s + k.sats, 0)
  return {
    week: week.week,
    weekStart: week.weekStart,
    weekEnd: week.weekEnd,
    kids,
    totalJobs: kids.reduce((s, k) => s + k.jobCount, 0),
    totalSats,
    totalUsd: satsToUsd(totalSats, btcPrice),
    btcPrice,
    topEarnerIds: kids.filter((k) => k.topEarner).map((k) => k.id),
  }
}

// ---------------------------------------------------------------------------
// The cron run
// ---------------------------------------------------------------------------

type Profile = { id: string; name: string | null; email: string | null; status: string | null; deleted_at: string | null }
type Member = { user_id: string; role: string | null; status: string | null }

export interface WeeklyDigestRunResult {
  families: number
  due: number
  sent: number
  skipped: number
  emailsSent: number
  emailsFailed: number
  feathers: number
  errors: number
}

export type SendFn = (to: string, subject: string, html: string, options?: any) => Promise<{ success: boolean; error?: string }>

const isActive = (p: Profile | undefined) => !!p && (p.status ?? "active") === "active" && !p.deleted_at

async function latestBtcPrice(supabase: SupabaseClient): Promise<number | null> {
  const { data, error } = await supabase
    .from("bitcoin_prices")
    .select("price, created_at")
    .eq("currency", "USD")
    .order("created_at", { ascending: false })
    .limit(1)
  if (error || !data?.length) return null
  const price = parseFloat(String((data[0] as { price: unknown }).price))
  return Number.isFinite(price) && price > 0 ? price : null
}

/** Rows per page when reading lists that can outgrow one response (the API caps a response at 1,000) */
export const PAGE_SIZE = 1000

/**
 * Every row of a query, page by page. `page(from, to)` must order by a
 * unique column so pages neither skip nor repeat rows.
 */
export async function fetchAllPages<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = PAGE_SIZE
): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await page(from, from + pageSize - 1)
    if (error) throw new Error(error.message)
    const rows = data ?? []
    out.push(...rows)
    if (rows.length < pageSize) return out
  }
}

/**
 * Each kid's best score this week per game, and their best in that game
 * before the week (null: never played it), aggregated in the database
 * (weekly_digest_game_bests) so no score is missed however many there are.
 */
async function gameBests(
  supabase: SupabaseClient,
  kidIds: string[],
  week: DigestWeek
): Promise<{ weekScores: DigestScoreInput[]; priorBest: Map<string, number> }> {
  const { data, error } = await supabase.rpc("weekly_digest_game_bests", {
    p_user_ids: kidIds,
    p_start: week.start.toISOString(),
    p_end: week.end.toISOString(),
  })
  if (error) throw new Error(`high scores: ${error.message}`)
  const rows = (data ?? []) as Array<{ user_id: string; game: string | null; week_best: number; prior_best: number | null }>
  const priorBest = new Map<string, number>()
  for (const r of rows) {
    if (r.prior_best !== null && r.prior_best !== undefined) priorBest.set(`${r.user_id}:${r.game || "flappy"}`, Number(r.prior_best))
  }
  return { weekScores: rows.map((r) => ({ user_id: r.user_id, game: r.game, score: Number(r.week_best) })), priorBest }
}

/** A family's stats for a week, straight from the database */
export async function loadFamilyWeek(
  supabase: SupabaseClient,
  familyId: string,
  week: DigestWeek,
  btcPrice: number | null
): Promise<{ stats: FamilyWeekStats; parents: Profile[] }> {
  const { data: members, error: membersError } = await supabase
    .from("group_members")
    .select("user_id, role, status")
    .eq("group_id", familyId)
    .eq("status", "approved")
  if (membersError) throw new Error(`members: ${membersError.message}`)
  const memberRows = (members ?? []) as Member[]
  const ids = [...new Set(memberRows.map((m) => m.user_id))]
  const { data: profiles, error: profilesError } = ids.length
    ? await supabase.from("profiles").select("id, name, email, status, deleted_at").in("id", ids)
    : { data: [], error: null }
  if (profilesError) throw new Error(`profiles: ${profilesError.message}`)
  const byId = new Map(((profiles ?? []) as Profile[]).map((p) => [p.id, p]))

  const kidProfiles = memberRows
    .map((m) => byId.get(m.user_id))
    .filter((p): p is Profile => isActive(p) && isManagedKidEmail(p!.email))
  const parents = memberRows
    .filter((m) => m.role === "admin")
    .map((m) => byId.get(m.user_id))
    .filter((p): p is Profile => isActive(p) && !!p!.email && p!.email.includes("@") && !isManagedKidEmail(p!.email))
  const kidIds = [...new Set(kidProfiles.map((k) => k.id))]

  let jobs: DigestJobInput[] = []
  let highScores = new Map<string, DigestHighScore[]>()
  let pets: Array<{ user_id: string; pet_type: string | null; pet_name: string | null; created_at: string | null }> = []
  if (kidIds.length) {
    const [jobRows, bests, petsRes] = await Promise.all([
      fetchAllPages<DigestJobInput>((from, to) =>
        supabase
          .from("posts")
          .select("id, title, reward, fixed_by, fixed_at")
          .in("fixed_by", kidIds)
          .eq("fixed", true)
          .gte("fixed_at", week.start.toISOString())
          .lt("fixed_at", week.end.toISOString())
          .is("deleted_at", null)
          .order("id", { ascending: true })
          .range(from, to)
      ).catch((e) => {
        throw new Error(`jobs: ${e instanceof Error ? e.message : e}`)
      }),
      gameBests(supabase, kidIds, week),
      supabase.from("devices").select("user_id, pet_type, pet_name, created_at").in("user_id", kidIds).eq("status", "paired"),
    ])
    jobs = jobRows
    highScores = detectHighScores(bests.weekScores, bests.priorBest)
    pets = (petsRes.data ?? []) as typeof pets
  }

  const newestPet = (userId: string) =>
    pets
      .filter((p) => p.user_id === userId)
      .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))[0]

  const stats = computeFamilyWeek({
    week,
    kids: kidIds.map((id) => {
      const p = byId.get(id)!
      const pet = newestPet(id)
      return { id, name: p.name, petType: pet?.pet_type ?? null, petName: pet?.pet_name ?? null }
    }),
    jobs,
    highScores,
    btcPrice,
  })
  return { stats, parents }
}

/** Parents who get the digest, each with their own "Turn it off" token */
async function recipientsFor(supabase: SupabaseClient, parents: Profile[]): Promise<Array<{ email: string; token: string }>> {
  if (!parents.length) return []
  const ids = parents.map((p) => p.id)
  const load = async () => {
    const { data, error } = await supabase
      .from("email_preferences")
      .select("user_id, weekly_digest, unsubscribe_token")
      .in("user_id", ids)
    if (error) throw new Error(`email preferences: ${error.message}`)
    return new Map(((data ?? []) as Array<{ user_id: string; weekly_digest: boolean; unsubscribe_token: string }>).map((r) => [r.user_id, r]))
  }
  let prefs = await load()
  const missing = ids.filter((id) => !prefs.has(id))
  if (missing.length) {
    const { error } = await supabase.from("email_preferences").upsert(
      missing.map((user_id) => ({ user_id, weekly_digest: true, unsubscribe_token: randomBytes(24).toString("base64url") })),
      { onConflict: "user_id", ignoreDuplicates: true }
    )
    if (error) throw new Error(`email preferences: ${error.message}`)
    prefs = await load()
  }
  const seen = new Set<string>()
  const out: Array<{ email: string; token: string }> = []
  for (const p of parents) {
    const pref = prefs.get(p.id)
    if (!pref || pref.weekly_digest === false || !pref.unsubscribe_token) continue
    const email = p.email!.trim()
    if (seen.has(email.toLowerCase())) continue
    seen.add(email.toLowerCase())
    out.push({ email, token: pref.unsubscribe_token })
  }
  return out
}

/**
 * The cron: every family whose digest is due and not yet sent gets its
 * feathers awarded and its email sent, once.
 */
export async function runWeeklyDigest(
  supabase: SupabaseClient,
  options: { now?: Date; send?: SendFn; email?: Omit<DigestEmailOptions, "unsubscribeUrl"> } = {}
): Promise<WeeklyDigestRunResult> {
  const now = options.now ?? new Date()
  const send = options.send ?? sendEmail
  const result: WeeklyDigestRunResult = { families: 0, due: 0, sent: 0, skipped: 0, emailsSent: 0, emailsFailed: 0, feathers: 0, errors: 0 }

  // Every family, page by page in id order (more than one response's worth is fine)
  const families = await fetchAllPages<{ id: string; name: string | null; timezone?: string | null }>((from, to) =>
    supabase.from("groups").select("id, name, timezone").eq("kind", "family").order("id", { ascending: true }).range(from, to)
  ).catch((e) => {
    throw new Error(`families: ${e instanceof Error ? e.message : e}`)
  })
  result.families = families.length

  let btcPrice: number | null | undefined
  for (const family of families) {
    const week = digestWeek(now, family.timezone)
    if (!week.due) continue
    try {
      const { data: done, error: doneError } = await supabase
        .from("weekly_digests")
        .select("family_id")
        .eq("family_id", family.id)
        .eq("week_ending", week.week)
        .limit(1)
      if (doneError) throw new Error(`weekly_digests: ${doneError.message}`)
      if (done?.length) continue
      result.due++

      if (btcPrice === undefined) btcPrice = await latestBtcPrice(supabase)
      const { stats, parents } = await loadFamilyWeek(supabase, family.id, week, btcPrice)

      // Feathers first: each is idempotent by itself, so a run that stops
      // after this still has its awards, and the rerun adds none
      for (const kid of stats.kids.filter((k) => k.topEarner)) {
        const { awarded } = await grantFeatherAward(supabase, { userId: kid.id, week: week.week, sats: kid.sats }, now)
        if (awarded) result.feathers++
      }

      const recipients = stats.kids.length ? await recipientsFor(supabase, parents) : []
      const status = !stats.kids.length ? "no_kids" : !recipients.length ? "no_recipients" : "sending"

      // Claim the week: only the run that inserts the row sends
      const { data: claimed, error: claimError } = await supabase
        .from("weekly_digests")
        .upsert(
          {
            family_id: family.id,
            week_ending: week.week,
            status,
            total_jobs: stats.totalJobs,
            total_sats: stats.totalSats,
            top_earner_ids: stats.topEarnerIds,
            created_at: now.toISOString(),
          },
          { onConflict: "family_id,week_ending", ignoreDuplicates: true }
        )
        .select("family_id")
      if (claimError) throw new Error(`claim: ${claimError.message}`)
      if (!claimed?.length) continue
      if (status !== "sending") {
        result.skipped++
        continue
      }

      const subject = weeklyDigestSubject(stats)
      let sentCount = 0
      let failedCount = 0
      for (const r of recipients) {
        const html = renderWeeklyDigestEmail(stats, {
          ...options.email,
          unsubscribeUrl: weeklyDigestUnsubscribeUrl(r.token),
        })
        const res: { success: boolean; error?: string } = await send(r.email, subject, html, {
          type: "weekly_digest",
          metadata: { week: week.week },
        }).catch((e: unknown) => ({ success: false, error: String(e) }))
        if (res?.success) sentCount++
        else {
          failedCount++
          console.error(`[weekly-digest] Email failed for a parent in family ${family.id}:`, res?.error)
        }
      }
      result.emailsSent += sentCount
      result.emailsFailed += failedCount
      result.sent++
      await supabase
        .from("weekly_digests")
        .update({ status: failedCount && !sentCount ? "failed" : "sent", emails_sent: sentCount, emails_failed: failedCount, finished_at: new Date().toISOString() })
        .eq("family_id", family.id)
        .eq("week_ending", week.week)
    } catch (e) {
      result.errors++
      console.error(`[weekly-digest] Family ${family.id} failed:`, e)
    }
  }
  return result
}

// ---------------------------------------------------------------------------
// Turning it off
// ---------------------------------------------------------------------------


/** The "Turn it off" link: an opaque per-parent token, no ids */
export function weeklyDigestUnsubscribeUrl(token: string): string {
  return `${EMAIL_BASE_URL}/api/email/weekly-digest/unsubscribe?t=${encodeURIComponent(token)}`
}

const TOKEN = /^[A-Za-z0-9_-]{16,64}$/

/** Turn the digest off (or back on) for the parent behind a token; false when the token is unknown */
export async function setWeeklyDigestByToken(supabase: SupabaseClient, token: unknown, on: boolean): Promise<boolean> {
  if (typeof token !== "string" || !TOKEN.test(token)) return false
  const { data, error } = await supabase
    .from("email_preferences")
    .update({ weekly_digest: on, updated_at: new Date().toISOString() })
    .eq("unsubscribe_token", token)
    .select("user_id")
  if (error) throw new Error(`email preferences: ${error.message}`)
  return (data?.length ?? 0) > 0
}

/** Whether a token is known, and the digest's current setting for it */
export async function weeklyDigestSettingByToken(supabase: SupabaseClient, token: unknown): Promise<boolean | null> {
  if (typeof token !== "string" || !TOKEN.test(token)) return null
  const { data, error } = await supabase
    .from("email_preferences")
    .select("weekly_digest")
    .eq("unsubscribe_token", token)
    .limit(1)
  if (error) throw new Error(`email preferences: ${error.message}`)
  const row = (data ?? [])[0] as { weekly_digest?: boolean } | undefined
  return row ? row.weekly_digest !== false : null
}
