/**
 * What happened on Ganamos in the last 24 hours, for the admin's daily
 * summary email (lib/daily-summary.ts): new users and families, jobs, fixes,
 * money in and out, pet store orders, pets and games, plus the things waiting
 * on the admin.
 *
 * Every metric is read on its own and fails on its own: a query that errors
 * leaves that metric null (shown as "n/a") and adds its name to `errors`, so
 * one bad table never stops the email.
 *
 * Windows: "last 24h" is (now - 24h, now], "prev 24h" the 24 hours before it,
 * and "7-day average" the daily mean over the 7 days before the last 24h.
 * The time series are read once for the last 8 days and bucketed here.
 */
import type { SupabaseClient } from "@supabase/supabase-js"
import { isKidAccountEmail } from "./kid-account"

const HOUR = 3600_000
const DAY = 24 * HOUR

/** A count or sum over the three windows */
export interface WindowStat {
  last24: number
  prev24: number
  /** Daily mean over the 7 days before the last 24h */
  avg7: number
}

export interface CountAndSats {
  count: WindowStat
  sats: WindowStat
}

export interface AttentionItem {
  key: string
  label: string
  /** null when the query failed */
  count: number | null
  /** e.g. "oldest waiting 3 days" */
  detail?: string
  href: string
}

export interface NewestUser {
  /** Adults: name (or username, or email). Kids: username only, never the full name. */
  display: string
  isKid: boolean
  createdAt: string
}

export interface NewestJob {
  title: string
  reward: number
  /** Family or group name; null for a public job */
  group: string | null
  createdAt: string
}

export interface DailyActivity {
  now: string
  newUsers: { adults: WindowStat; kids: WindowStat } | null
  newFamilies: WindowStat | null
  jobsPosted: CountAndSats | null
  fixesSubmitted: WindowStat | null
  fixesApproved: CountAndSats | null
  activeUsers: number | null
  deposits: CountAndSats | null
  withdrawals: CountAndSats | null
  /** User-to-user transfers (each counted once, on the receiving side) */
  transfers: CountAndSats | null
  smsJobs: { received: WindowStat; posted: WindowStat } | null
  orders: {
    paid: WindowStat
    card: number
    bitcoin: number
    usdCents: number
    sats: number
    refunds: number
  } | null
  pets: {
    newPairings: WindowStat
    paired: number
    seen24h: number
    latestFirmware: string | null
    onLatest: number
    /** Paired pets per firmware version, most first, "unknown" (a pet that hasn't reported) last */
    versions: Array<{ version: string; count: number }>
  } | null
  games: { plays: WindowStat; newBests: WindowStat } | null
  switches: { withdrawalsEnabled: boolean; signupsEnabled: boolean } | null
  security: { failedWithdrawals: number; queuedForApproval: number; referralAlerts: number } | null
  attention: AttentionItem[]
  newestUsers: NewestUser[] | null
  newestJobs: NewestJob[] | null
  /** Names of the metrics that couldn't be read */
  errors: string[]
}

export const ADMIN_URL = "https://www.ganamos.earth/admin"

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Parses a timestamp; one without a zone (timestamp without time zone columns) is UTC */
export function parseTs(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null
  const hasZone = /(Z|[+-]\d\d(:?\d\d)?)$/.test(value)
  const ms = Date.parse(hasZone ? value : `${value.replace(" ", "T")}Z`)
  return Number.isNaN(ms) ? null : ms
}

/** Buckets rows into the last 24h, the 24h before, and the 7-day daily average before that */
export function windowStat<T>(rows: T[], now: Date, ts: (row: T) => unknown, value: (row: T) => number = () => 1): WindowStat {
  const end = now.getTime()
  let last24 = 0
  let prev24 = 0
  let week = 0
  for (const row of rows) {
    const t = parseTs(ts(row))
    if (t === null || t > end) continue
    const v = Number(value(row)) || 0
    const age = end - t
    if (age < DAY) last24 += v
    else if (age < 8 * DAY) {
      week += v
      if (age < 2 * DAY) prev24 += v
    }
  }
  return { last24, prev24, avg7: week / 7 }
}

export type DeltaTone = "up-good" | "up-bad" | "neutral"

export interface Delta {
  arrow: "▲" | "▼" | "–"
  /** e.g. "▲ 3 vs prev 24h" */
  text: string
  /** e.g. "▲3", "▼1" or "same" */
  short: string
  color: string
}

export const DELTA_COLORS = { green: "#15803d", red: "#b91c1c", grey: "#6b7280" } as const

/**
 * Change versus the previous 24 hours. Up is green and down red for growth
 * metrics; for "neutral" metrics (withdrawals, refunds) both are grey.
 */
export function delta(stat: WindowStat, tone: DeltaTone = "up-good", format: (n: number) => string = (n) => n.toLocaleString("en-US")): Delta {
  const diff = stat.last24 - stat.prev24
  if (diff === 0) return { arrow: "–", text: "same as prev 24h", short: "same", color: DELTA_COLORS.grey }
  const arrow = diff > 0 ? "▲" : "▼"
  const good = tone === "neutral" ? null : (diff > 0) === (tone === "up-good")
  return {
    arrow,
    text: `${arrow} ${format(Math.abs(diff))} vs prev 24h`,
    short: `${arrow}${format(Math.abs(diff))}`,
    color: good === null ? DELTA_COLORS.grey : good ? DELTA_COLORS.green : DELTA_COLORS.red,
  }
}

/** The name shown for a new user: kids by username only, never their full name */
export function userDisplayName(p: { name?: string | null; username?: string | null; email?: string | null }): NewestUser["display"] {
  const username = p.username?.trim()
  if (isKidAccountEmail(p.email)) return username ? `@${username}` : "Kid account"
  return p.name?.trim() || (username ? `@${username}` : p.email?.trim() || "Unnamed user")
}

/** "3 days", "5 hours", "12 minutes" */
export function ageLabel(fromMs: number, now: Date): string {
  const ms = Math.max(0, now.getTime() - fromMs)
  if (ms >= 2 * DAY) return `${Math.floor(ms / DAY)} days`
  if (ms >= 2 * HOUR) return `${Math.floor(ms / HOUR)} hours`
  if (ms >= HOUR) return "1 hour"
  const min = Math.floor(ms / 60_000)
  return `${min} minute${min === 1 ? "" : "s"}`
}

/** Compares dotted firmware versions numerically ("0.1.32" > "0.1.9") */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0)
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d
  }
  return 0
}

/** Stripe dispute statuses that are over */
const CLOSED_DISPUTES = new Set(["won", "lost", "warning_closed"])
/** A card order refunded in full (a partial refund still ships) */
export function isFullyRefunded(o: { refunded_usd_cents?: number | null; amount_paid_usd_cents?: number | null }): boolean {
  const refunded = Number(o.refunded_usd_cents) || 0
  const paid = Number(o.amount_paid_usd_cents) || 0
  return refunded > 0 && paid > 0 && refunded >= paid
}

/** Paid orders in these statuses still have to ship */
const TO_SHIP = ["pending", "confirmed", "processing"]

// ---------------------------------------------------------------------------
// Collection
// ---------------------------------------------------------------------------

type Db = SupabaseClient<any>
const PAGE = 1000

/** Every row of a select, past PostgREST's 1000-row cap */
async function fetchAll<T = any>(build: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any }>): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1)
    if (error) throw new Error(error.message ?? String(error))
    rows.push(...((data ?? []) as T[]))
    if (!data || data.length < PAGE) return rows
  }
}

async function headCount(q: PromiseLike<{ count: number | null; error: any }>): Promise<number> {
  const { count, error } = await q
  if (error) throw new Error(error.message ?? String(error))
  return count ?? 0
}

/**
 * Reads the last 24 hours of activity with the service-role client. Never
 * throws: a metric that can't be read is null and listed in `errors`.
 */
export async function collectDailyActivity(db: Db, opts: { now?: Date } = {}): Promise<DailyActivity> {
  const now = opts.now ?? new Date()
  const iso = (msAgo: number) => new Date(now.getTime() - msAgo).toISOString()
  const since8 = iso(8 * DAY)
  const since24 = iso(DAY)
  const errors: string[] = []

  async function safe<T>(name: string, fn: () => Promise<T>): Promise<T | null> {
    try {
      return await fn()
    } catch (error) {
      console.error(`[DAILY SUMMARY] ${name} failed:`, error instanceof Error ? error.message : error)
      errors.push(name)
      return null
    }
  }

  const ws = <T>(rows: T[], ts: (r: T) => unknown, v?: (r: T) => number) => windowStat(rows, now, ts, v)
  const cs = <T>(rows: T[], ts: (r: T) => unknown, sats: (r: T) => number): CountAndSats => ({ count: ws(rows, ts), sats: ws(rows, ts, sats) })

  // Transactions are shared by deposits, withdrawals and transfers
  const txRows = safe("transactions", () =>
    fetchAll((f, t) =>
      db.from("transactions").select("type, amount, status, memo, created_at").gte("created_at", since8).eq("status", "completed").order("created_at").range(f, t)
    )
  )
  const ordersPaid = safe("pet orders", () =>
    fetchAll((f, t) =>
      db.from("pet_orders").select("payment_method, amount_paid_sats, total_price_sats, amount_paid_usd_cents, total_price_usd, paid_at").gte("paid_at", since8).order("paid_at").range(f, t)
    )
  )

  const [
    newUsers, newFamilies, jobsPosted, fixesSubmitted, fixesApproved, activeUsers, deposits, withdrawals, transfers,
    smsJobs, orders, pets, games, switches, security, newestUsers, newestJobs, attention,
  ] = await Promise.all([
    safe("new users", async () => {
      const rows = await fetchAll<{ email: string | null; created_at: string }>((f, t) =>
        db.from("profiles").select("email, created_at").gte("created_at", since8).order("created_at").range(f, t)
      )
      return {
        adults: ws(rows.filter((r) => !isKidAccountEmail(r.email)), (r) => r.created_at),
        kids: ws(rows.filter((r) => isKidAccountEmail(r.email)), (r) => r.created_at),
      }
    }),
    safe("new families", async () => {
      const { data, error } = await db.from("groups").select("created_at").eq("kind", "family").gte("created_at", since8)
      if (error) throw new Error(error.message)
      return ws(data ?? [], (r: any) => r.created_at)
    }),
    safe("jobs posted", async () => {
      const rows = await fetchAll<{ reward: number; created_at: string }>((f, t) =>
        db.from("posts").select("reward, created_at").gte("created_at", since8).is("deleted_at", null).order("created_at").range(f, t)
      )
      return cs(rows, (r) => r.created_at, (r) => Number(r.reward) || 0)
    }),
    safe("fixes submitted", async () => {
      // submitted_fix_at is a timestamp without time zone (UTC)
      const rows = await fetchAll<{ submitted_fix_at: string }>((f, t) =>
        db.from("posts").select("submitted_fix_at").gte("submitted_fix_at", since8.replace("Z", "")).order("submitted_fix_at").range(f, t)
      )
      return ws(rows, (r) => r.submitted_fix_at)
    }),
    safe("fixes approved", async () => {
      const rows = await fetchAll<{ reward: number; fixed_at: string }>((f, t) =>
        db.from("posts").select("reward, fixed_at").eq("fixed", true).gte("fixed_at", since8).order("fixed_at").range(f, t)
      )
      return cs(rows, (r) => r.fixed_at, (r) => Number(r.reward) || 0)
    }),
    safe("active users", async () => {
      const { data, error } = await db.rpc("get_active_users_last_24h", { since_timestamp: since24 })
      if (error) throw new Error(error.message)
      return Array.isArray(data) ? data.length : 0
    }),
    safe("deposits", async () => {
      const rows = (await txRows) ?? (() => { throw new Error("transactions unavailable") })()
      return cs(rows.filter((r: any) => r.type === "deposit"), (r: any) => r.created_at, (r: any) => Math.abs(Number(r.amount) || 0))
    }),
    safe("withdrawals", async () => {
      const rows = (await txRows) ?? (() => { throw new Error("transactions unavailable") })()
      return cs(rows.filter((r: any) => r.type === "withdrawal"), (r: any) => r.created_at, (r: any) => Math.abs(Number(r.amount) || 0))
    }),
    safe("transfers", async () => {
      // A transfer (app/api/wallet/transfer, family_transfer_sats) writes an activity per side; the
      // receiving one carries metadata.from_user_id. Counted there, once, whatever the memo says.
      const rows = await fetchAll<{ metadata: any; timestamp: string }>((f, t) =>
        db.from("activities").select("metadata, timestamp").eq("type", "internal").eq("related_table", "transactions").gte("timestamp", since8).order("timestamp").range(f, t)
      )
      const received = rows.filter((r) => r.metadata?.from_user_id && Number(r.metadata?.amount) > 0)
      return cs(received, (r) => r.timestamp, (r) => Number(r.metadata.amount) || 0)
    }),
    safe("SMS jobs", async () => {
      const { data, error } = await db.from("inbound_chore_messages").select("status, created_at").gte("created_at", since8)
      if (error) throw new Error(error.message)
      const rows = data ?? []
      return { received: ws(rows, (r: any) => r.created_at), posted: ws(rows.filter((r: any) => r.status === "posted"), (r: any) => r.created_at) }
    }),
    safe("pet orders", async () => {
      const rows = (await ordersPaid) ?? (() => { throw new Error("orders unavailable") })()
      const recent = rows.filter((r: any) => {
        const t = parseTs(r.paid_at)
        return t !== null && t <= now.getTime() && now.getTime() - t < DAY
      })
      const card = recent.filter((r: any) => r.payment_method === "card")
      const btc = recent.filter((r: any) => r.payment_method !== "card")
      const refunds = await headCount(db.from("pet_orders").select("id", { count: "exact", head: true }).gte("refunded_at", since24))
      return {
        paid: ws(rows, (r: any) => r.paid_at),
        card: card.length,
        bitcoin: btc.length,
        usdCents: card.reduce((s: number, r: any) => s + (Number(r.amount_paid_usd_cents) || Math.round((Number(r.total_price_usd) || 0) * 100)), 0),
        sats: btc.reduce((s: number, r: any) => s + (Number(r.amount_paid_sats) || Number(r.total_price_sats) || 0), 0),
        refunds,
      }
    }),
    safe("pets", async () => {
      const devices = await fetchAll<{ status: string; created_at: string; last_seen_at: string | null; firmware_version: string | null }>((f, t) =>
        db.from("devices").select("status, created_at, last_seen_at, firmware_version").order("created_at").range(f, t)
      )
      const { data: rel, error } = await db.from("firmware_releases").select("version, version_code").gt("rollout_percent", 0).order("version_code", { ascending: false }).limit(1)
      if (error) throw new Error(error.message)
      const paired = devices.filter((d) => d.status === "paired")
      const latest: string | null = rel?.[0]?.version ?? null
      const byVersion = new Map<string, number>()
      for (const d of paired) byVersion.set(d.firmware_version || "unknown", (byVersion.get(d.firmware_version || "unknown") ?? 0) + 1)
      const versions = [...byVersion.entries()]
        .map(([version, count]) => ({ version, count }))
        .sort((a, b) => (a.version === "unknown" ? 1 : 0) - (b.version === "unknown" ? 1 : 0) || b.count - a.count || compareVersions(b.version, a.version))
      return {
        newPairings: ws(devices, (d) => d.created_at),
        paired: paired.length,
        seen24h: paired.filter((d) => {
          const t = parseTs(d.last_seen_at)
          return t !== null && now.getTime() - t < DAY
        }).length,
        latestFirmware: latest,
        onLatest: latest ? paired.filter((d) => d.firmware_version === latest).length : 0,
        versions,
      }
    }),
    safe("games", async () => {
      const plays = await fetchAll<{ created_at: string }>((f, t) =>
        db.from("flappy_bird_game").select("created_at").gte("created_at", since8).order("created_at").range(f, t)
      )
      const { data: bests, error } = await db.from("game_pet_bests").select("achieved_at").gte("achieved_at", since8)
      if (error) throw new Error(error.message)
      return { plays: ws(plays, (r) => r.created_at), newBests: ws(bests ?? [], (r: any) => r.achieved_at) }
    }),
    safe("kill switches", async () => {
      const { data, error } = await db.from("system_settings").select("withdrawals_enabled, signups_enabled").eq("id", "main").maybeSingle()
      if (error) throw new Error(error.message)
      if (!data) throw new Error("no system_settings row")
      return { withdrawalsEnabled: data.withdrawals_enabled !== false, signupsEnabled: data.signups_enabled !== false }
    }),
    safe("security alerts", async () => {
      const { data, error } = await db.from("withdrawal_audit_logs").select("action").gte("created_at", since24)
      if (error) throw new Error(error.message)
      const referralAlerts = await headCount(db.from("referral_alerts").select("referrer_id", { count: "exact", head: true }).gte("created_at", since24))
      const rows = data ?? []
      return {
        failedWithdrawals: rows.filter((r: any) => r.action === "failed").length,
        queuedForApproval: rows.filter((r: any) => r.action === "queued_for_approval").length,
        referralAlerts,
      }
    }),
    safe("newest users", async () => {
      const { data, error } = await db.from("profiles").select("name, username, email, created_at").neq("status", "deleted").order("created_at", { ascending: false }).limit(5)
      if (error) throw new Error(error.message)
      return (data ?? [])
        .sort((a: any, b: any) => (parseTs(b.created_at) ?? 0) - (parseTs(a.created_at) ?? 0))
        .slice(0, 5)
        .map((p: any): NewestUser => ({ display: userDisplayName(p), isKid: isKidAccountEmail(p.email), createdAt: p.created_at }))
    }),
    safe("newest jobs", async () => {
      const { data, error } = await db.from("posts").select("title, reward, group_id, created_at").is("deleted_at", null).order("created_at", { ascending: false }).limit(5)
      if (error) throw new Error(error.message)
      const posts = (data ?? []).sort((a: any, b: any) => (parseTs(b.created_at) ?? 0) - (parseTs(a.created_at) ?? 0)).slice(0, 5)
      const ids = [...new Set(posts.map((p: any) => p.group_id).filter(Boolean))]
      const names = new Map<string, string>()
      if (ids.length) {
        const { data: groups, error: gErr } = await db.from("groups").select("id, name").in("id", ids)
        if (gErr) throw new Error(gErr.message)
        for (const g of groups ?? []) names.set(g.id, g.name)
      }
      return posts.map((p: any): NewestJob => ({
        title: p.title || "Untitled job",
        reward: Number(p.reward) || 0,
        group: p.group_id ? names.get(p.group_id) ?? "Private group" : null,
        createdAt: p.created_at,
      }))
    }),
    collectAttention(db, now, errors),
  ])

  return {
    now: now.toISOString(),
    newUsers, newFamilies, jobsPosted, fixesSubmitted, fixesApproved, activeUsers, deposits, withdrawals, transfers,
    smsJobs, orders, pets, games, switches, security, newestUsers, newestJobs, attention,
    errors,
  }
}

/** Things waiting on the admin, each linking to its admin page */
async function collectAttention(db: Db, now: Date, errors: string[]): Promise<AttentionItem[]> {
  const item = async (key: string, label: string, href: string, fn: () => Promise<{ count: number; detail?: string }>): Promise<AttentionItem> => {
    try {
      return { key, label, href, ...(await fn()) }
    } catch (error) {
      console.error(`[DAILY SUMMARY] ${label} failed:`, error instanceof Error ? error.message : error)
      errors.push(label)
      return { key, label, href, count: null }
    }
  }
  const oldest = (values: unknown[]) => {
    const ts = values.map(parseTs).filter((t): t is number => t !== null)
    return ts.length ? `oldest waiting ${ageLabel(Math.min(...ts), now)}` : undefined
  }

  return Promise.all([
    item("withdrawals", "Withdrawals awaiting your approval", `${ADMIN_URL}/transactions`, async () => {
      const { data, error } = await db.from("transactions").select("created_at").eq("type", "withdrawal").eq("status", "pending_approval")
      if (error) throw new Error(error.message)
      return { count: data?.length ?? 0, detail: oldest((data ?? []).map((r: any) => r.created_at)) }
    }),
    item("held-deposits", "Deposits held at the balance cap", `${ADMIN_URL}/transactions`, async () => ({
      count: await headCount(db.from("transactions").select("id", { count: "exact", head: true }).eq("held_reason", "balance_cap").eq("status", "pending")),
    })),
    item("to-ship", "Paid pet orders waiting to ship", `${ADMIN_URL}/orders`, async () => {
      // A partial refund leaves the order to ship; a full one cancels it (lib/pet-card-checkout.ts)
      const { data, error } = await db.from("pet_orders").select("paid_at, refunded_usd_cents, amount_paid_usd_cents").eq("payment_status", "paid").in("order_status", TO_SHIP)
      if (error) throw new Error(error.message)
      const rows = (data ?? []).filter((r: any) => !isFullyRefunded(r))
      return { count: rows.length, detail: oldest(rows.map((r: any) => r.paid_at)) }
    }),
    item("disputes", "Open card disputes", `${ADMIN_URL}/orders`, async () => {
      const { data, error } = await db.from("pet_orders").select("dispute_status").not("dispute_status", "is", null)
      if (error) throw new Error(error.message)
      return { count: (data ?? []).filter((r: any) => r.dispute_status && !CLOSED_DISPUTES.has(r.dispute_status)).length }
    }),
    item("referrals", "Referral rewards on hold", `${ADMIN_URL}/referrals`, async () => ({
      count: await headCount(db.from("referral_rewards").select("id", { count: "exact", head: true }).eq("status", "held")),
    })),
    item("reviews", "Fixes waiting for a parent's review", `${ADMIN_URL}/posts`, async () => {
      const { data, error } = await db.from("posts").select("submitted_fix_at").eq("under_review", true).eq("fixed", false).is("deleted_at", null)
      if (error) throw new Error(error.message)
      return { count: data?.length ?? 0, detail: oldest((data ?? []).map((r: any) => r.submitted_fix_at)) }
    }),
  ])
}
