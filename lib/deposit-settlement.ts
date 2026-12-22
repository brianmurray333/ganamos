import { v4 as uuidv4 } from "uuid"
import { checkInvoice } from "@/lib/lightning"
import { sendBitcoinReceivedEmail } from "@/lib/transaction-emails"
import { alertLargeDeposit } from "@/lib/sms-alerts"
import { sendCapViolationEmail } from "@/lib/safety-caps"

async function notifyCapHold(p: { userId: string; attemptedValue: number; limitValue: number }) {
  await sendCapViolationEmail({
    userId: p.userId,
    capType: "balance",
    capLevel: "hard",
    attemptedValue: p.attemptedValue,
    limitValue: p.limitValue,
    isEarning: false,
  })
}

/*
 * Settling a deposit (a Lightning invoice that adds sats to an account), used
 * by checkDepositStatus (the app polling while the invoice is on screen) and
 * the settle-deposits cron (payments that land after the screen is closed).
 *
 * SECURITY: the deposit row decides whose sats these are; the Lightning node
 * decides how many. Crediting is one locked database step
 * (credit_deposit_checked) that re-checks the row is still pending, the owner
 * is a live account and the balance cap allows it, then credits exactly once.
 * Nothing here takes a user id, an amount or a status from a client.
 */

/**
 * Was this deposit row made by the current code? createDepositInvoice records
 * who made the invoice (created_by); the old code never did. Only such rows
 * can be checked by a parent or settled by the cron; older ones keep the old
 * rule (the account itself only). Fails closed.
 */
export function isNewRulesDeposit(row: { created_by?: unknown } | null | undefined): boolean {
  return typeof row?.created_by === "string" && row.created_by.length > 0
}

export interface PendingDeposit {
  id: string
  user_id: string
  amount: number
}

export type SettleResult =
  | { kind: "unpaid"; state?: string }
  | { kind: "credited"; amount: number; balance: number }
  | { kind: "already"; amount: number }
  | { kind: "capped"; amount: number; message: string; first: boolean }
  | { kind: "owner_inactive" }
  | { kind: "error"; error: string }

const BLOCKED_MESSAGE =
  "This payment went through, but it would put the account over its balance limit, so it hasn't been added yet. Our team has been notified and will sort it out."

/** Settled only when the node says so by both flags (a missing state is the older LND format). */
export function isSettledInvoice(status: any): boolean {
  if (!status?.success || status.settled !== true) return false
  const state = status.state
  return state === undefined || state === null || state === "SETTLED"
}

/** What the node says was paid, or NaN. */
export function paidAmount(status: any): number {
  const raw = status?.amountPaid
  const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN
  return Number.isSafeInteger(n) && n > 0 ? n : NaN
}

/**
 * Ask the node about a pending deposit and, if it's paid, credit it to the
 * account on the row. `admin` is a service-role client.
 */
export async function settlePendingDeposit(
  admin: any,
  tx: PendingDeposit,
  rHash: string,
  invoiceStatus?: any,
): Promise<SettleResult> {
  const status = invoiceStatus ?? (await checkInvoice(rHash))
  if (!status?.success) return { kind: "error", error: "Failed to check invoice status" }
  if (!isSettledInvoice(status)) return { kind: "unpaid", state: status.state }

  const amount = paidAmount(status)
  if (!Number.isFinite(amount)) {
    console.error("SECURITY ALERT: settled deposit without a valid paid amount; not credited", {
      transactionId: tx.id,
      amountPaid: status.amountPaid,
    })
    return { kind: "error", error: "Could not read the paid amount" }
  }
  if (tx.amount > 0 && tx.amount !== amount) {
    console.warn("SECURITY ALERT: Amount mismatch detected!", {
      transactionId: tx.id,
      preSpecifiedAmount: tx.amount,
      actualAmountPaid: amount,
      ownerId: tx.user_id,
    })
  }

  const { data, error } = await admin.rpc("credit_deposit_checked", {
    p_transaction_id: tx.id,
    p_amount: amount,
  })
  if (error || !data || typeof data !== "object") {
    console.error("Error crediting deposit:", error)
    return { kind: "error", error: "Failed to update balance" }
  }

  switch ((data as any).result) {
    case "credited": {
      const balance = Number((data as any).balance)
      const receiver = (data as any).receiver
      if (receiver && receiver !== tx.user_id) {
        // A removed kid's late deposit, handed on to the parent who removed
        // them (credit_deposit records that on the parent's side)
        console.warn("[deposits] removed account's deposit handed on", { transactionId: tx.id, ownerId: tx.user_id, receiver })
      } else {
        await afterCredit(admin, tx, amount)
      }
      return { kind: "credited", amount, balance }
    }
    case "already":
      return { kind: "already", amount }
    case "capped": {
      const first = (data as any).first === true
      console.warn(`[Safety Caps] Deposit blocked by the balance cap`, { transactionId: tx.id, ownerId: tx.user_id, first })
      if (first) {
        // Once per deposit: the database marks it held the first time
        notifyCapHold({
          userId: String((data as any).receiver || tx.user_id),
          attemptedValue: Number((data as any).attempted),
          limitValue: Number((data as any).limit),
        }).catch((err) => console.error("[Safety Caps] Email error:", err))
      }
      return { kind: "capped", amount, message: BLOCKED_MESSAGE, first }
    }
    case "owner_inactive":
      console.error("SECURITY ALERT: paid deposit for an inactive account left pending", {
        transactionId: tx.id,
        ownerId: tx.user_id,
      })
      return { kind: "owner_inactive" }
    default:
      return { kind: "error", error: "Transaction not found or already processed" }
  }
}

/** Activity, email and large-deposit alert for the account credited. Best effort. */
async function afterCredit(admin: any, tx: PendingDeposit, amount: number) {
  try {
    await admin.from("activities").insert({
      id: uuidv4(),
      user_id: tx.user_id,
      type: "deposit",
      related_id: tx.id,
      related_table: "transactions",
      timestamp: new Date().toISOString(),
      metadata: { amount, status: "completed" },
    })

    const { data: recipient } = await admin.from("profiles").select("email, name").eq("id", tx.user_id).single()
    if (recipient?.email && !recipient.email.includes("@ganamos.app")) {
      sendBitcoinReceivedEmail({
        toEmail: recipient.email,
        userName: recipient.name || "User",
        amountSats: amount,
        date: new Date(),
        transactionType: "deposit",
      }).catch((error) => console.error("Error sending Bitcoin received email:", error))
    }
    alertLargeDeposit(tx.user_id, amount, recipient?.email).catch((err) =>
      console.error("[Security Alert] SMS for large deposit failed:", err),
    )
  } catch (error) {
    console.error("Error after crediting deposit:", error)
  }
}

const SETTLE_WINDOW_DAYS = 7
const SETTLE_BATCH = 50
// Invoices last an hour (lib/lightning.ts); give the node a margin past that
const EXPIRED_AFTER_MS = 2 * 60 * 60 * 1000
// When the cron looks at a row again
const RECHECK_MS = {
  unpaid: 4 * 60 * 1000, // every run
  error: 15 * 60 * 1000,
  held: 6 * 60 * 60 * 1000, // capped, or the account isn't live: an admin's call
}

export interface SettleSummary {
  checked: number
  credited: number
  failed: number
  capped: number
  ownerInactive: number
  errors: number
}

/**
 * The cron: pending deposits made by the current code (created_by set) in
 * the last week that are due a look, oldest first, a batch at a time. Paid
 * ones are credited (as above); ones the node has cancelled, or that are well
 * past their expiry and still unpaid, are marked failed. Each row checked
 * gets a next-check time, so held rows (capped, account not live) step aside
 * for hours instead of filling every batch. Safe to run twice at once:
 * crediting and failing both only act on a row that is still pending.
 */
export async function settlePendingDeposits(admin: any, now = Date.now()): Promise<SettleSummary> {
  const summary: SettleSummary = { checked: 0, credited: 0, failed: 0, capped: 0, ownerInactive: 0, errors: 0 }
  const since = new Date(now - SETTLE_WINDOW_DAYS * 86_400_000).toISOString()
  const nowIso = new Date(now).toISOString()

  const { data: rows, error } = await admin
    .from("transactions")
    .select("id, user_id, amount, status, type, r_hash_str, created_at, created_by, settle_next_check_at")
    .eq("type", "deposit")
    .eq("status", "pending")
    .not("created_by", "is", null)
    .gte("created_at", since)
    .or(`settle_next_check_at.is.null,settle_next_check_at.lte.${nowIso}`)
    .order("created_at", { ascending: true })
    .limit(SETTLE_BATCH)
  if (error) throw new Error(`Failed to load pending deposits: ${error.message}`)

  const deferRow = async (id: string, ms: number) => {
    await admin
      .from("transactions")
      .update({ settle_next_check_at: new Date(now + ms).toISOString() })
      .eq("id", id)
      .eq("type", "deposit")
      .eq("status", "pending")
  }

  for (const row of rows ?? []) {
    // Defence in depth: the query already says all of this
    if (row?.type !== "deposit" || row.status !== "pending" || !isNewRulesDeposit(row)) continue
    if (typeof row.r_hash_str !== "string" || !/^[0-9a-f]{64}$/i.test(row.r_hash_str)) continue
    if (row.settle_next_check_at && Date.parse(row.settle_next_check_at) > now) continue
    summary.checked++

    try {
      const status: any = await checkInvoice(row.r_hash_str)
      const result = await settlePendingDeposit(admin, { id: row.id, user_id: row.user_id, amount: row.amount }, row.r_hash_str, status)

      if (result.kind === "credited") summary.credited++
      else if (result.kind === "capped") {
        summary.capped++
        await deferRow(row.id, RECHECK_MS.held)
      } else if (result.kind === "owner_inactive") {
        summary.ownerInactive++
        await deferRow(row.id, RECHECK_MS.held)
      } else if (result.kind === "error") {
        summary.errors++
        await deferRow(row.id, RECHECK_MS.error)
      } else if (result.kind === "unpaid") {
        const createdMs = Date.parse(row.created_at)
        const expired = status?.state === "CANCELED" || (status?.state === "OPEN" && now - createdMs > EXPIRED_AFTER_MS)
        if (expired) {
          const { data: updated, error: failError } = await admin
            .from("transactions")
            .update({ status: "failed", updated_at: nowIso })
            .eq("id", row.id)
            .eq("type", "deposit")
            .eq("status", "pending")
            .select("id")
          if (failError) summary.errors++
          else if (updated?.length) summary.failed++
        } else {
          await deferRow(row.id, RECHECK_MS.unpaid)
        }
      }
    } catch (err) {
      summary.errors++
      console.error("[settle-deposits] error on deposit", row.id, err)
      await deferRow(row.id, RECHECK_MS.error).catch(() => {})
    }
  }
  return summary
}
