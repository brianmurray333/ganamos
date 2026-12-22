"use server"

import { createServerSupabaseClient } from "@/lib/supabase"
import { createInvoice, checkInvoice } from "@/lib/lightning"
import { revalidatePath } from "next/cache"
import { v4 as uuidv4 } from "uuid"
import { sendBitcoinReceivedEmail } from "@/lib/transaction-emails"
import { alertLargeDeposit } from "@/lib/sms-alerts"
import { checkBalanceCap } from "@/lib/safety-caps"
import { isActiveChildOf, isActiveProfileStatus } from "@/lib/connected-account-access"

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
 * - The amount credited is what the Lightning node says was paid, nothing else.
 * - credit_deposit flips the deposit pending -> completed and credits the
 *   balance in one database transaction, so an invoice is credited once.
 * - A deposit for an account that is deleted, suspended, or no longer linked to
 *   the parent checking it is not credited here: it stays pending for manual
 *   handling (and is logged).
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
      .select("id, user_id, amount, status, type")
      .eq("r_hash_str", rHash)
      .eq("type", "deposit")
      .limit(2)

    if (txError || !rows || rows.length !== 1) {
      if (rows && rows.length > 1) console.error("SECURITY ALERT: more than one deposit with the same payment hash", { rHash })
      return { success: false, error: NOT_FOUND }
    }
    const transaction = rows[0] as { id: string; user_id: string; amount: number; status: string }
    const ownerId = transaction.user_id

    if (!(await mayActForDeposit(admin, callerId, ownerId))) {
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

    const invoiceStatus = await checkInvoice(rHash)
    if (!invoiceStatus.success) {
      return {
        success: false,
        error: "Failed to check invoice status",
        details: (invoiceStatus as any).error || (invoiceStatus as any).details,
      }
    }

    const state = (invoiceStatus as any).state
    const settled = (invoiceStatus as any).settled === true && (state === undefined || state === null || state === "SETTLED")
    if (!settled) {
      return { success: true, settled: false }
    }

    // The node's figure is the only amount that counts
    const raw = (invoiceStatus as any).amountPaid
    const amountPaid = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN
    if (!Number.isSafeInteger(amountPaid) || amountPaid <= 0) {
      console.error("SECURITY ALERT: settled deposit without a valid paid amount; not credited", {
        transactionId: transaction.id,
        amountPaid: raw,
      })
      return { success: false, error: "Could not read the paid amount" }
    }
    if (transaction.amount > 0 && transaction.amount !== amountPaid) {
      console.warn("SECURITY ALERT: Amount mismatch detected!", {
        transactionId: transaction.id,
        preSpecifiedAmount: transaction.amount,
        actualAmountPaid: amountPaid,
        ownerId,
      })
    }

    const { data: profile } = await admin.from("profiles").select("balance").eq("id", ownerId).single()
    if (!profile) {
      return { success: false, error: "User profile not found" }
    }
    const calculatedNewBalance = (Number((profile as any).balance) || 0) + amountPaid
    const balanceCapCheck = await checkBalanceCap(ownerId, calculatedNewBalance, false)
    if (!balanceCapCheck.allowed) {
      console.warn(`[Safety Caps] Deposit blocked: balance ${calculatedNewBalance} exceeds hard cap for user ${ownerId}`)
      return {
        success: false,
        error: balanceCapCheck.message || "Deposit would exceed maximum allowed balance.",
        settled: true, // Invoice is settled but we won't credit
      }
    }

    // One database transaction: pending -> completed and the balance credit,
    // for this deposit's own account only. NULL: already credited.
    const { data: creditedBalance, error: creditError } = await admin.rpc("credit_deposit", {
      p_transaction_id: transaction.id,
      p_user_id: ownerId,
      p_amount: amountPaid,
    })
    if (creditError) {
      console.error("Error crediting deposit:", creditError)
      return { success: false, error: "Failed to update balance" }
    }
    if (creditedBalance === null || creditedBalance === undefined) {
      return { success: true, settled: true, amount: amountPaid, newBalance: null }
    }

    revalidatePath("/profile")
    revalidatePath("/")
    revalidatePath("/wallet")

    await admin.from("activities").insert({
      id: uuidv4(),
      user_id: ownerId,
      type: "deposit",
      related_id: transaction.id,
      related_table: "transactions",
      timestamp: new Date().toISOString(),
      metadata: { amount: amountPaid, status: "completed" },
    })

    const { data: recipientProfile } = await admin.from("profiles").select("email, name").eq("id", ownerId).single()
    if (recipientProfile?.email && !recipientProfile.email.includes("@ganamos.app")) {
      sendBitcoinReceivedEmail({
        toEmail: recipientProfile.email,
        userName: recipientProfile.name || "User",
        amountSats: amountPaid,
        date: new Date(),
        transactionType: "deposit",
      }).catch((error) => console.error("Error sending Bitcoin received email:", error))
    }
    alertLargeDeposit(ownerId, amountPaid, recipientProfile?.email).catch((err) =>
      console.error("[Security Alert] SMS for large deposit failed:", err),
    )

    return { success: true, settled: true, amount: amountPaid, newBalance: creditedBalance }
  } catch (error) {
    console.error("Unexpected error in checkDepositStatus:", error)
    return {
      success: false,
      error: "An unexpected error occurred",
      details: error instanceof Error ? error.message : String(error),
    }
  }
}
