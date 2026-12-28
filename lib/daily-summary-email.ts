/**
 * The admin's "Ganamos Daily Summary" email body. Pure (no server imports):
 * lib/daily-summary.ts gathers the data and sends it.
 *
 * Order, most important first:
 *   1. The books verdict (node vs app), kill switches that are off and alerts
 *   2. Last 24 hours: short bullets by area, with change vs the previous 24 hours
 *   3. Needs your attention, each linking to its admin page
 *   4. Newest users and jobs (kids by username only)
 *   5. Treasury: every balance line
 *
 * Difference = node balance (channel + pending + on-chain + closing-fee
 * reserve) − app balance (everything the app owes or holds). Positive means
 * the node holds more than the app owes (a surplus, safe); negative means
 * the app owes more than the node holds (a shortfall, the dangerous case).
 */
import { escapeHtml, EMAIL_BASE_URL } from "./email-layout"
import {
  delta,
  type CountAndSats,
  type DailyActivity,
  type DeltaTone,
  type WindowStat,
} from "./daily-summary-activity"

/** Differences at or under this many sats count as in sync (in-flight payments, rounding). */
export const BALANCE_TOLERANCE_SATS = 100

/** A surplus over this many sats is worth a look (an unrecorded top-up, or a missing ledger row). */
export const SURPLUS_ALERT_SATS = 10_000

export const sats = (n: number) => `${n.toLocaleString("en-US")} sats`
export const signedSats = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toLocaleString("en-US")} sats`

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"

export const TONES = {
  green: { bg: "#f0fdf4", border: "#16a34a", text: "#15803d" },
  amber: { bg: "#fffbeb", border: "#f59e0b", text: "#b45309" },
  red: { bg: "#fef2f2", border: "#dc2626", text: "#b91c1c" },
  grey: { bg: "#f9fafb", border: "#9ca3af", text: "#374151" },
} as const
export type Tone = keyof typeof TONES

export interface BalanceVerdict {
  tone: Tone
  /** The whole verdict, one line, e.g. "✅ Books balanced: node holds +1,618 sats more than owed" (HTML-safe) */
  headline: string
}

/**
 * The books in one line. `difference` is node − app; null when the node
 * balance couldn't be read.
 */
export function balanceVerdict(
  difference: number | null,
  opts: { nodeError?: string; tolerance?: number; surplusAlert?: number } = {}
): BalanceVerdict {
  const tolerance = opts.tolerance ?? BALANCE_TOLERANCE_SATS
  const surplusAlert = opts.surplusAlert ?? SURPLUS_ALERT_SATS
  if (difference === null || opts.nodeError) {
    return { tone: "grey", headline: `⚠️ Node unreachable: books not checked${opts.nodeError ? ` (${escapeHtml(opts.nodeError)})` : ""}` }
  }
  if (difference < -tolerance) return { tone: "red", headline: `⚠️ Shortfall: app owes ${sats(-difference)} more than the node holds` }
  if (Math.abs(difference) <= tolerance) {
    return { tone: "green", headline: `✅ Books balanced: in sync${difference ? ` (node ${signedSats(difference)})` : ""}` }
  }
  // A surplus over the threshold: nobody is short, but usually an unrecorded top-up or a missing ledger row
  if (difference > surplusAlert) return { tone: "amber", headline: `🟡 Large surplus: node holds ${signedSats(difference)} more than owed` }
  return { tone: "green", headline: `✅ Books balanced: node holds ${signedSats(difference)} more than owed` }
}

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

const num = (n: number) => n.toLocaleString("en-US")
const avg = (n: number) => (n === 0 ? "0" : n < 10 && !Number.isInteger(n) ? n.toFixed(1) : Math.round(n).toLocaleString("en-US"))
const usd = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`

const h2 = (text: string) =>
  `<h2 style="margin:28px 0 10px;font-size:13px;line-height:1.3;font-weight:800;color:#6b7280;text-transform:uppercase;letter-spacing:0.06em;">${text}</h2>`

function box(tone: Tone, html: string) {
  const t = TONES[tone]
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px;border-collapse:separate;"><tr><td style="background:${t.bg};border-left:5px solid ${t.border};border-radius:10px;padding:12px 16px;font-family:${FONT};font-size:15px;line-height:1.5;color:#374151;">${html}</td></tr></table>`
}

export function detailsTable(rows: Array<[string, string]>): string {
  const body = rows
    .map(
      ([label, value], i) => `<tr>
        <td style="padding:10px 12px 10px 0;${i ? "border-top:1px solid #e5e7eb;" : ""}font-size:14px;font-weight:700;color:#111827;vertical-align:top;width:42%;">${label}</td>
        <td style="padding:10px 0;${i ? "border-top:1px solid #e5e7eb;" : ""}font-size:14px;color:#374151;vertical-align:top;word-break:break-word;">${value}</td>
      </tr>`
    )
    .join("")
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px;border-collapse:collapse;font-family:${FONT};">${body}</table>`
}

/** "3 hours ago" */
export function ago(iso: string, now: Date): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ""
  const ms = Math.max(0, now.getTime() - t)
  const min = Math.floor(ms / 60_000)
  if (min < 60) return `${min}m ago`
  const h = Math.floor(min / 60)
  if (h < 48) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

export interface Bullet {
  /** HTML after the bold number, e.g. "new users (1 parent, 1 kid)" */
  label: string
  /** null: couldn't be read (shown as n/a) */
  value: number | null
  /** Windowed metrics get a delta and the 7-day average */
  stat?: WindowStat
  tone?: DeltaTone
  /** Hidden when 0 today and 0 the day before (or just 0, without a stat) */
  hideWhenQuiet?: boolean
  /** A bullet that is only text (the firmware line) */
  html?: string
}

export interface BulletGroup {
  heading: string
  bullets: Bullet[]
}

const count = (label: string, m: WindowStat | null, tone?: DeltaTone): Bullet => ({ label, value: m ? m.last24 : null, stat: m ?? undefined, tone, hideWhenQuiet: true })
const money = (one: string, many: string, m: CountAndSats | null, satsLabel: string, tone?: DeltaTone): Bullet => ({
  label: m ? `${m.count.last24 === 1 ? one : many}${m.sats.last24 ? ` · ${sats(m.sats.last24)}${satsLabel ? ` ${satsLabel}` : ""}` : ""}` : many,
  value: m ? m.count.last24 : null,
  stat: m?.count,
  tone,
  hideWhenQuiet: true,
})

/** Whether a bullet has nothing to say today */
export function isQuiet(b: Bullet): boolean {
  if (b.html !== undefined || b.value === null || !b.hideWhenQuiet) return false
  return b.stat ? b.stat.last24 === 0 && b.stat.prev24 === 0 : b.value === 0
}

export function activityGroups(a: DailyActivity): BulletGroup[] {
  const u = a.newUsers
  const users: Bullet = u
    ? {
        label: `new ${u.adults.last24 + u.kids.last24 === 1 ? "user" : "users"} (${plural(u.adults.last24, "parent")}, ${plural(u.kids.last24, "kid")})`,
        value: u.adults.last24 + u.kids.last24,
        stat: { last24: u.adults.last24 + u.kids.last24, prev24: u.adults.prev24 + u.kids.prev24, avg7: u.adults.avg7 + u.kids.avg7 },
        hideWhenQuiet: true,
      }
    : { label: "new users", value: null }
  const fam = a.newFamilies
  const sms = a.smsJobs
  const o = a.orders
  const p = a.pets
  const g = a.games

  const orderBits = o ? [`${num(o.card)} card, ${num(o.bitcoin)} bitcoin`, o.usdCents ? usd(o.usdCents) : "", o.sats ? sats(o.sats) : ""].filter(Boolean).join(" · ") : ""
  const satoshiPet: Bullet[] = [
    { ...count(o?.paid.last24 === 1 ? "pet order" : "pet orders", o?.paid ?? null), label: `${o?.paid.last24 === 1 ? "pet order" : "pet orders"}${o && o.paid.last24 ? ` (${orderBits})` : ""}` },
  ]
  if (o?.refunds) satoshiPet.push({ label: `<span style="color:#b91c1c;">order ${o.refunds === 1 ? "refund" : "refunds"}</span>`, value: o.refunds })
  satoshiPet.push(count(p?.newPairings.last24 === 1 ? "pet paired" : "pets paired", p?.newPairings ?? null))
  if (p && p.paired) satoshiPet.push({ label: `of ${num(p.paired)} pets online today`, value: p.seen24h })
  satoshiPet.push({ ...count(g?.plays.last24 === 1 ? "game play" : "game plays", g?.plays ?? null), label: `${g?.plays.last24 === 1 ? "game play" : "game plays"}${g?.newBests.last24 ? ` · ${plural(g.newBests.last24, "new pet best")}` : ""}` })
  if (p && p.paired) satoshiPet.push({ label: "", value: 0, html: `Firmware: ${firmwareLine(p)}` })

  return [
    {
      heading: "People",
      bullets: [users, count(fam?.last24 === 1 ? "new family" : "new families", fam), { label: "active users", value: a.activeUsers, hideWhenQuiet: true }],
    },
    {
      heading: "Jobs",
      bullets: [
        money("job posted", "jobs posted", a.jobsPosted, "offered"),
        count(a.fixesSubmitted?.last24 === 1 ? "fix submitted" : "fixes submitted", a.fixesSubmitted),
        money("fix approved", "fixes approved", a.fixesApproved, "paid out"),
        { ...count("jobs texted in", sms?.received ?? null), label: `${sms?.received.last24 === 1 ? "job" : "jobs"} texted in${sms?.posted.last24 ? ` (${num(sms.posted.last24)} posted)` : ""}` },
      ],
    },
    {
      heading: "Money",
      bullets: [
        money("deposit", "deposits", a.deposits, ""),
        money("withdrawal", "withdrawals", a.withdrawals, "", "neutral"),
        money("transfer between users", "transfers between users", a.transfers, "", "neutral"),
      ],
    },
    { heading: "Satoshi Pet", bullets: satoshiPet },
  ]
}

function bulletHtml(b: Bullet): string {
  if (b.html !== undefined) return b.html
  if (b.value === null) return `<span style="color:#9ca3af;"><strong>n/a</strong> ${b.label}</span>`
  let tail = ""
  if (b.stat) {
    const d = delta(b.stat, b.tone)
    tail = ` <span style="font-size:12px;color:${d.color};white-space:nowrap;">${d.short}</span><span style="font-size:12px;color:#9ca3af;white-space:nowrap;"> · 7d avg ${avg(b.stat.avg7)}</span>`
  }
  return `<strong style="color:#111827;">${num(b.value)}</strong> ${b.label}${tail}`
}

export function groupsHtml(groups: BulletGroup[]): string {
  return groups
    .map((g) => {
      const shown = g.bullets.filter((b) => !isQuiet(b))
      const hasNews = shown.some((b) => b.html === undefined)
      const items = hasNews
        ? `<ul style="margin:0 0 6px;padding:0 0 0 20px;">${shown.map((b) => `<li style="margin:0 0 3px;font-size:14px;line-height:1.5;color:#374151;">${bulletHtml(b)}</li>`).join("")}</ul>`
        : `<p style="margin:0 0 6px;font-size:14px;color:#9ca3af;">Quiet day</p>${shown.length ? `<ul style="margin:0 0 6px;padding:0 0 0 20px;">${shown.map((b) => `<li style="margin:0 0 3px;font-size:13px;line-height:1.5;color:#6b7280;">${bulletHtml(b)}</li>`).join("")}</ul>` : ""}`
      return `<div style="margin:12px 0 2px;font-size:14px;font-weight:800;color:#111827;font-family:${FONT};">${g.heading}</div><div style="font-family:${FONT};">${items}</div>`
    })
    .join("")
}

/** "1 of 13 pets on 0.1.32 (latest) · 0.1.24 ×4 · unknown ×5" */
export function firmwareLine(p: NonNullable<DailyActivity["pets"]>): string {
  const head = p.latestFirmware ? `<strong>${num(p.onLatest)} of ${num(p.paired)}</strong> pets on ${escapeHtml(p.latestFirmware)} (latest)` : `${num(p.paired)} paired pets`
  const rest = p.versions
    .filter((v) => v.version !== p.latestFirmware)
    .map((v) => `${escapeHtml(v.version)} ×${v.count}`)
  return [head, ...rest].join(" · ")
}

function alertsBlock(a: DailyActivity | undefined, apiHealth: DailySummaryLike["apiHealth"]): string {
  const red: string[] = []
  const amber: string[] = []
  const s = a?.switches
  if (s && !s.withdrawalsEnabled) red.push(`🛑 <strong>Withdrawals are OFF</strong> (kill switch). Users can't withdraw.`)
  if (s && !s.signupsEnabled) red.push(`🛑 <strong>Signups are OFF</strong> (kill switch). New users can't join.`)
  if (a && !s) amber.push("Kill switches: n/a (couldn't read system settings)")
  const sec = a?.security
  if (sec?.failedWithdrawals) amber.push(`${plural(sec.failedWithdrawals, "withdrawal")} failed in the last 24h`)
  if (sec?.queuedForApproval) amber.push(`${plural(sec.queuedForApproval, "withdrawal")} held for approval in the last 24h`)
  if (sec?.referralAlerts) amber.push(`<a href="${EMAIL_BASE_URL}/admin/referrals" style="color:#b45309;">${plural(sec.referralAlerts, "referral alert")}</a> (a referrer over the daily limit)`)
  if (a && !sec) amber.push("Security alerts: n/a")
  for (const [name, h] of Object.entries(apiHealth ?? {})) {
    if (name !== "voltage" && h && h.status !== "online") {
      const label = name === "groq" ? "Groq (AI review)" : name === "resend" ? "Resend (email)" : escapeHtml(name)
      // The reason, short, so the email says what to fix
      const why = h.error ? ` <span style="color:#9ca3af;">(${escapeHtml(h.error.replace(/\s+/g, " ").slice(0, 140))})</span>` : ""
      amber.push(`${label} is ${escapeHtml(h.status)}${why}`)
    }
  }

  const parts: string[] = []
  if (red.length) parts.push(box("red", red.join("<br>")))
  if (amber.length) parts.push(box("amber", amber.map((l) => `⚠️ ${l}`).join("<br>")))
  if (!parts.length && s) {
    parts.push(`<p style="margin:0 0 12px;font-size:13px;color:#6b7280;">Withdrawals on · Signups on · No security alerts in the last 24h</p>`)
  }
  return parts.join("")
}

function attentionBlock(a: DailyActivity): string {
  const items = a.attention.filter((i) => i.count === null || i.count > 0)
  if (!items.length) return box("green", "✅ Nothing is waiting on you.")
  const rows = items
    .map((i, idx) => {
      const badge =
        i.count === null
          ? `<span style="display:inline-block;min-width:28px;padding:3px 8px;border-radius:999px;background:#f3f4f6;color:#6b7280;font-size:13px;font-weight:800;text-align:center;">n/a</span>`
          : `<span style="display:inline-block;min-width:28px;padding:3px 8px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:15px;font-weight:800;text-align:center;">${num(i.count)}</span>`
      return `<tr>
        <td style="padding:10px 10px 10px 0;${idx ? "border-top:1px solid #e5e7eb;" : ""}width:44px;vertical-align:top;">${badge}</td>
        <td style="padding:10px 0;${idx ? "border-top:1px solid #e5e7eb;" : ""}font-size:15px;line-height:1.4;color:#111827;vertical-align:top;">
          <strong>${i.label}</strong>${i.detail ? `<div style="font-size:13px;color:#6b7280;">${escapeHtml(i.detail)}</div>` : ""}
        </td>
        <td align="right" style="padding:10px 0 10px 8px;${idx ? "border-top:1px solid #e5e7eb;" : ""}white-space:nowrap;vertical-align:top;font-size:14px;"><a href="${i.href}" style="color:#b45309;font-weight:700;text-decoration:none;">Open →</a></td>
      </tr>`
    })
    .join("")
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px;border-collapse:collapse;font-family:${FONT};">${rows}</table>`
}

function listBlock(rows: Array<{ main: string; meta: string; when: string }>, empty: string): string {
  if (!rows.length) return `<p style="margin:0 0 8px;font-size:14px;color:#6b7280;">${empty}</p>`
  const body = rows
    .map(
      (r, i) => `<tr>
        <td style="padding:8px 8px 8px 0;${i ? "border-top:1px solid #f3f4f6;" : ""}font-size:14px;line-height:1.4;color:#111827;vertical-align:top;">${r.main}${r.meta ? `<div style="font-size:12px;color:#6b7280;">${r.meta}</div>` : ""}</td>
        <td align="right" style="padding:8px 0;${i ? "border-top:1px solid #f3f4f6;" : ""}font-size:12px;color:#9ca3af;white-space:nowrap;vertical-align:top;">${r.when}</td>
      </tr>`
    )
    .join("")
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px;border-collapse:collapse;font-family:${FONT};">${body}</table>`
}

// ---------------------------------------------------------------------------
// The whole body
// ---------------------------------------------------------------------------

/** The parts of DailySummaryData the body reads (kept structural to avoid a server import) */
export interface DailySummaryLike {
  apiHealth?: Record<string, { status: string; error?: string } | undefined>
  activity?: DailyActivity
}

export interface SummaryBodyInput {
  verdict: BalanceVerdict
  treasuryRows: Array<[string, string]>
  activity?: DailyActivity
  apiHealth?: DailySummaryLike["apiHealth"]
  now: Date
}

/** The HTML blocks of the email, in order (rendered inside the shared Ganamos layout) */
export function summaryBlocks({ verdict, treasuryRows, activity: a, apiHealth, now }: SummaryBodyInput): string[] {
  const blocks: string[] = []
  blocks.push(box(verdict.tone, `<strong style="color:${TONES[verdict.tone].text};">${verdict.headline}</strong>`))
  blocks.push(alertsBlock(a, apiHealth))

  if (a) {
    blocks.push(h2("Last 24 hours"))
    blocks.push(groupsHtml(activityGroups(a)))

    blocks.push(h2("Needs your attention"))
    blocks.push(attentionBlock(a))

    blocks.push(h2("Newest users"))
    blocks.push(
      a.newestUsers
        ? listBlock(
            a.newestUsers.map((u) => ({ main: escapeHtml(u.display), meta: u.isKid ? "Kid account" : "", when: ago(u.createdAt, now) })),
            "No users yet."
          )
        : `<p style="margin:0 0 8px;font-size:14px;color:#9ca3af;">n/a</p>`
    )
    blocks.push(h2("Newest jobs"))
    blocks.push(
      a.newestJobs
        ? listBlock(
            a.newestJobs.map((j) => ({
              main: escapeHtml(j.title),
              meta: `${sats(j.reward)} · ${j.group ? escapeHtml(j.group) : "Public"}`,
              when: ago(j.createdAt, now),
            })),
            "No jobs yet."
          )
        : `<p style="margin:0 0 8px;font-size:14px;color:#9ca3af;">n/a</p>`
    )
  }

  blocks.push(h2("Treasury"))
  blocks.push(detailsTable(treasuryRows))

  if (a?.errors.length) {
    blocks.push(`<p style="margin:8px 0 0;font-size:12px;color:#9ca3af;">Couldn't read: ${a.errors.map(escapeHtml).join(", ")}. Those show as n/a.</p>`)
  }
  return blocks
}

/** Inbox preview: the verdict, then the day's headline numbers */
export function summaryPreheader(verdict: BalanceVerdict, a?: DailyActivity): string {
  const bits = [verdict.headline]
  if (a) {
    const n = (m: WindowStat | null | undefined, one: string, many?: string) => (m ? plural(m.last24, one, many) : null)
    const users = a.newUsers ? a.newUsers.adults.last24 + a.newUsers.kids.last24 : null
    if (users !== null) bits.push(plural(users, "new user"))
    bits.push(...[n(a.jobsPosted?.count, "job"), n(a.fixesApproved?.count, "fix", "fixes")].filter((x): x is string => !!x))
    if (a.switches && !a.switches.withdrawalsEnabled) bits.unshift("Withdrawals OFF")
  }
  return bits.join(" · ")
}
