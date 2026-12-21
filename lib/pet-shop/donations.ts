/**
 * Pays the pet shop's donations to bitcoin developers (OpenSats General Fund).
 *
 * Every purchase records a donation as 'owed' (pet_shop_buy). This pays them
 * oldest first over Lightning to OpenSats' address (DEFAULT_DONATION_ADDRESS, or
 * OPENSATS_LIGHTNING_ADDRESS; "off" pauses it and the donations wait). Each payment:
 *   1. claims its rows (owed → paying) so two runs can never pay one twice,
 *   2. asks the Lightning address (LNURL-pay) for an invoice for the amount,
 *      within the address's own min/max,
 *   3. refuses to pay unless the invoice is for exactly that amount,
 *   4. pays it and stores the payment hash and preimage as proof.
 * Errors before a payment is sent put the row back to 'owed' with a backoff.
 * When LND's answer is unclear the row stays 'paying' for a person to check,
 * since retrying could send the donation twice.
 */
import type { SupabaseClient } from "@supabase/supabase-js"
import { payInvoice } from "@/lib/lightning"
import { extractInvoiceAmount, validateLightningInvoice } from "@/lib/lightning-validation"
import { SHOP_ITEMS } from "./catalog"

type Donation = { id: string; amount: number; attempts: number }

type LnurlPay = { callback: string; minSendable: number; maxSendable: number }

const MAX_ATTEMPTS = 8

/**
 * Safety limits on what leaves the node, whatever the database says:
 * - no single donation above the dearest item in the catalog,
 * - at most DAILY_DONATION_CAP_SATS paid in any 24 hours (the rest waits),
 * - routing fees capped per payment (Ganamos pays the fee).
 * And nothing is paid while withdrawals are switched off (system_settings).
 */
export const MAX_DONATION_SATS = Math.max(...SHOP_ITEMS.map((i) => i.price))
export const DAILY_DONATION_CAP_SATS = 50_000
export function donationFeeLimitSats(amount: number): number {
  return Math.max(5, Math.ceil(amount * 0.01))
}

/** Minutes until the next try: 5, 10, 20, ... capped at a day */
export function donationBackoffMinutes(attempts: number): number {
  return Math.min(24 * 60, 5 * 2 ** Math.max(0, attempts - 1))
}

function parseAddress(address: string): { user: string; domain: string } | null {
  const m = /^([a-z0-9._+-]+)@([a-z0-9.-]+\.[a-z]{2,})$/i.exec(address.trim())
  return m ? { user: m[1].toLowerCase(), domain: m[2].toLowerCase() } : null
}

async function fetchJson(url: string, fetchImpl: typeof fetch): Promise<any> {
  const res = await fetchImpl(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10000) })
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`)
  return res.json()
}

/** The address's LNURL-pay details (https only) */
export async function lookupLightningAddress(address: string, fetchImpl: typeof fetch = fetch): Promise<LnurlPay> {
  const parsed = parseAddress(address)
  if (!parsed) throw new Error("Invalid Lightning address")
  const data = await fetchJson(`https://${parsed.domain}/.well-known/lnurlp/${encodeURIComponent(parsed.user)}`, fetchImpl)
  if (data?.status === "ERROR") throw new Error(`Lightning address error: ${data.reason ?? "unknown"}`)
  if (data?.tag !== "payRequest" || typeof data.callback !== "string") throw new Error("Not a LNURL-pay address")
  const callback = new URL(data.callback)
  if (callback.protocol !== "https:") throw new Error("Lightning address callback isn't https")
  const minSendable = Number(data.minSendable), maxSendable = Number(data.maxSendable)
  if (!Number.isFinite(minSendable) || !Number.isFinite(maxSendable)) throw new Error("Lightning address has no limits")
  return { callback: callback.toString(), minSendable, maxSendable }
}

/** An invoice for exactly `sats` from the address, or an error (never a different amount) */
export async function invoiceFromAddress(
  pay: LnurlPay,
  sats: number,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const msats = sats * 1000
  if (msats < pay.minSendable || msats > pay.maxSendable) {
    throw new Error(`Amount ${sats} sats is outside the address's limits`)
  }
  const url = new URL(pay.callback)
  url.searchParams.set("amount", String(msats))
  const data = await fetchJson(url.toString(), fetchImpl)
  if (data?.status === "ERROR") throw new Error(`Invoice error: ${data.reason ?? "unknown"}`)
  const pr = typeof data?.pr === "string" ? data.pr.trim() : ""
  if (!pr || !validateLightningInvoice(pr)) throw new Error("Invalid invoice from the Lightning address")
  const invoiceSats = extractInvoiceAmount(pr)
  if (invoiceSats !== sats) {
    throw new Error(`Invoice amount mismatch: asked ${sats} sats, got ${invoiceSats ?? "none"}`)
  }
  return pr
}

export type DonationRunResult = {
  skipped?: "no_address" | "withdrawals_disabled"
  claimed: number
  paid: number
  retry: number
  failed: number
  unclear: number
  capped?: number
}

/** Sats paid out in donations over the last 24 hours */
async function paidLastDay(supabase: SupabaseClient): Promise<number> {
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const { data, error } = await supabase.from("pet_shop_donations").select("amount").eq("status", "paid").gte("paid_at", since)
  if (error) throw new Error(`Couldn't read today's donations: ${error.message}`)
  return ((data ?? []) as Array<{ amount: number }>).reduce((s, r) => s + Number(r.amount || 0), 0)
}

/** False when an admin (or the security monitor) switched withdrawals off */
async function outflowsEnabled(supabase: SupabaseClient): Promise<boolean> {
  const { data, error } = await supabase.from("system_settings").select("withdrawals_enabled").eq("id", "main").maybeSingle()
  if (error) throw new Error(`Couldn't read system settings: ${error.message}`)
  return (data as { withdrawals_enabled?: boolean } | null)?.withdrawals_enabled !== false
}

/**
 * Pays owed donations that are due (at most `limit` per run). Safe to run
 * from several places at once: rows are claimed before anything is paid.
 */
/**
 * OpenSats' Lightning address, published in its FAQ ("How can I donate to
 * OpenSats?"). OPENSATS_LIGHTNING_ADDRESS overrides it; "off" pauses payments
 * (the donations wait as owed).
 */
export const DEFAULT_DONATION_ADDRESS = "opensats@npub.cash"

export async function payOwedDonations(
  supabase: SupabaseClient,
  opts: { address?: string | null; limit?: number; fetchImpl?: typeof fetch; pay?: typeof payInvoice } = {}
): Promise<DonationRunResult> {
  const configured = (opts.address ?? process.env.OPENSATS_LIGHTNING_ADDRESS ?? DEFAULT_DONATION_ADDRESS).trim()
  const address = configured.toLowerCase() === "off" ? "" : configured
  const result: DonationRunResult = { claimed: 0, paid: 0, retry: 0, failed: 0, unclear: 0 }
  if (!address) return { ...result, skipped: "no_address" }
  const fetchImpl = opts.fetchImpl ?? fetch
  const pay = opts.pay ?? payInvoice
  if (!(await outflowsEnabled(supabase))) return { ...result, skipped: "withdrawals_disabled" }
  let paidToday = await paidLastDay(supabase)

  const { data: claimed, error } = await supabase.rpc("pet_shop_claim_donations", { p_limit: opts.limit ?? 10 })
  if (error) throw new Error(`Couldn't claim donations: ${error.message}`)
  const rows = (claimed ?? []) as Donation[]
  result.claimed = rows.length
  if (!rows.length) return result

  const finish = (id: string, status: "paid" | "owed" | "failed", fields: Record<string, unknown> = {}) =>
    supabase.rpc("pet_shop_finish_donation", { p_id: id, p_status: status, p_lightning_address: address, ...fields })

  let lnurl: LnurlPay | null = null
  for (const row of rows) {
    const amount = Number(row.amount)
    if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_DONATION_SATS) {
      // Never pay something the shop can't have charged: a person looks at it
      await finish(row.id, "failed", { p_error: `Refused: ${row.amount} sats is not a shop price` })
      result.failed++
      continue
    }
    if (paidToday + amount > DAILY_DONATION_CAP_SATS) {
      // Over today's limit: wait an hour (and tell whoever reads the logs)
      console.error("[pet-shop donations] daily cap reached; waiting", { paidToday, cap: DAILY_DONATION_CAP_SATS })
      await finish(row.id, "owed", {
        p_error: "Daily donation cap reached",
        p_next_attempt_at: new Date(Date.now() + 3600 * 1000).toISOString(),
      })
      result.capped = (result.capped ?? 0) + 1
      continue
    }
    let invoice: string
    try {
      lnurl = lnurl ?? (await lookupLightningAddress(address, fetchImpl))
      invoice = await invoiceFromAddress(lnurl, amount, fetchImpl)
    } catch (e) {
      // Nothing was sent: try again later, or give up after MAX_ATTEMPTS
      const message = e instanceof Error ? e.message : String(e)
      const giveUp = row.attempts >= MAX_ATTEMPTS
      await finish(row.id, giveUp ? "failed" : "owed", {
        p_error: message.slice(0, 500),
        p_next_attempt_at: new Date(Date.now() + donationBackoffMinutes(row.attempts) * 60000).toISOString(),
      })
      giveUp ? result.failed++ : result.retry++
      continue
    }

    let paid: any
    try {
      paid = await pay(invoice, undefined, { feeLimitSats: donationFeeLimitSats(amount) })
    } catch (e) {
      // Unknown whether LND sent it: leave the row 'paying' for a person
      console.error("[pet-shop donations] payment threw; left for review:", row.id, e)
      result.unclear++
      continue
    }
    if (paid?.success && paid.paymentHash) {
      const preimage = paid.data?.payment_preimage ?? null
      paidToday += amount
      await finish(row.id, "paid", { p_payment_request: invoice, p_payment_hash: String(paid.paymentHash), p_payment_preimage: preimage ? String(preimage) : null })
      result.paid++
    } else if (paid?.data?.payment_error || /Payment failed/.test(String(paid?.error ?? ""))) {
      // LND refused it (no route etc.): nothing went out, so retry later
      await finish(row.id, "owed", {
        p_payment_request: invoice,
        p_error: String(paid?.error ?? "payment failed").slice(0, 500),
        p_next_attempt_at: new Date(Date.now() + donationBackoffMinutes(row.attempts) * 60000).toISOString(),
      })
      result.retry++
    } else {
      console.error("[pet-shop donations] unclear payment result; left for review:", row.id, paid?.error)
      result.unclear++
    }
  }
  return result
}
