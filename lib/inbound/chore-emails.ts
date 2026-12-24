/**
 * Replies to an emailed chore (app/api/inbound/email), in the app's email
 * layout. Sent only to the account's own email (outcome.parentEmail).
 *
 * Threading: with the inbound Message-ID we set In-Reply-To / References
 * (Resend passes custom headers through) and reply as "Re: <their subject>",
 * which is what Gmail also needs to keep it in the same conversation.
 * Without one: "Posted: <title>" / "Not posted: <title>".
 */
import { EMAIL_BASE_URL, escapeHtml, renderEmail } from "@/lib/email-layout"
import { formatSats, type InboundOutcome } from "@/lib/inbound/chores"

export interface ChoreReplyEmail {
  subject: string
  html: string
  headers: Record<string, string>
}

const FOOTER = "You emailed a chore to Ganamos. Only your account's email address can post chores this way."

const usd = (v: number | null | undefined) => (v == null ? null : `$${v.toFixed(2)}`)
const satsWithUsd = (sats: number, v: number | null | undefined) => `${formatSats(sats)} sats${usd(v) ? ` (~${usd(v)})` : ""}`

const cleanSubject = (s: string | null | undefined) =>
  (s || "").replace(/[\r\n]+/g, " ").replace(/^\s*((re|fw|fwd)\s*:\s*)+/i, "").trim().slice(0, 150)

export function choreReplyEmail(
  outcome: InboundOutcome,
  inbound: { messageId: string | null; subject: string | null },
): ChoreReplyEmail | null {
  if (!outcome.reply || !outcome.parentEmail) return null

  const headers: Record<string, string> = { "Auto-Submitted": "auto-replied" }
  const threaded = !!inbound.messageId && /^<[^<>\s]{1,300}>$/.test(inbound.messageId)
  if (threaded) {
    headers["In-Reply-To"] = inbound.messageId!
    headers["References"] = inbound.messageId!
  }
  const original = cleanSubject(inbound.subject)
  const subjectFor = (fallback: string) => (threaded && original ? `Re: ${original}` : fallback)
  const job = outcome.job

  if (outcome.status === "posted" && job && outcome.postId) {
    const href = `${EMAIL_BASE_URL}/post/${outcome.postId}`
    return {
      subject: subjectFor(`Posted: ${job.title}`),
      headers,
      html: renderEmail({
        title: "Your chore was posted",
        preheader: `${job.title}, ${formatSats(job.reward)} sats for ${job.forWho}`,
        paragraphs: [`It's live for ${escapeHtml(job.forWho)} now. The reward is held from your balance until the job is done.`],
        details: [
          ["Job", escapeHtml(job.title)],
          ["Reward", escapeHtml(satsWithUsd(job.reward, job.rewardUsd))],
          ["For", escapeHtml(job.forWho === "the family" ? "The whole family" : job.forWho)],
        ],
        button: { label: "View job", href },
        footer: FOOTER,
      }),
    }
  }

  if (outcome.status === "insufficient_balance" && job) {
    return {
      subject: subjectFor(`Not posted: ${job.title}`),
      headers,
      html: renderEmail({
        title: "Chore not posted",
        preheader: `Add sats to post "${job.title}"`,
        paragraphs: [
          `Your balance is too low to post this chore. Add sats to your Ganamos wallet, then email it again.`,
        ],
        details: [
          ["Job", escapeHtml(job.title)],
          ["Reward needed", escapeHtml(satsWithUsd(job.reward, job.rewardUsd))],
          ["For", escapeHtml(job.forWho === "the family" ? "The whole family" : job.forWho)],
        ],
        callout: { tone: "warning", html: "Nothing was posted and nothing was taken from your balance." },
        button: { label: "Add sats", href: `${EMAIL_BASE_URL}/wallet/deposit` },
        footer: FOOTER,
      }),
    }
  }

  // Anything else (too long, empty, limits, no family): the short notice
  return {
    subject: subjectFor("Chore not posted"),
    headers,
    html: renderEmail({
      title: "Chore not posted",
      preheader: outcome.reply,
      paragraphs: [escapeHtml(outcome.reply)],
      footer: FOOTER,
    }),
  }
}
