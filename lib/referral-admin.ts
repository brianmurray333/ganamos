/**
 * Referral and refund notices for the admin, and the admin Referrals
 * section's data (server-only).
 *
 * Owner decision: notify, don't block. Every referral reward that passes the
 * rules is paid (supabase/migrations/20261224050000_referral_notify.sql), and
 * the admin is emailed instead when:
 *   - a referrer passes REFERRAL_DAILY_CAP rewards in 24 hours (once per
 *     referrer per day: referral_alerts is claimed before sending);
 *   - a referral order has no recorded payment (no reward is paid: it is
 *     skipped as 'amount_unknown');
 *   - any paid pet order is cancelled, i.e. refunded (once per order:
 *     pet_orders.refund_alerted_at is claimed before sending). A refund never
 *     claws back a referral reward.
 * A claim is released if the send fails, so a later attempt can send it.
 */
import { sendEmail } from "@/lib/email"
import { renderEmail, escapeHtml, EMAIL_BASE_URL } from "@/lib/email-layout"
import { REFERRAL_DAILY_CAP, formatUsdCents } from "@/lib/pet-order-constants"
import { stripePaymentDashboardUrl } from "@/lib/stripe"

export const ADMIN_REFERRALS_URL = `${EMAIL_BASE_URL}/admin/referrals`
export const ADMIN_ORDERS_URL = `${EMAIL_BASE_URL}/admin/orders`

/** The admin's address, as the admin order notification and admin screen use */
export function adminEmailAddress(): string | null {
  return process.env.ADMIN_EMAIL || process.env.NEXT_PUBLIC_ADMIN_EMAIL || null
}

/** A calendar day in America/New_York (YYYY-MM-DD), like the daily admin email */
export function adminDay(at: Date | string): string {
  return new Date(at).toLocaleDateString("en-CA", { timeZone: "America/New_York" })
}

const sats = (n: unknown) => `${Number(n || 0).toLocaleString("en-US")} sats`

type Person = { name: string | null; username: string | null }

/** "Robin (@robin)" for the admin: name and username, escaped */
function personHtml(p: Person | null | undefined): string {
  if (!p) return "Unknown"
  const name = escapeHtml(p.name || "Unnamed")
  return p.username ? `${name} (@${escapeHtml(p.username)})` : name
}

async function loadPerson(supabase: any, id: string | null | undefined): Promise<Person | null> {
  if (!id) return null
  const { data } = await supabase.from("profiles").select("name, username").eq("id", id).maybeSingle()
  return data ? { name: data.name ?? null, username: data.username ?? null } : null
}

/* --------------------------- over the daily threshold --------------------------- */

export function renderReferralDailyAlertEmail(opts: {
  referrer: Person | null
  count: number
  day: string
  orderNumber?: string | null
}): { subject: string; html: string } {
  const who = opts.referrer?.username ? `@${opts.referrer.username}` : opts.referrer?.name || "A referrer"
  const html = renderEmail({
    theme: "amber",
    title: "Referral Alert",
    preheader: `${who}: ${opts.count} referrals in 24 hours`,
    paragraphs: [
      `A referrer passed ${REFERRAL_DAILY_CAP} referral rewards in 24 hours. Every reward was paid as normal; this is a heads-up so you can take a look.`,
    ],
    details: [
      ["Referrer", personHtml(opts.referrer)],
      ["Rewards in the last 24 hours", `<strong>${opts.count}</strong>`],
      ["Alert threshold", String(REFERRAL_DAILY_CAP)],
      ["Day", escapeHtml(opts.day)],
      ...(opts.orderNumber ? [["Latest order", escapeHtml(opts.orderNumber)] as [string, string]] : []),
    ],
    button: { label: "Open Referrals", href: ADMIN_REFERRALS_URL },
    afterParagraphs: ["You'll get at most one of these per referrer per day."],
  })
  return { subject: `Referral alert: ${who} has ${opts.count} referrals in 24 hours`, html }
}

/**
 * After a reward is paid: if the referrer now has more than
 * REFERRAL_DAILY_CAP rewards in the last 24 hours, email the admin, once per
 * referrer per day. Never throws.
 */
export async function maybeSendReferralDailyAlert(
  supabase: any,
  referrerId: string,
  opts: { now?: Date; orderNumber?: string | null } = {}
): Promise<"sent" | "under" | "already" | "failed"> {
  const now = opts.now ?? new Date()
  try {
    const since = new Date(now.getTime() - 24 * 3600_000).toISOString()
    const { data: recent, error } = await supabase
      .from("referral_rewards")
      .select("id")
      .eq("referrer_id", referrerId)
      .eq("status", "rewarded")
      .gt("created_at", since)
    if (error) throw error
    const count = (recent as unknown[] | null)?.length ?? 0
    if (count <= REFERRAL_DAILY_CAP) return "under"

    const to = adminEmailAddress()
    if (!to) {
      console.error("[referrals] ALERT: referrer over the daily threshold but ADMIN_EMAIL is not set")
      return "failed"
    }

    const day = adminDay(now)
    // The claim: only the request that inserts the row sends
    const { data: claimed, error: claimError } = await supabase
      .from("referral_alerts")
      .upsert({ referrer_id: referrerId, alert_day: day, reward_count: count }, { onConflict: "referrer_id,alert_day", ignoreDuplicates: true })
      .select("referrer_id")
    if (claimError) throw claimError
    if (!claimed?.length) return "already"

    const referrer = await loadPerson(supabase, referrerId)
    const { subject, html } = renderReferralDailyAlertEmail({ referrer, count, day, orderNumber: opts.orderNumber })
    const result = await sendEmail(to, subject, html).catch((e: unknown) => ({ success: false, error: String(e) }))
    if (!result?.success) {
      console.error("[referrals] Daily alert email failed; releasing the claim:", (result as any)?.error)
      await supabase.from("referral_alerts").delete().eq("referrer_id", referrerId).eq("alert_day", day)
      return "failed"
    }
    return "sent"
  } catch (e) {
    console.error("[referrals] Daily alert check failed:", e)
    return "failed"
  }
}

/* ----------------------------- no recorded payment ----------------------------- */

export const AMOUNT_UNKNOWN_SUBJECT = "Referral order with no recorded payment: no reward paid"

/**
 * A referral order has no recorded amount paid, so no reward was paid (it is
 * skipped). Sent once: only the call that decides the order reports it.
 */
export async function sendReferralAmountUnknownAlert(
  supabase: any,
  order: { order_number?: string | null; referrer_id?: string | null }
): Promise<boolean> {
  const to = adminEmailAddress()
  if (!to) return false
  try {
    const referrer = await loadPerson(supabase, order.referrer_id)
    const html = renderEmail({
      theme: "amber",
      title: "No Recorded Payment",
      preheader: `Referral order ${order.order_number ?? ""}: no reward paid`,
      paragraphs: [
        "A referral order is marked paid but has no recorded payment amount, so no referral reward was paid. Please look into the order.",
      ],
      details: [
        ["Order", escapeHtml(order.order_number ?? "Unknown")],
        ["Referrer", personHtml(referrer)],
      ],
      button: { label: "Open Referrals", href: ADMIN_REFERRALS_URL },
    })
    const result = await sendEmail(to, `${AMOUNT_UNKNOWN_SUBJECT} (${order.order_number ?? "unknown order"})`, html)
    return Boolean(result?.success)
  } catch (e) {
    console.error("[referrals] Amount-unknown alert failed:", e)
    return false
  }
}

/* ------------------------------------ refunds ----------------------------------- */

export function renderPetOrderRefundEmail(opts: {
  order: Record<string, any>
  referrer: Person | null
  reward: { status: string; amount_sats: number } | null
}): { subject: string; html: string } {
  const o = opts.order
  const isReferral = Boolean(o.referrer_id)
  const isCard = o.payment_method === "card"
  const amountText = isCard
    ? `${escapeHtml(formatUsdCents((Number(o.amount_paid_usd_cents) || 0) + (Number(o.tax_usd_cents) || 0)))} by card`
    : sats(o.amount_paid_sats ?? o.total_price_sats)
  const stripeUrl = isCard ? stripePaymentDashboardUrl(o.stripe_payment_intent_id) : null
  const refundedInStripe = isCard && Number(o.refunded_usd_cents) > 0
  const details: Array<[string, string]> = [
    ["Order", `<strong>${escapeHtml(o.order_number)}</strong>`],
    ["Amount", amountText],
    ["Buyer", `${escapeHtml(o.full_name || "")}<br>${escapeHtml(o.email || "")}`],
    ["Paid", o.paid_at ? escapeHtml(new Date(o.paid_at).toLocaleString("en-US", { timeZone: "America/New_York" })) : "Unknown"],
    ["Cancelled", escapeHtml(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }))],
    ["Referral order", isReferral ? "Yes" : "No"],
  ]
  let callout: { tone: "warning" | "neutral"; title: string; html: string } | undefined
  if (isReferral) {
    details.push(["Referrer", personHtml(opts.referrer)])
    const paid = opts.reward?.status === "rewarded"
    details.push(["Referral reward", paid ? `${sats(opts.reward!.amount_sats)}, paid` : escapeHtml(opts.reward?.status ?? "not decided")])
    callout = paid
      ? { tone: "warning", title: "The referral reward stays paid", html: "Refunds don't claw back referral rewards. Nothing was taken back from the referrer." }
      : { tone: "neutral", title: "No referral reward was paid", html: "Nothing to take back." }
  }
  if (isCard) details.push(["Refunded in Stripe", refundedInStripe ? escapeHtml(formatUsdCents(Number(o.refunded_usd_cents))) : "Not yet"])
  const plainAmount = isCard
    ? `${formatUsdCents((Number(o.amount_paid_usd_cents) || 0) + (Number(o.tax_usd_cents) || 0))} by card`
    : `${Number(o.amount_paid_sats ?? o.total_price_sats ?? 0).toLocaleString("en-US")} sats`
  const html = renderEmail({
    theme: "amber",
    title: "Pet Order Refund",
    preheader: `${o.order_number}: ${plainAmount}${isReferral ? " · referral order" : ""}`,
    paragraphs: [
      isCard
        ? refundedInStripe
          ? "A paid Satoshi Pet card order was refunded in Stripe and cancelled."
          : "A paid Satoshi Pet card order was cancelled. Refund it in Stripe: card refunds aren't automatic."
        : "A paid Satoshi Pet order was cancelled. Make sure the buyer has been refunded.",
    ],
    details,
    callout,
    button: stripeUrl && !refundedInStripe
      ? { label: "Refund it in Stripe", href: escapeHtml(stripeUrl) }
      : { label: isReferral ? "Open Referrals" : "Open Orders", href: isReferral ? ADMIN_REFERRALS_URL : ADMIN_ORDERS_URL },
  })
  return { subject: `Refund: ${o.order_number} - ${plainAmount}${isReferral ? " (referral order)" : ""}`, html }
}

/**
 * A paid order was cancelled (the refund path): email the admin, once per
 * order. Does nothing for an order that isn't paid and cancelled. Never throws.
 */
export async function notifyPetOrderRefund(supabase: any, orderId: string): Promise<"sent" | "skipped" | "failed"> {
  const to = adminEmailAddress()
  if (!to) {
    console.error("[pet-orders] ALERT: refund email not sent, ADMIN_EMAIL is not set")
    return "failed"
  }
  try {
    const stamp = new Date().toISOString()
    // The claim: only the request whose update moves refund_alerted_at from null sends
    const { data: claimed, error } = await supabase
      .from("pet_orders")
      .update({ refund_alerted_at: stamp })
      .eq("id", orderId)
      .eq("payment_status", "paid")
      .eq("order_status", "cancelled")
      .is("refund_alerted_at", null)
      .select("id, order_number, email, full_name, total_price_sats, amount_paid_sats, paid_at, referrer_id, payment_method, amount_paid_usd_cents, tax_usd_cents, refunded_usd_cents, stripe_payment_intent_id")
    if (error) throw error
    const order = claimed?.[0]
    if (!order) return "skipped"

    let referrer: Person | null = null
    let reward: { status: string; amount_sats: number } | null = null
    if (order.referrer_id) {
      referrer = await loadPerson(supabase, order.referrer_id)
      const { data } = await supabase
        .from("referral_rewards")
        .select("status, amount_sats")
        .eq("order_id", order.id)
        .maybeSingle()
      reward = data ?? null
    }
    const { subject, html } = renderPetOrderRefundEmail({ order, referrer, reward })
    const result = await sendEmail(to, subject, html).catch((e: unknown) => ({ success: false, error: String(e) }))
    if (!result?.success) {
      console.error(`[pet-orders] Refund email for ${order.order_number} failed; releasing the claim:`, (result as any)?.error)
      await supabase.from("pet_orders").update({ refund_alerted_at: null }).eq("id", orderId).eq("refund_alerted_at", stamp)
      return "failed"
    }
    return "sent"
  } catch (e) {
    console.error("[pet-orders] Refund email failed:", e)
    return "failed"
  }
}

/* ------------------------------- admin Referrals -------------------------------- */

export type ReferralRewardStatus = "rewarded" | "skipped" | "held" | "declined"

export interface AdminReferralRow {
  id: string
  createdAt: string
  status: ReferralRewardStatus
  reason: string | null
  amountSats: number
  referralNumber: number | null
  resolvedAt: string | null
  referrer: { id: string; name: string | null; username: string | null }
  order: {
    id: string
    orderNumber: string | null
    buyerName: string | null
    buyerEmail: string | null
    totalSats: number | null
    /** The reward stored on the order (sats at the order's rate) */
    rewardSats: number | null
    refunded: boolean
  }
}

export interface AdminReferralDay {
  day: string
  referrerId: string
  name: string | null
  username: string | null
  count: number
  overThreshold: boolean
}

export interface AdminReferralData {
  summary: {
    paid: number
    held: number
    totalSatsPaid: number
    refundedReferralOrders: number
    daysOverThreshold: number
  }
  threshold: number
  rows: AdminReferralRow[]
  days: AdminReferralDay[]
}

async function selectAll(supabase: any, table: string, cols: string, apply: (q: any) => any = (q) => q): Promise<any[]> {
  const out: any[] = []
  const size = 1000
  for (let page = 0; page < 100; page++) {
    const { data, error } = await apply(supabase.from(table).select(cols))
      .order("created_at", { ascending: false })
      .range(page * size, page * size + size - 1)
    if (error) throw new Error(`${table}: ${error.message}`)
    out.push(...(data ?? []))
    if (!data || data.length < size) break
  }
  return out
}

async function byIds(supabase: any, table: string, cols: string, ids: string[]): Promise<Map<string, any>> {
  const map = new Map<string, any>()
  const unique = Array.from(new Set(ids.filter(Boolean)))
  for (let i = 0; i < unique.length; i += 200) {
    const { data, error } = await supabase.from(table).select(cols).in("id", unique.slice(i, i + 200))
    if (error) throw new Error(`${table}: ${error.message}`)
    for (const r of data ?? []) map.set(r.id, r)
  }
  return map
}

/** Everything the admin Referrals section shows. Service-role client, admin-checked by the caller. */
export async function getReferralAdminData(supabase: any, now: Date = new Date()): Promise<AdminReferralData> {
  const rewards = await selectAll(
    supabase,
    "referral_rewards",
    "id, order_id, referrer_id, status, reason, amount_sats, referral_number, resolved_at, created_at"
  )
  const [people, orders] = await Promise.all([
    byIds(supabase, "profiles", "id, name, username", rewards.map((r) => r.referrer_id)),
    byIds(supabase, "pet_orders", "id, order_number, full_name, email, total_price_sats, payment_status, order_status, referral_reward_sats", rewards.map((r) => r.order_id)),
  ])

  // Paid referral orders that were later cancelled (refunded), decided or not
  const refundedOrders = await selectAll(
    supabase,
    "pet_orders",
    "id",
    (q) => q.not("referrer_id", "is", null).eq("payment_status", "paid").eq("order_status", "cancelled")
  )
  const refundedIds = new Set(refundedOrders.map((o) => o.id))

  const rows: AdminReferralRow[] = rewards.map((r) => {
    const p = people.get(r.referrer_id)
    const o = orders.get(r.order_id)
    return {
      id: r.id,
      createdAt: r.created_at,
      status: r.status,
      reason: r.reason ?? null,
      amountSats: Number(r.amount_sats) || 0,
      referralNumber: r.referral_number ?? null,
      resolvedAt: r.resolved_at ?? null,
      referrer: { id: r.referrer_id, name: p?.name ?? null, username: p?.username ?? null },
      order: {
        id: r.order_id,
        orderNumber: o?.order_number ?? null,
        buyerName: o?.full_name ?? null,
        buyerEmail: o?.email ?? null,
        totalSats: o?.total_price_sats ?? null,
        rewardSats: o?.referral_reward_sats ?? null,
        refunded: refundedIds.has(r.order_id) || (o?.payment_status === "paid" && o?.order_status === "cancelled"),
      },
    }
  })
  // Held first (they need a decision), then newest first
  rows.sort((a, b) =>
    (a.status === "held" ? 0 : 1) - (b.status === "held" ? 0 : 1) || (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)
  )

  // Paid referrals per referrer per day (America/New_York), last 30 days
  const since = now.getTime() - 30 * 24 * 3600_000
  const dayMap = new Map<string, AdminReferralDay>()
  for (const r of rows) {
    if (r.status !== "rewarded" || new Date(r.createdAt).getTime() < since) continue
    const day = adminDay(r.createdAt)
    const key = `${day}|${r.referrer.id}`
    const d = dayMap.get(key) ?? { day, referrerId: r.referrer.id, name: r.referrer.name, username: r.referrer.username, count: 0, overThreshold: false }
    d.count++
    d.overThreshold = d.count > REFERRAL_DAILY_CAP
    dayMap.set(key, d)
  }
  const days = Array.from(dayMap.values()).sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : b.count - a.count))

  const paid = rows.filter((r) => r.status === "rewarded")
  return {
    summary: {
      paid: paid.length,
      held: rows.filter((r) => r.status === "held").length,
      totalSatsPaid: paid.reduce((s, r) => s + r.amountSats, 0),
      refundedReferralOrders: refundedIds.size,
      daysOverThreshold: days.filter((d) => d.overThreshold).length,
    },
    threshold: REFERRAL_DAILY_CAP,
    rows,
    days,
  }
}

export type ResolveHeldResult = { ok: boolean; status?: string; reason?: string; skip_reason?: string; repeat?: boolean; referral_number?: number }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Release (pay) or decline a reward held before rewards stopped being held.
 * Release applies every rule of the automatic payout first; an ineligible
 * hold is marked skipped and nothing is paid. All of it, including the
 * re-check that it is still held and the payment,
 * happens in one SQL transaction under row locks (admin_resolve_referral_reward).
 */
export async function resolveHeldReferralReward(
  supabase: any,
  rewardId: unknown,
  action: "release" | "decline",
  adminEmail: string
): Promise<ResolveHeldResult> {
  if (typeof rewardId !== "string" || !UUID_RE.test(rewardId)) return { ok: false, reason: "bad_request" }
  if (action !== "release" && action !== "decline") return { ok: false, reason: "bad_request" }
  const { data, error } = await supabase.rpc("admin_resolve_referral_reward", {
    p_reward_id: rewardId,
    p_action: action,
    p_admin: adminEmail,
  })
  if (error || !data) {
    console.error(`[referrals] ${action} failed for ${rewardId}:`, error)
    return { ok: false, reason: "error" }
  }
  return data as ResolveHeldResult
}
