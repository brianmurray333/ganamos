/**
 * The admin's "Ganamos Daily Summary" email body. Pure (no server imports):
 * lib/daily-summary.ts gathers the data and sends it.
 *
 * Order, most important first:
 *   1. The books verdict (node vs app), kill switches that are off and alerts
 *   2. Last 24 hours: big-number tiles with change vs the previous 24 hours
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
  /** One line, e.g. "✅ Books balanced: node holds +1,618 sats more than owed" */
  headline: string
  detail: string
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
    return {
      tone: "grey",
      headline: "⚠️ Node unreachable: books not checked",
      detail: `${opts.nodeError ? `${escapeHtml(opts.nodeError)}. ` : ""}The node balance couldn't be read, so it isn't compared against the app.`,
    }
  }
  if (difference < -tolerance) {
    return {
      tone: "red",
      headline: `⚠️ Shortfall: app owes ${sats(-difference)} more than the node holds`,
      detail: "Users are owed more than the node has. The node balance is the source of truth: find the missing sats.",
    }
  }
  if (Math.abs(difference) <= tolerance) {
    return {
      tone: "green",
      headline: `✅ Books balanced: in sync${difference ? ` (node ${signedSats(difference)})` : ""}`,
      detail: `The node holds what the app owes, within ${sats(tolerance)}.`,
    }
  }
  if (difference > surplusAlert) {
    return {
      tone: "amber",
      headline: `🟡 Large surplus: node holds ${signedSats(difference)} more than owed`,
      detail: `Nobody is short, but a surplus over ${sats(surplusAlert)} usually means an unrecorded top-up (add an operator credit) or a missing ledger row.`,
    }
  }
  return {
    tone: "green",
    headline: `✅ Books balanced: node holds ${signedSats(difference)} more than owed`,
    detail: "Everyone is covered. A small surplus is normal (routing fees, rounding).",
  }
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

function box(tone: Tone, html: string, big = false) {
  const t = TONES[tone]
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px;border-collapse:separate;"><tr><td style="background:${t.bg};border-left:5px solid ${t.border};border-radius:10px;padding:${big ? "16px 18px" : "12px 16px"};font-family:${FONT};font-size:15px;line-height:1.5;color:#374151;">${html}</td></tr></table>`
}

export interface Tile {
  label: string
  /** null: couldn't be read */
  value: number | null
  /** Shown under the number, e.g. "2 parents · 1 kid" */
  sub?: string
  stat?: WindowStat
  tone?: DeltaTone
}

function tileCell(tile: Tile | undefined, side: "left" | "right") {
  const pad = side === "left" ? "padding:0 6px 12px 0;" : "padding:0 0 12px 6px;"
  if (!tile) return `<td width="50%" style="${pad}"></td>`
  const na = tile.value === null
  let deltaHtml = ""
  if (!na && tile.stat) {
    const d = delta(tile.stat, tile.tone)
    deltaHtml = `<div style="margin-top:6px;font-size:12px;line-height:1.4;"><span style="color:${d.color};font-weight:700;">${d.text}</span><span style="color:#9ca3af;"> · 7d avg ${avg(tile.stat.avg7)}</span></div>`
  }
  return `<td width="50%" style="${pad}vertical-align:top;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;"><tr><td style="border:1px solid #e5e7eb;border-radius:12px;padding:12px 14px;font-family:${FONT};">
      <div style="font-size:12px;font-weight:700;color:#6b7280;text-transform:uppercase;letter-spacing:0.04em;">${tile.label}</div>
      <div style="margin-top:2px;font-size:32px;line-height:1.15;font-weight:800;color:${na ? "#9ca3af" : "#111827"};">${na ? "n/a" : num(tile.value as number)}</div>
      ${tile.sub && !na ? `<div style="font-size:13px;line-height:1.4;color:#374151;">${tile.sub}</div>` : ""}
      ${deltaHtml}
    </td></tr></table>
  </td>`
}

export function tilesGrid(tiles: Tile[]): string {
  const rows: string[] = []
  for (let i = 0; i < tiles.length; i += 2) rows.push(`<tr>${tileCell(tiles[i], "left")}${tileCell(tiles[i + 1], "right")}</tr>`)
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">${rows.join("")}</table>`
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

const countTile = (label: string, m: WindowStat | null, sub?: string, tone?: DeltaTone): Tile => ({
  label,
  value: m ? m.last24 : null,
  stat: m ?? undefined,
  sub,
  tone,
})

const moneyTile = (label: string, m: CountAndSats | null, satsLabel: string, tone?: DeltaTone): Tile => ({
  label,
  value: m ? m.count.last24 : null,
  stat: m?.count,
  sub: m ? `${sats(m.sats.last24)} ${satsLabel}` : undefined,
  tone,
})

export function activityTiles(a: DailyActivity): Tile[] {
  const users = a.newUsers
  const tiles: Tile[] = [
    users
      ? {
          label: "New users",
          value: users.adults.last24 + users.kids.last24,
          sub: `${plural(users.adults.last24, "parent/adult", "parents/adults")} · ${plural(users.kids.last24, "kid")}`,
          stat: {
            last24: users.adults.last24 + users.kids.last24,
            prev24: users.adults.prev24 + users.kids.prev24,
            avg7: users.adults.avg7 + users.kids.avg7,
          },
        }
      : { label: "New users", value: null },
    countTile("New families", a.newFamilies),
    moneyTile("Jobs posted", a.jobsPosted, "offered"),
    countTile("Fixes submitted", a.fixesSubmitted),
    moneyTile("Fixes approved", a.fixesApproved, "paid out"),
    { label: "Active users", value: a.activeUsers, sub: "made a payment, job or fix" },
    moneyTile("Deposits", a.deposits, "in"),
    moneyTile("Withdrawals", a.withdrawals, "out", "neutral"),
    moneyTile("Transfers", a.transfers, "between users", "neutral"),
    countTile("Jobs by text", a.smsJobs?.received ?? null, a.smsJobs ? `${num(a.smsJobs.posted.last24)} posted` : undefined),
  ]
  const o = a.orders
  const orderBits = o
    ? [
        `${num(o.card)} card · ${num(o.bitcoin)} bitcoin`,
        [o.usdCents ? usd(o.usdCents) : "", o.sats ? sats(o.sats) : ""].filter(Boolean).join(" + "),
        o.refunds ? `<span style="color:#b91c1c;">${plural(o.refunds, "refund")}</span>` : "",
      ].filter(Boolean)
    : []
  tiles.push(countTile("Pet orders", o?.paid ?? null, orderBits.join("<br>")))
  const p = a.pets
  tiles.push(countTile("Pets paired", p?.newPairings ?? null, p ? `${num(p.seen24h)} of ${num(p.paired)} pets online today` : undefined))
  const g = a.games
  tiles.push(countTile("Game plays", g?.plays ?? null, g ? plural(g.newBests.last24, "new pet best") : undefined))
  return tiles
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
    if (name !== "voltage" && h && h.status !== "online") amber.push(`${name === "groq" ? "Groq (AI review)" : name === "resend" ? "Resend (email)" : escapeHtml(name)} is ${escapeHtml(h.status)}`)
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
  const t = TONES[verdict.tone]
  blocks.push(
    box(
      verdict.tone,
      `<div style="font-size:19px;line-height:1.35;font-weight:800;color:${t.text};">${verdict.headline}</div><div style="margin-top:4px;font-size:14px;color:#374151;">${verdict.detail}</div>`,
      true
    )
  )
  blocks.push(alertsBlock(a, apiHealth))

  if (a) {
    blocks.push(h2("Last 24 hours"))
    blocks.push(tilesGrid(activityTiles(a)))
    if (a.pets) blocks.push(`<p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#374151;"><strong>Pet firmware:</strong> ${firmwareLine(a.pets)}</p>`)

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
