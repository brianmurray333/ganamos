/**
 * Pays the pet shop's donations to bitcoin developers (OpenSats).
 *
 * Every purchase records a donation as 'owed' (pet_shop_buy). Each run of the
 * cron pays at most one, so only one donation is ever in flight:
 *   1. settle a donation left in flight by an earlier run, by asking LND
 *      about its saved payment hash (sent → paid, failed or never sent →
 *      owed, still going → wait);
 *   2. stop if withdrawals are switched off (system_settings);
 *   3. claim the oldest due donation (the database refuses while another is
 *      in flight, above the per-payment limit, or over the daily cap);
 *   4. get an invoice from the Lightning address (LNURL-pay) and have LND
 *      decode it: exact amount, not expired, and description hash equal to
 *      the address's metadata (so the invoice answers our request);
 *   5. save the invoice and its payment hash (status 'sending'), then pay
 *      with a routing fee limit;
 *   6. a clear LND answer finishes it; anything unclear stays 'sending' and
 *      step 1 of a later run settles it from LND's own record.
 * Nothing is ever paid twice: a donation is retried with a new invoice only
 * once LND says the old one failed or was never sent.
 */
import { createHash } from "crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { lndRequest, payInvoice } from "@/lib/lightning"
import { SHOP_ITEMS } from "./catalog"

/** OpenSats' Lightning address, published in its FAQ ("How can I donate to
 * OpenSats?") and on its Nostr profile. It is custodial (npub.cash) and not
 * tied to a named fund. OPENSATS_LIGHTNING_ADDRESS overrides it; "off"
 * pauses payments (the donations wait as owed). */
export const DEFAULT_DONATION_ADDRESS = "opensats@npub.cash"

/** No single payment above this, whatever the database says */
export const MAX_DONATION_SATS = 5_000
/** At most this much paid or in flight in any 24 hours; the rest waits */
export const DAILY_DONATION_CAP_SATS = 50_000
/** A donation that fails this many times goes to a person */
const MAX_ATTEMPTS = 8
/** How long an in-flight donation may sit before it's settled from LND */
const SETTLE_AFTER_MS = 2 * 60 * 1000
/** An invoice must stay valid at least this long after we check it */
const MIN_EXPIRY_LEFT_S = 120

if (Math.max(...SHOP_ITEMS.map((i) => i.price)) > MAX_DONATION_SATS) {
  throw new Error("A shop price is above MAX_DONATION_SATS")
}

export function donationFeeLimitSats(amount: number): number {
  return Math.max(5, Math.ceil(amount * 0.01))
}

/** Minutes until the next try: 5, 10, 20, ... capped at a day */
export function donationBackoffMinutes(attempts: number): number {
  return Math.min(24 * 60, 5 * 2 ** Math.max(0, attempts - 1))
}

type Donation = {
  id: string
  amount: number
  attempts: number
  status: string
  claimed_at: string | null
  payment_hash: string | null
}

type LnurlPay = { callback: string; minSendable: number; maxSendable: number; metadata: string }

function parseAddress(address: string): { user: string; domain: string } | null {
  const m = /^([a-z0-9._+-]+)@([a-z0-9.-]+\.[a-z]{2,})$/i.exec(address.trim())
  return m ? { user: m[1].toLowerCase(), domain: m[2].toLowerCase() } : null
}

async function fetchJson(url: string, fetchImpl: typeof fetch): Promise<any> {
  const res = await fetchImpl(url, {
    headers: { Accept: "application/json" },
    redirect: "error",   // a redirect could send us somewhere else
    signal: AbortSignal.timeout(10000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`)
  return res.json()
}

/** The address's LNURL-pay details: https, and a callback on the address's own domain */
export async function lookupLightningAddress(address: string, fetchImpl: typeof fetch = fetch): Promise<LnurlPay> {
  const parsed = parseAddress(address)
  if (!parsed) throw new Error("Invalid Lightning address")
  const data = await fetchJson(`https://${parsed.domain}/.well-known/lnurlp/${encodeURIComponent(parsed.user)}`, fetchImpl)
  if (data?.status === "ERROR") throw new Error(`Lightning address error: ${data.reason ?? "unknown"}`)
  if (data?.tag !== "payRequest" || typeof data.callback !== "string" || typeof data.metadata !== "string") {
    throw new Error("Not a LNURL-pay address")
  }
  const callback = new URL(data.callback)
  if (callback.protocol !== "https:") throw new Error("Lightning address callback isn't https")
  if (callback.hostname.toLowerCase() !== parsed.domain) throw new Error("Lightning address callback is on another host")
  const minSendable = Number(data.minSendable), maxSendable = Number(data.maxSendable)
  if (!Number.isFinite(minSendable) || !Number.isFinite(maxSendable)) throw new Error("Lightning address has no limits")
  return { callback: callback.toString(), minSendable, maxSendable, metadata: data.metadata }
}

/** A raw invoice for `sats` from the address (checked by checkInvoice before paying) */
export async function invoiceFromAddress(pay: LnurlPay, sats: number, fetchImpl: typeof fetch = fetch): Promise<string> {
  const msats = sats * 1000
  if (msats < pay.minSendable || msats > pay.maxSendable) {
    throw new Error(`Amount ${sats} sats is outside the address's limits`)
  }
  const url = new URL(pay.callback)
  url.searchParams.set("amount", String(msats))
  const data = await fetchJson(url.toString(), fetchImpl)
  if (data?.status === "ERROR") throw new Error(`Invoice error: ${data.reason ?? "unknown"}`)
  const pr = typeof data?.pr === "string" ? data.pr.trim() : ""
  if (!/^lnbc[0-9a-z]+$/i.test(pr) || /^lnbcrt/i.test(pr)) throw new Error("Not a mainnet Lightning invoice")
  return pr
}

type Lnd = (endpoint: string, method?: string, body?: any) => Promise<any>

/**
 * LND's own reading of the invoice, checked against what we asked for:
 * exactly `sats`, at least MIN_EXPIRY_LEFT_S left, and a description hash
 * equal to sha256(metadata) as the Lightning address spec requires (it ties
 * the invoice to this address's request). Returns the payment hash (hex).
 */
export async function checkInvoice(lnd: Lnd, pr: string, sats: number, metadata: string): Promise<string> {
  const decoded = await lnd(`/v1/payreq/${encodeURIComponent(pr)}`)
  if (!decoded?.success || !decoded.data) throw new Error("LND couldn't decode the invoice")
  const d = decoded.data
  const msat = d.num_msat !== undefined ? Number(d.num_msat) : Number(d.num_satoshis) * 1000
  if (msat !== sats * 1000) throw new Error(`Invoice amount mismatch: asked ${sats} sats, got ${msat / 1000}`)
  const expiresAt = Number(d.timestamp) + Number(d.expiry || 3600)
  if (!Number.isFinite(expiresAt) || expiresAt - Date.now() / 1000 < MIN_EXPIRY_LEFT_S) throw new Error("Invoice expired or about to")
  const want = createHash("sha256").update(metadata, "utf8").digest("hex")
  if (String(d.description_hash || "").toLowerCase() !== want) throw new Error("Invoice description hash doesn't match the address")
  const hash = String(d.payment_hash || "").toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("Invoice has no payment hash")
  return hash
}

/** LND's record of a payment by hash: SUCCEEDED/FAILED/IN_FLIGHT/INITIATED, or null when it has none */
export async function lndPaymentStatus(lnd: Lnd, hash: string): Promise<{ status: string; preimage: string | null } | null> {
  const res = await lnd(`/v1/payments?include_incomplete=true&reversed=true&max_payments=500`)
  if (!res?.success) throw new Error("Couldn't list LND payments")
  const p = ((res.data?.payments ?? []) as any[]).find((x) => String(x.payment_hash).toLowerCase() === hash)
  if (!p) return null
  return { status: String(p.status), preimage: p.payment_preimage ? String(p.payment_preimage) : null }
}

async function outflowsEnabled(supabase: SupabaseClient): Promise<boolean> {
  const { data, error } = await supabase.from("system_settings").select("withdrawals_enabled").eq("id", "main").maybeSingle()
  if (error) throw new Error(`Couldn't read system settings: ${error.message}`)
  return (data as { withdrawals_enabled?: boolean } | null)?.withdrawals_enabled !== false
}

export type DonationRunResult = {
  skipped?: "no_address" | "withdrawals_disabled" | "in_flight"
  settled?: string
  claimed: number
  paid: number
  retry: number
  failed: number
  unclear: number
}

type Deps = { address?: string | null; fetchImpl?: typeof fetch; pay?: typeof payInvoice; lnd?: Lnd; now?: () => number }

function finish(supabase: SupabaseClient, id: string, status: "paid" | "owed" | "failed" | "review", fields: Record<string, unknown> = {}) {
  return supabase.rpc("pet_shop_finish_donation", { p_id: id, p_status: status, ...fields })
}

function retryOrFail(supabase: SupabaseClient, row: Donation, error: string, now: number) {
  const giveUp = row.attempts >= MAX_ATTEMPTS
  return finish(supabase, row.id, giveUp ? "failed" : "owed", {
    p_error: error.slice(0, 500),
    p_next_attempt_at: new Date(now + donationBackoffMinutes(row.attempts) * 60000).toISOString(),
  })
}

/** Settles a donation an earlier run left in flight. Returns what happened, or null if none */
async function settleInFlight(supabase: SupabaseClient, lnd: Lnd, now: number): Promise<string | null> {
  const { data, error } = await supabase
    .from("pet_shop_donations")
    .select("id, amount, attempts, status, claimed_at, payment_hash")
    .in("status", ["paying", "sending"])
    .limit(1)
  if (error) throw new Error(`Couldn't read in-flight donations: ${error.message}`)
  const row = (data ?? [])[0] as Donation | undefined
  if (!row) return null
  const age = now - new Date(row.claimed_at ?? 0).getTime()
  if (age < SETTLE_AFTER_MS) return "waiting"   // probably another run is on it
  if (row.status === "paying" || !row.payment_hash) {
    // Claimed, but no invoice was saved, so nothing can have been sent
    await retryOrFail(supabase, row, "Run stopped before paying", now)
    return "reset"
  }
  const p = await lndPaymentStatus(lnd, row.payment_hash)
  if (p?.status === "SUCCEEDED") {
    await finish(supabase, row.id, "paid", { p_payment_preimage: p.preimage })
    return "paid"
  }
  if (p?.status === "FAILED" || (!p && age > 10 * 60 * 1000)) {
    // LND failed it, or never took it at all: nothing went out
    await retryOrFail(supabase, row, p ? "Payment failed" : "LND has no record of the payment", now)
    return "reset"
  }
  return "waiting"   // still in flight at LND (or too new to judge)
}

/** Pays at most one owed donation (see the top of this file) */
export async function payOwedDonations(supabase: SupabaseClient, opts: Deps = {}): Promise<DonationRunResult> {
  const result: DonationRunResult = { claimed: 0, paid: 0, retry: 0, failed: 0, unclear: 0 }
  const configured = (opts.address ?? process.env.OPENSATS_LIGHTNING_ADDRESS ?? DEFAULT_DONATION_ADDRESS).trim()
  const address = configured.toLowerCase() === "off" ? "" : configured
  const fetchImpl = opts.fetchImpl ?? fetch
  const pay = opts.pay ?? payInvoice
  const lnd = opts.lnd ?? lndRequest
  const now = (opts.now ?? Date.now)()

  // Settle first, even when paused: it only records what LND already did
  const settled = await settleInFlight(supabase, lnd, now)
  if (settled) result.settled = settled
  if (settled === "waiting") return { ...result, skipped: "in_flight" }
  if (!address) return { ...result, skipped: "no_address" }
  if (!(await outflowsEnabled(supabase))) return { ...result, skipped: "withdrawals_disabled" }

  const { data: claimed, error } = await supabase.rpc("pet_shop_claim_donation", {
    p_daily_cap: DAILY_DONATION_CAP_SATS,
    p_max_amount: MAX_DONATION_SATS,
  })
  if (error) throw new Error(`Couldn't claim a donation: ${error.message}`)
  const row = ((claimed ?? []) as Donation[])[0]
  if (!row) return result
  result.claimed = 1
  const amount = Number(row.amount)

  let invoice: string, hash: string
  try {
    const lnurl = await lookupLightningAddress(address, fetchImpl)
    invoice = await invoiceFromAddress(lnurl, amount, fetchImpl)
    hash = await checkInvoice(lnd, invoice, amount, lnurl.metadata)
  } catch (e) {
    // Nothing was sent: try again later, or give up after MAX_ATTEMPTS
    await retryOrFail(supabase, row, e instanceof Error ? e.message : String(e), now)
    row.attempts >= MAX_ATTEMPTS ? result.failed++ : result.retry++
    return result
  }

  const { data: marked, error: markError } = await supabase.rpc("pet_shop_mark_sending", {
    p_id: row.id,
    p_lightning_address: address,
    p_payment_request: invoice,
    p_payment_hash: hash,
  })
  if (markError || marked !== true) throw new Error("Couldn't save the invoice before paying")
  // Last look at the switch, right before money moves
  if (!(await outflowsEnabled(supabase))) {
    await finish(supabase, row.id, "owed", { p_error: "Withdrawals switched off", p_next_attempt_at: new Date(now + 3600000).toISOString() })
    return { ...result, claimed: 0, skipped: "withdrawals_disabled" }
  }

  let paid: any
  try {
    paid = await pay(invoice, undefined, { feeLimitSats: donationFeeLimitSats(amount) })
  } catch (e) {
    console.error("[pet-shop donations] payment threw; a later run settles it from LND:", row.id, e)
    result.unclear++
    return result
  }
  if (paid?.success && paid.paymentHash) {
    await finish(supabase, row.id, "paid", { p_payment_preimage: paid.data?.payment_preimage ? String(paid.data.payment_preimage) : null })
    result.paid++
  } else if (paid?.details?.payment_error || /^Payment failed/.test(String(paid?.error ?? ""))) {
    // LND tried and failed (no route etc.): nothing went out
    await retryOrFail(supabase, row, String(paid?.error ?? "payment failed"), now)
    row.attempts >= MAX_ATTEMPTS ? result.failed++ : result.retry++
  } else {
    console.error("[pet-shop donations] unclear payment result; a later run settles it from LND:", row.id, paid?.error)
    result.unclear++
  }
  return result
}
