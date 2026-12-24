/**
 * The weekly family digest email (approved design): the shell of
 * lib/email-layout.ts renderEmail() (green band, wordmark, 600px card,
 * footer) with the digest's own body: family totals, the "Feather in your
 * cap" box for the top earner(s), then each kid (most sats first) with their
 * jobs, sats, dollars and any new high score.
 *
 * Pictures are static files in public/email/digest (drawn by
 * scripts/gen-weekly-digest-images.py). No ids or emails go in the HTML: the
 * "Turn it off" link carries an opaque token.
 */
import {
  EMAIL_BASE_URL,
  EMAIL_GREEN,
  GMAIL_DARK_MODE_CSS,
  MOBILE_BUTTON_CSS,
  escapeHtml,
  whiteText,
} from "@/lib/email-layout"
import type { DigestKid, FamilyWeekStats } from "@/lib/weekly-digest"

export interface DigestEmailOptions {
  /** The parent's own "Turn it off" link */
  unsubscribeUrl: string
  baseUrl?: string
}

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** 48000 → "48k", 1500 → "1.5k", 800 → "800", 1250000 → "1.25M" */
export function shortSats(sats: number): string {
  const n = Math.max(0, Math.round(sats))
  const trim = (v: number, digits: number) => v.toFixed(digits).replace(/\.?0+$/, "")
  if (n >= 1_000_000) return `${trim(n / 1_000_000, 2)}M`
  if (n >= 100_000) return `${Math.floor(n / 1000)}k`
  if (n >= 1000) return `${trim(n / 1000, 1)}k`
  return String(n)
}

export function formatUsd(usd: number): string {
  return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/** "Dec 14 – 20", or "Nov 30 – Dec 6" across months */
export function weekLabel(weekStart: string, weekEnd: string): string {
  const [, m1, d1] = weekStart.split("-").map(Number)
  const [, m2, d2] = weekEnd.split("-").map(Number)
  return m1 === m2 ? `${MONTHS[m1 - 1]} ${d1} – ${d2}` : `${MONTHS[m1 - 1]} ${d1} – ${MONTHS[m2 - 1]} ${d2}`
}

/** "Ava", "Ava and Leo", "Ava, Leo and Mia" */
function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ""
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** "Your family's week: 9 jobs, 48k sats" */
export function weeklyDigestSubject(stats: FamilyWeekStats): string {
  return `Your family's week: ${plural(stats.totalJobs, "job", "jobs")}, ${shortSats(stats.totalSats)} sats`
}

/** Inbox preview: who got the feather, or a plain line when nobody earned */
export function weeklyDigestPreheader(stats: FamilyWeekStats): string {
  const winners = stats.kids.filter((k) => k.topEarner).map((k) => k.name)
  if (!winners.length) return "Here's what your family did this week."
  if (winners.length === 1) return `${winners[0]} earned the most and got a feather for their pet's cap.`
  return `${joinNames(winners)} tied for the most and each got a feather for their pet's cap.`
}

function totalsTable(stats: FamilyWeekStats): string {
  const cell = (value: string, label: string, color: string, middle = false) => `
              <td width="${middle ? 34 : 33}%" align="center" style="padding:16px 6px;${middle ? "border-left:1px solid #e5e7eb;border-right:1px solid #e5e7eb;" : ""}">
                <div class="stat-num" style="font-size:26px;line-height:1.1;font-weight:800;color:${color};">${value}</div>
                <div style="margin-top:4px;font-size:13px;color:#6b7280;">${label}</div>
              </td>`
  const cells = [
    cell(String(stats.totalJobs), stats.totalJobs === 1 ? "job done" : "jobs done", "#111827"),
    cell(shortSats(stats.totalSats), "sats earned", EMAIL_GREEN, stats.totalUsd !== null),
  ]
  if (stats.totalUsd !== null) cells.push(cell(formatUsd(stats.totalUsd), "in dollars", "#111827"))
  return `
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;border-collapse:separate;border-spacing:0;background:#f9fafb;border-radius:12px;">
            <tr>${cells.join("")}
            </tr>
          </table>`
}

function awardBox(kid: DigestKid, tied: boolean, last: boolean, base: string): string {
  const name = escapeHtml(kid.name)
  const kind = kid.petKind ?? "cat"
  const line = tied
    ? `${name} tied for the most this week and got a feather for their pet's cap.`
    : `${name} earned the most this week and got a feather for their pet's cap.`
  return `
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 ${last ? 32 : 16}px;background:#fffbeb;border:1px solid #fde68a;border-radius:12px;">
            <tr>
              <td class="award-img" width="140" style="padding:14px 0 10px 14px;vertical-align:middle;">
                <img src="${base}/email/digest/feather-award-${kind}.gif" alt="${kid.petKind ? `${name}'s ${kind}` : "A pet"} wearing a gold feather" width="123" height="107" style="display:inline-block;width:123px;height:107px;border:0;image-rendering:pixelated;">
              </td>
              <td class="award-txt" style="padding:16px 20px 16px 6px;vertical-align:middle;">
                <div style="font-size:12px;font-weight:700;color:#b45309;">Top earner</div>
                <div style="margin:2px 0 6px;font-size:20px;line-height:1.25;font-weight:800;color:#111827;">A feather in ${name}'s cap</div>
                <div style="font-size:15px;line-height:1.5;color:#374151;">${line}</div>
              </td>
            </tr>
          </table>`
}

/** Display size of each pet picture (the device frames are 60x51, the bunny and owl 50x50) */
function petSize(kind: string): [number, number] {
  return kind === "bunny" || kind === "owl" ? [50, 50] : [60, 51]
}

function kidSection(kid: DigestKid, base: string): string {
  const name = escapeHtml(kid.name)
  const empty = kid.jobCount === 0
  const [pw, ph] = petSize(kid.petKind ?? "")
  const pet = kid.petKind
    ? `<img src="${base}/email/digest/pet-${kid.petKind}.png" alt="" width="${pw}" height="${ph}" style="display:block;width:${pw}px;height:${ph}px;border:0;image-rendering:pixelated;${empty ? "opacity:0.4;" : ""}">`
    : ""
  const feather = kid.topEarner
    ? ` <img src="${base}/email/digest/feather-icon.png" alt="feather" width="12" height="18" style="display:inline-block;width:12px;height:18px;border:0;vertical-align:-2px;image-rendering:pixelated;">`
    : ""
  const summary = empty
    ? `<strong style="color:#111827;">0 jobs</strong> &middot; <span style="color:#6b7280;">0 sats</span>`
    : `<strong style="color:#111827;">${plural(kid.jobCount, "job", "jobs")}</strong> &middot; <strong style="color:${EMAIL_GREEN};">${shortSats(kid.sats)} sats</strong>${
        kid.usd !== null ? ` <span style="color:#6b7280;">(${formatUsd(kid.usd)})</span>` : ""
      }`

  const parts: string[] = [
    `
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 ${empty ? 10 : 8}px;">
            <tr>
              <td width="74" style="vertical-align:top;padding:0 14px 0 0;">
                ${pet}
              </td>
              <td style="vertical-align:top;">
                <div style="font-size:20px;line-height:1.25;font-weight:800;color:#111827;">${name}${feather}</div>
                <div style="margin-top:2px;font-size:15px;line-height:1.5;color:#374151;">${summary}</div>
              </td>
            </tr>
          </table>`,
  ]

  for (const hs of kid.highScores) {
    parts.push(`
          <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 10px;">
            <tr><td style="background:#fef3c7;border-radius:999px;padding:5px 12px 5px 9px;font-size:13px;line-height:1.3;color:#92400e;white-space:nowrap;">
              <img src="${base}/email/digest/trophy.png" alt="" width="12" height="12" style="display:inline-block;width:12px;height:12px;border:0;vertical-align:-1px;image-rendering:pixelated;">&nbsp; <strong>New high score</strong> &middot; ${escapeHtml(hs.gameName)}, ${hs.score}
            </td></tr>
          </table>`)
  }

  if (empty) {
    parts.push(`
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 28px;">
            <tr><td align="center" style="padding:16px;border:1px dashed #d1d5db;border-radius:10px;font-size:15px;line-height:1.5;color:#6b7280;">
              No jobs this week. <a href="${base}/post/new" style="color:${EMAIL_GREEN};font-weight:700;text-decoration:none;white-space:nowrap;">Post one for ${name} &rarr;</a>
            </td></tr>
          </table>`)
  } else {
    const rows = kid.jobs
      .map((j, i) => {
        const last = i === kid.jobs.length - 1
        const b = `border-top:1px solid #f3f4f6;${last ? "border-bottom:1px solid #f3f4f6;" : ""}`
        return `
            <tr><td${i === 0 ? ' width="16"' : ""} style="padding:9px 0;${b}color:${EMAIL_GREEN};font-size:15px;vertical-align:top;">&bull;</td><td style="padding:9px 8px 9px 0;${b}font-size:15px;line-height:1.4;color:#374151;">${escapeHtml(j.title)}</td><td align="right" style="padding:9px 0;${b}font-size:15px;line-height:1.4;white-space:nowrap;vertical-align:top;"><strong style="color:#111827;">${shortSats(j.sats)} sats</strong>${
              j.usd !== null ? ` <span style="color:#6b7280;">${formatUsd(j.usd)}</span>` : ""
            }</td></tr>`
      })
      .join("")
    parts.push(`
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 28px;border-collapse:collapse;">${rows}
          </table>`)
  }
  return parts.join("")
}

export function renderWeeklyDigestEmail(stats: FamilyWeekStats, options: DigestEmailOptions): string {
  const base = options.baseUrl ?? EMAIL_BASE_URL
  const winners = stats.kids.filter((k) => k.topEarner)
  const title = "Your family's week"
  const body = [
    `
          <h1 style="margin:0 0 4px;font-size:30px;line-height:1.2;font-weight:800;color:#111827;letter-spacing:-0.01em;">${title}</h1>
          <p style="margin:0 0 24px;font-size:16px;line-height:1.5;color:#6b7280;">${weekLabel(stats.weekStart, stats.weekEnd)}</p>`,
    totalsTable(stats),
    ...winners.map((k, i) => awardBox(k, winners.length > 1, i === winners.length - 1, base)),
    ...stats.kids.map((k) => kidSection(k, base)),
    `
          <table role="presentation" class="email-btn-table" cellpadding="0" cellspacing="0" style="margin:4px 0 28px;">
            <tr><td align="center" style="border-radius:10px;background:${EMAIL_GREEN};">
              <a href="${base}/dashboard" class="email-btn" style="display:inline-block;padding:14px 28px;font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;">${whiteText("Open Ganamos")}</a>
            </td></tr>
          </table>`,
  ].join("")

  const mobileCss =
    "@media only screen and (max-width:600px) {" +
    " .pad { padding-left:20px !important; padding-right:20px !important; }" +
    " .award-img { display:block !important; width:auto !important; padding:0 0 4px !important; text-align:center !important; }" +
    " .award-txt { display:block !important; width:auto !important; padding:0 18px 18px !important; text-align:center !important; }" +
    " .stat-num { font-size:22px !important; }" +
    " }"

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light">
  <title>${title}</title>
  <style>${GMAIL_DARK_MODE_CSS} ${MOBILE_BUTTON_CSS} ${mobileCss}</style>
</head>
<body class="body" style="margin:0;padding:0;background:#f3f4f6;font-family:${FONT};">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(weeklyDigestPreheader(stats))}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;">
    <tr><td align="center" style="padding:24px 12px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:14px;overflow:hidden;">
        <tr><td align="center" style="background:${EMAIL_GREEN};padding:18px 24px 14px;">
          <a href="${base}" style="text-decoration:none;">
            <img src="${base}/email/logo-wordmark.png" alt="Ganamos!" width="150" height="66" style="display:block;width:150px;height:66px;border:0;">
          </a>
        </td></tr>
        <tr><td class="pad" style="padding:36px 32px 8px;font-family:${FONT};">${body}
        </td></tr>
        <tr><td class="pad" style="padding:20px 32px 28px;border-top:1px solid #f3f4f6;font-family:${FONT};font-size:13px;line-height:1.6;color:#6b7280;">
          Your weekly family digest, sent Sundays. <a href="${escapeHtml(options.unsubscribeUrl)}" style="color:${EMAIL_GREEN};text-decoration:none;">Turn it off</a><br>
          This is an automated notification from <a href="${base}" style="color:${EMAIL_GREEN};text-decoration:none;">Ganamos</a>.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`
}
