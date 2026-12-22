"use server"

import { createServerSupabaseClient } from "@/lib/supabase"
import { createInvoice } from "@/lib/lightning"
import { revalidatePath } from "next/cache"
import { isActiveChildOf, isActiveProfileStatus } from "@/lib/connected-account-access"
import { isNewRulesDeposit, settlePendingDeposit } from "@/lib/deposit-settlement"
import { checkRateLimit } from "@/lib/rate-limiter"

/*
 * Deposits (Lightning invoices that add sats to an account).
 *
 * SECURITY: parent and child accounts have been the target of attacks before,
 * so these two actions follow a few fixed rules:
 *
 * - Who is asking comes only from the verified session (auth.getUser()), never
 *   from a client value, and never from the "viewing as" account the app sends.
 * - A deposit belongs to the account recorded on its row when the invoice was
 *   made, and only to that account. Checking an invoice credits that account,
 *   whoever does the checking: the checker's identity never decides where sats
 *   go or how many.
 * - Only the account itself, or an active parent of it (a direct connected
 *   child that is still active), may make or check its invoices. Anyone else
 *   gets the same answer as for an invoice that doesn't exist, so the check
 *   can't be used to learn about other accounts.
 * - Each new invoice records who made it (created_by). Older deposits, made
 *   before this rule, don't have it and keep the old rule: only the account
 *   itself may check them.
 * - The amount credited is what the Lightning node says was paid, nothing else.
 * - credit_deposit_checked (lib/deposit-settlement.ts), with the account
 *   locked, re-checks the deposit is pending, the account is live and the
 *   balance cap allows it, then credits once.
 * - A deposit for an account that is deleted, suspended, or no longer linked to
 *   the parent checking it is not credited here: it stays pending for manual
 *   handling (and is logged). One blocked by the balance cap stays pending too,
 *   and the app is told it's blocked, not received.
 */

const NOT_FOUND = "Transaction not found or already processed"
const R_HASH_RE = /^[0-9a-f]{64}$/i

// Dynamic import for cookies to avoid issues with pages directory
async function getCookieStore() {
  const { cookies } = await import("next/headers")
  return cookies()
}

function adminClient() {
  return createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY })
}

/** The verified signed-in user's id, or null. */
async function sessionUserId(): Promise<string | null> {
  try {
    const cookieStore = await getCookieStore()
    const supabase = createServerSupabaseClient({ cookieStore })
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser()
    if (error || !user?.id) return null
    return user.id
  } catch {
    return null
  }
}

/** Is this profile a live account (not deleted or suspended)? Fails closed. */
async function isActiveAccount(admin: ReturnType<typeof adminClient>, userId: string): Promise<boolean> {
  try {
    const { data, error } = await admin.from("profiles").select("id, status, deleted_at").eq("id", userId).limit(1)
    if (error || !data?.length) return false
    const row = data[0] as { status?: string | null; deleted_at?: string | null }
    // Deleted by status or by a deleted_at stamp: either one is enough
    return isActiveProfileStatus(row.status) && !row.deleted_at
  } catch {
    return false
  }
}

/**
 * May `callerId` make or check deposits for `ownerId`? The caller must be a
 * live account, and the owner either the caller (live) or the caller's active
 * connected child. Fails closed.
 */
async function mayActForDeposit(
  admin: ReturnType<typeof adminClient>,
  callerId: string,
  ownerId: string,
): Promise<boolean> {
  if (!callerId || !ownerId) return false
  if (!(await isActiveAccount(admin, callerId))) return false
  if (callerId === ownerId) return true
  // The link check and the owner's own state, each on its own
  return (await isActiveChildOf(admin, callerId, ownerId)) && (await isActiveAccount(admin, ownerId))
}

/**
 * Create a deposit invoice for an account: the signed-in user's own, or their
 * active connected child's ("viewing as" a kid). `amount` 0 makes an invoice
 * the payer chooses the amount for.
 */
export async function createDepositInvoice(amount: number, userId: string) {
  try {
    if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0) {
      return { success: false, error: "Invalid amount" }
    }
    if (typeof userId !== "string" || !userId) {
      return { success: false, error: "Not authenticated" }
    }

    // A live session is required: there is no "no session" path
    const callerId = await sessionUserId()
    if (!callerId) {
      return { success: false, error: "Not authenticated" }
    }

    // Every invoice is a request to the Lightning node
    if (!checkRateLimit(`deposit-invoice:${callerId}`, { windowMs: 60_000, maxRequests: 10 }).allowed) {
      return { success: false, error: "Too many invoices. Please wait a minute and try again." }
    }

    const admin = adminClient()
    if (!(await mayActForDeposit(admin, callerId, userId))) {
      console.error("SECURITY ALERT: deposit invoice refused for another account", {
        callerId,
        requestedUserId: userId,
      })
      return { success: false, error: "Unauthorized: Cannot create deposit for another user" }
    }

    const memo = amount > 0 ? `Deposit ${amount} sats to Ganamos!` : `Deposit to Ganamos!`
    const invoiceResult: any = await createInvoice(amount, memo)
    if (!invoiceResult.success) {
      return {
        success: false,
        error: "Failed to create invoice",
        details: invoiceResult.error || invoiceResult.details,
      }
    }

    let rHashStr: any = invoiceResult.rHash
    if (typeof rHashStr === "object" && rHashStr !== null) {
      rHashStr = Buffer.from(rHashStr).toString("hex")
    }
    if (typeof rHashStr !== "string" || !R_HASH_RE.test(rHashStr)) {
      console.error("Invoice created without a usable payment hash")
      return { success: false, error: "Failed to create invoice" }
    }

    const { error } = await admin
      .from("transactions")
      .insert({
        user_id: userId,
        type: "deposit",
        amount,
        status: "pending",
        r_hash_str: rHashStr,
        payment_request: invoiceResult.paymentRequest || null,
        memo,
        // Marks the row as made under these rules (see the top of this file)
        created_by: callerId,
      })
      .select()

    if (error) {
      console.error("Error storing invoice:", error)
      return { success: false, error: "Failed to store invoice: " + error.message }
    }

    return {
      success: true,
      paymentRequest: invoiceResult.paymentRequest,
      rHash: rHashStr,
    }
  } catch (error) {
    console.error("Unexpected error in createDepositInvoice:", error)
    return {
      success: false,
      error: "An unexpected error occurred",
      details: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Has this deposit invoice been paid? If so, credit it to the account it was
 * made for (see the rules at the top of this file).
 */
export async function checkDepositStatus(rHash: string) {
  try {
    if (typeof rHash !== "string" || !R_HASH_RE.test(rHash)) {
      return { success: false, error: NOT_FOUND }
    }

    const callerId = await sessionUserId()
    if (!callerId) {
      return { success: false, error: "Not authenticated" }
    }

    const admin = adminClient()

    // The deposit row decides everything: whose it is and whether it's open.
    // Looked up before asking the node, so nobody can probe invoices that
    // aren't theirs.
    const { data: rows, error: txError } = await admin
      .from("transactions")
      .select("id, user_id, amount, status, type, created_by")
      .eq("r_hash_str", rHash)
      .eq("type", "deposit")
      .limit(2)

    if (txError || !rows || rows.length !== 1) {
      if (rows && rows.length > 1) console.error("SECURITY ALERT: more than one deposit with the same payment hash", { rHash })
      return { success: false, error: NOT_FOUND }
    }
    const transaction = rows[0] as { id: string; user_id: string; amount: number; status: string; created_by?: string | null }
    const ownerId = transaction.user_id

    // Someone else's (a parent's) check is only for deposits made under the
    // current rules; older ones stay owner-only
    const allowed =
      (callerId === ownerId || isNewRulesDeposit(transaction)) &&
      (await mayActForDeposit(admin, callerId, ownerId))
    if (!allowed) {
      // Not yours (or the account is no longer live / linked): same answer as
      // a missing invoice. A paid one stays pending for manual handling.
      console.error("SECURITY ALERT: deposit check refused", {
        callerId,
        transactionId: transaction.id,
        ownerId,
      })
      return { success: false, error: NOT_FOUND }
    }

    if (transaction.status === "completed") {
      return { success: true, settled: true, amount: transaction.amount, newBalance: null }
    }
    if (transaction.status !== "pending") {
      return { success: false, error: NOT_FOUND }
    }

    const result = await settlePendingDeposit(admin, transaction, rHash)
    switch (result.kind) {
      case "unpaid":
        return { success: true, settled: false }
      case "credited":
        revalidatePath("/profile")
        revalidatePath("/")
        revalidatePath("/wallet")
        return { success: true, settled: true, amount: result.amount, newBalance: result.balance }
      case "already":
        return { success: true, settled: true, amount: result.amount, newBalance: null }
      case "capped":
        // Paid, but not added: say so, and don't call it received
        return { success: false, settled: false, blocked: true, error: result.message }
      case "owner_inactive":
        return { success: false, error: NOT_FOUND }
      default:
        return { success: false, error: result.error }
    }
  } catch (error) {
    console.error("Unexpected error in checkDepositStatus:", error)
    return {
      success: false,
      error: "An unexpected error occurred",
      details: error instanceof Error ? error.message : String(error),
    }
  }
}
