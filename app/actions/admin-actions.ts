"use server"

import { createServerSupabaseClient } from "@/lib/supabase"
import { cookies } from "next/headers"
import { getReferralAdminData, notifyPetOrderRefund, resolveHeldReferralReward } from "@/lib/referral-admin"
import { resendPetOrderShippedEmail, shipPetOrder, type ShipResult } from "@/lib/pet-order-shipping"
import { cardPaymentRefundState, refundPetCardOrder, type AdminRefundResult } from "@/lib/pet-card-refund"
import { getStripe } from "@/lib/stripe"

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || process.env.NEXT_PUBLIC_ADMIN_EMAIL

// Helper to verify admin access
async function verifyAdmin() {
  const cookieStore = cookies()
  const supabase = createServerSupabaseClient({ cookieStore })
  
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  
  // Fail closed if ADMIN_EMAIL is unset (an email-less user would otherwise
  // match `undefined`).
  if (authError || !user || !ADMIN_EMAIL || !user.email || user.email !== ADMIN_EMAIL) {
    return { authorized: false, supabase: null }
  }

  // Admin-only tables (e.g. pet_orders) are service-role only at the DB.
  const adminClient = createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY })
  return { authorized: true, supabase: adminClient, adminEmail: user.email, adminUserId: user.id }
}

// ==================== ORDERS ====================

export async function getAdminOrders() {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false, error: "Unauthorized" }
  }

  try {
    const { data: orders, error } = await supabase
      .from("pet_orders")
      .select("*")
      .order("created_at", { ascending: false })

    if (error) {
      console.error("Error fetching orders:", error)
      return { success: false, error: error.message }
    }

    return { success: true, orders: orders || [] }
  } catch (error) {
    console.error("Error in getAdminOrders:", error)
    return { success: false, error: "Failed to fetch orders" }
  }
}

// Values allowed by the pet_orders.order_status CHECK constraint
const PET_ORDER_STATUSES = ["pending", "confirmed", "processing", "shipped", "delivered", "cancelled"]
// Fulfilment states (set here) that require a recorded payment. Shipped is markOrderShipped's.
const PET_ORDER_PAID_ONLY_STATUSES = ["delivered"]

/**
 * Change a pet order's fulfilment status (order_status). Not for shipping:
 * "shipped" goes through markOrderShipped, which also emails the buyer once.
 * Delivered requires payment_status='paid'.
 */
export async function updateOrderStatus(orderId: string, status: string) {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false, error: "Unauthorized" }
  }

  if (!PET_ORDER_STATUSES.includes(status)) {
    return { success: false, error: "Invalid order status" }
  }
  if (status === "shipped") {
    return { success: false, error: "Use Mark shipped to ship an order (it emails the buyer)." }
  }

  try {
    // Reopening a cancelled card order: refuse if its payment has any refund,
    // including one sent to Stripe whose webhook hasn't arrived (an admin
    // refund cancels the order first), so it can't then be shipped
    if (status !== "cancelled") {
      const { data: existing, error: readError } = await supabase
        .from("pet_orders")
        .select("id, order_status, payment_method, stripe_payment_intent_id, refunded_usd_cents")
        .eq("id", orderId)
        .maybeSingle()
      if (readError) return { success: false, error: readError.message }
      if (!existing) return { success: false, error: "Order not found" }
      if (existing.payment_method === "card" && existing.order_status === "cancelled") {
        if ((Number(existing.refunded_usd_cents) || 0) > 0) {
          return { success: false, error: "This card payment was refunded, so the order can't be reopened." }
        }
        const state = await cardPaymentRefundState(getStripe(), existing.stripe_payment_intent_id)
        if (!state.ok) return { success: false, error: state.error }
        if (state.refunded) {
          return { success: false, error: "This card payment has a refund in Stripe, so the order can't be reopened." }
        }
      }
    }

    const updates = { order_status: status }

    let query = supabase
      .from("pet_orders")
      .update(updates)
      .eq("id", orderId)
    // Conditional on payment in the same UPDATE, so an unpaid order can never be moved to shipped
    if (PET_ORDER_PAID_ONLY_STATUSES.includes(status)) {
      query = query.eq("payment_status", "paid")
    }
    const { data, error } = await query.select("id")

    if (error) {
      console.error("Error updating order:", error)
      return { success: false, error: error.message }
    }
    if (!data || data.length === 0) {
      return {
        success: false,
        error: PET_ORDER_PAID_ONLY_STATUSES.includes(status)
          ? "This order is not paid. Only paid orders can be marked delivered."
          : "Order not found",
      }
    }

    // Cancelling a paid order is the refund path: email the admin once per
    // order (no-op for unpaid orders). A refund never claws back a referral reward.
    if (status === "cancelled") {
      await notifyPetOrderRefund(supabase, orderId)
    }

    return { success: true }
  } catch (error) {
    console.error("Error in updateOrderStatus:", error)
    return { success: false, error: "Failed to update order" }
  }
}

/**
 * Mark a paid order shipped, with an optional tracking number and carrier
 * (USPS by default), and email the buyer once. Calling it again (double-click,
 * retry, adding tracking later) updates the order but doesn't email again.
 */
export async function markOrderShipped(
  orderId: string,
  trackingNumber?: string | null,
  carrier?: string | null
): Promise<ShipResult> {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false, error: "Unauthorized" }
  }
  try {
    return await shipPetOrder(supabase, orderId, { trackingNumber, carrier })
  } catch (error) {
    console.error("Error in markOrderShipped:", error)
    return { success: false, error: "Failed to mark the order shipped" }
  }
}

/** Send the shipping email again, on purpose (the order must already be shipped). */
export async function resendShippedEmail(orderId: string): Promise<ShipResult> {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false, error: "Unauthorized" }
  }
  try {
    return await resendPetOrderShippedEmail(supabase, orderId)
  } catch (error) {
    console.error("Error in resendShippedEmail:", error)
    return { success: false, error: "Failed to resend the shipping email" }
  }
}

/**
 * Refund the rest of a paid card order in Stripe (full refunds only). The
 * order and the amount come from the database, never from the browser. The
 * order's refund fields are recorded by the charge.refunded webhook, not here.
 */
export async function refundCardOrder(orderId: string): Promise<AdminRefundResult> {
  const { authorized, supabase, adminUserId } = await verifyAdmin()
  if (!authorized || !supabase || !adminUserId) {
    return { success: false, error: "Unauthorized" }
  }
  try {
    return await refundPetCardOrder(supabase, getStripe(), orderId, adminUserId)
  } catch (error) {
    console.error("Error in refundCardOrder:", error instanceof Error ? error.message : error)
    return { success: false, error: "Failed to refund the order" }
  }
}

// ==================== REFERRALS ====================

/** The admin Referrals section: summary, rewards (held first, then newest), referrals per referrer per day */
export async function getAdminReferrals() {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false, error: "Unauthorized" }
  }
  try {
    return { success: true, data: await getReferralAdminData(supabase) }
  } catch (error) {
    console.error("Error in getAdminReferrals:", error)
    return { success: false, error: "Failed to load referrals" }
  }
}

const RESOLVE_ERRORS: Record<string, string> = {
  bad_request: "Invalid request",
  not_found: "Reward not found",
  not_held: "This reward isn't held any more",
  order_not_paid: "The order isn't paid (or was cancelled). Decline this reward instead.",
  inactive: "The referrer's account isn't active. Decline this reward instead.",
}

const SKIP_LABELS: Record<string, string> = {
  family: "the buyer is in the referrer's family",
  inactive: "the referrer's account isn't active",
  not_kid: "the referrer isn't a kid account",
  underpaid: "the order was underpaid",
  amount_unknown: "the order has no recorded payment",
  reward_unknown: "the order has no usable stored reward amount",
}

async function resolveReferral(rewardId: string, action: "release" | "decline") {
  const { authorized, supabase, adminEmail } = await verifyAdmin()
  if (!authorized || !supabase || !adminEmail) {
    return { success: false, error: "Unauthorized" }
  }
  // Pays (release) in one database transaction under row locks; a reward
  // that isn't held any more is never paid again
  const result = await resolveHeldReferralReward(supabase, rewardId, action, adminEmail)
  if (!result.ok) {
    if (result.reason === "ineligible") {
      // The automatic payout's rules, applied at release: marked "no reward", nothing paid
      const why = SKIP_LABELS[result.skip_reason ?? ""] ?? result.skip_reason ?? "it no longer qualifies"
      return { success: false, error: `Not eligible: ${why}. Marked as no reward; nothing was paid.`, status: result.status }
    }
    return { success: false, error: RESOLVE_ERRORS[result.reason ?? ""] ?? `Failed to ${action} reward`, status: result.status }
  }
  return { success: true, status: result.status, repeat: Boolean(result.repeat) }
}

/** Pay a held referral reward (rewards held before holds were removed) */
export async function releaseReferralReward(rewardId: string) {
  return resolveReferral(rewardId, "release")
}

/** Decline a held referral reward: nothing is paid */
export async function declineReferralReward(rewardId: string) {
  return resolveReferral(rewardId, "decline")
}

// ==================== NODE HEALTH ====================

export async function getNodeHealth() {
  const { authorized } = await verifyAdmin()
  if (!authorized) {
    return { success: false, error: "Unauthorized" }
  }

  try {
    // Import lndRequest from lightning module
    const { lndRequest } = await import("@/lib/lightning")
    
    // Make parallel requests to LND
    const [infoResult, walletResult, channelsResult] = await Promise.all([
      lndRequest("/v1/getinfo").catch(() => ({ success: false as const })),
      lndRequest("/v1/balance/blockchain").catch(() => ({ success: false as const })),
      lndRequest("/v1/channels").catch(() => ({ success: false as const })),
    ])

    if (!infoResult.success || !('data' in infoResult)) {
      return { success: false, error: "Could not connect to Lightning node" }
    }

    const info = infoResult.data
    const walletBalance = walletResult.success && 'data' in walletResult ? walletResult.data : null
    const channelsData = channelsResult.success && 'data' in channelsResult ? channelsResult.data : null

    const activeChannels = channelsData?.channels?.filter((c: any) => c.active) || []
    const totalCapacity = activeChannels.reduce((sum: number, c: any) => sum + parseInt(c.capacity || 0), 0)
    const localBalance = activeChannels.reduce((sum: number, c: any) => sum + parseInt(c.local_balance || 0), 0)
    const remoteBalance = activeChannels.reduce((sum: number, c: any) => sum + parseInt(c.remote_balance || 0), 0)

    return {
      success: true,
      data: {
        online: true,
        alias: info.alias || "Unknown",
        publicKey: info.identity_pubkey || "",
        blockHeight: parseInt(info.block_height || 0),
        syncedToChain: info.synced_to_chain || false,
        syncedToGraph: info.synced_to_graph || false,
        numActiveChannels: parseInt(info.num_active_channels || 0),
        numPeers: parseInt(info.num_peers || 0),
        totalCapacity,
        localBalance,
        remoteBalance,
        pendingChannels: parseInt(info.num_pending_channels || 0),
        onchainBalance: parseInt(walletBalance?.confirmed_balance || 0),
        onchainUnconfirmed: parseInt(walletBalance?.unconfirmed_balance || 0),
      }
    }
  } catch (error) {
    console.error("Error in getNodeHealth:", error)
    return { success: false, error: "Failed to get node health" }
  }
}

// ==================== BALANCE AUDIT ====================

export async function getAuditStatus() {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false, error: "Unauthorized" }
  }

  // For now, return placeholder data
  // In production, this would fetch from an audit log table
  return {
    success: true,
    data: {
      lastRunAt: new Date().toISOString(),
      status: "passed" as const,
      totalUsers: 0,
      usersWithDiscrepancies: 0,
      totalDiscrepancy: 0,
      details: []
    }
  }
}

export async function triggerBalanceAudit() {
  const { authorized } = await verifyAdmin()
  if (!authorized) {
    return { success: false, error: "Unauthorized" }
  }

  try {
    // Use service_role client to bypass RLS — the cookie-based client
    // can only see the admin's own transactions, which makes the audit
    // report false discrepancies for every other user.
    const serviceClient = createServerSupabaseClient()

    // Get all users with their balances
    const { data: profiles, error: profilesError } = await serviceClient
      .from("profiles")
      .select("id, username, balance")

    if (profilesError) {
      return { success: false, error: profilesError.message }
    }

    // Get all transactions to calculate expected balances
    const { data: transactions, error: txError } = await serviceClient
      .from("transactions")
      .select("user_id, type, amount, status")
      .eq("status", "completed")

    if (txError) {
      return { success: false, error: txError.message }
    }

    // Calculate expected balances using the same logic as daily-summary.ts
    const expectedBalances: Record<string, number> = {}
    
    for (const tx of transactions || []) {
      if (!expectedBalances[tx.user_id]) {
        expectedBalances[tx.user_id] = 0
      }
      
      // Match the logic in daily-summary.ts:
      // - deposit: adds positive amount
      // - withdrawal: subtracts the amount
      // - internal: the amount already has the correct sign (positive = received, negative = sent)
      if (tx.type === 'deposit') {
        expectedBalances[tx.user_id] += tx.amount
      } else if (tx.type === 'withdrawal') {
        expectedBalances[tx.user_id] -= tx.amount
      } else if (tx.type === 'internal') {
        // For internal transfers, amount is already signed correctly
        expectedBalances[tx.user_id] += tx.amount
      }
      // Other transaction types (like rewards, etc.) are not directly balance-affecting
      // or are already captured in internal transfers
    }

    // Compare with actual balances
    const discrepancies: any[] = []
    let totalDiscrepancy = 0

    for (const profile of profiles || []) {
      const expected = expectedBalances[profile.id] || 0
      const actual = profile.balance || 0
      
      if (expected !== actual) {
        const diff = actual - expected
        discrepancies.push({
          userId: profile.id,
          username: profile.username,
          expectedBalance: expected,
          actualBalance: actual,
          difference: diff
        })
        totalDiscrepancy += Math.abs(diff)
      }
    }

    return {
      success: true,
      data: {
        lastRunAt: new Date().toISOString(),
        status: discrepancies.length === 0 ? "passed" as const : "failed" as const,
        totalUsers: profiles?.length || 0,
        usersWithDiscrepancies: discrepancies.length,
        totalDiscrepancy,
        details: discrepancies
      }
    }
  } catch (error) {
    console.error("Error in triggerBalanceAudit:", error)
    return { success: false, error: "Failed to run audit" }
  }
}

// ==================== USER SEARCH ====================

/** A page of all users, newest first. Service role: kid profiles are hidden from a browser session by RLS. */
export async function listUsers(page: number, pageSize: number) {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false as const, error: "Unauthorized" }
  }

  const size = Math.min(Math.max(Math.floor(pageSize) || 20, 1), 100)
  const from = (Math.max(Math.floor(page) || 1, 1) - 1) * size
  const { data, error, count } = await supabase
    .from("profiles")
    .select("id, email, name, username, balance, created_at, avatar_url", { count: "exact" })
    .order("created_at", { ascending: false })
    .range(from, from + size - 1)

  if (error) {
    console.error("Error listing users:", error)
    return { success: false as const, error: error.message }
  }
  return { success: true as const, users: data || [], count: count || 0 }
}

export async function searchUsers(query: string) {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false, error: "Unauthorized" }
  }

  try {
    const { data: users, error } = await supabase
      .from("profiles")
      .select("*")
      .or(`email.ilike.%${query}%,username.ilike.%${query}%,id.eq.${query}`)
      .limit(50)

    if (error) {
      console.error("Error searching users:", error)
      return { success: false, error: error.message }
    }

    return { success: true, users: users || [] }
  } catch (error) {
    console.error("Error in searchUsers:", error)
    return { success: false, error: "Failed to search users" }
  }
}

// ==================== POST SEARCH ====================

export async function searchPosts(query: string) {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false, error: "Unauthorized" }
  }

  try {
    const { data: posts, error } = await supabase
      .from("posts")
      .select(`
        *,
        author:user_id(id, name, username)
      `)
      .or(`title.ilike.%${query}%,location.ilike.%${query}%,id.eq.${query}`)
      .limit(50)

    if (error) {
      console.error("Error searching posts:", error)
      return { success: false, error: error.message }
    }

    return { success: true, posts: posts || [] }
  } catch (error) {
    console.error("Error in searchPosts:", error)
    return { success: false, error: "Failed to search posts" }
  }
}

// ==================== TRANSACTION SEARCH ====================

export async function searchTransactions(query: string) {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false, error: "Unauthorized" }
  }

  try {
    const { data: transactions, error } = await supabase
      .from("transactions")
      .select("id, type, amount, status, created_at, user_id, payment_hash, memo")
      .or(`id.eq.${query},payment_hash.ilike.%${query}%,user_id.eq.${query}`)
      .order("created_at", { ascending: false })
      .limit(50)

    if (error) {
      console.error("Error searching transactions:", error)
      return { success: false, error: error.message }
    }

    return { success: true, transactions: transactions || [] }
  } catch (error) {
    console.error("Error in searchTransactions:", error)
    return { success: false, error: "Failed to search transactions" }
  }
}

const ADMIN_TRANSACTION_COLUMNS = `
  id, type, amount, status, created_at, user_id, payment_hash, memo,
  requires_approval, ip_address, user_agent,
  profiles:user_id (email, name)
`

/**
 * A page of all transactions (newest first), or the withdrawals waiting for
 * approval, with each user's email (service role).
 */
export async function listTransactions(opts: { page?: number; pageSize?: number; pendingApprovalOnly?: boolean }) {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false as const, error: "Unauthorized" }
  }

  let query = supabase
    .from("transactions")
    .select(ADMIN_TRANSACTION_COLUMNS, { count: "exact" })
    .order("created_at", { ascending: false })
  if (opts.pendingApprovalOnly) {
    query = query.eq("status", "pending_approval").eq("type", "withdrawal")
  } else {
    const size = Math.min(Math.max(Math.floor(opts.pageSize ?? 20) || 20, 1), 100)
    const from = (Math.max(Math.floor(opts.page ?? 1) || 1, 1) - 1) * size
    query = query.range(from, from + size - 1)
  }
  const { data, error, count } = await query

  if (error) {
    console.error("Error listing transactions:", error)
    return { success: false as const, error: error.message }
  }
  return { success: true as const, transactions: data || [], count: count || 0 }
}

// ==================== SERVICE STATUS ====================

export async function checkServiceStatus() {
  const { authorized } = await verifyAdmin()
  if (!authorized) {
    return { success: false, error: "Unauthorized" }
  }

  const services: any[] = []
  const now = new Date().toISOString()

  // Check Lightning Node
  try {
    const { lndRequest } = await import("@/lib/lightning")
    const start = Date.now()
    const result = await lndRequest("/v1/getinfo")
    const latency = Date.now() - start
    
    services.push({
      name: "Lightning Node",
      status: result.success ? "online" : "offline",
      latency,
      lastChecked: now,
      details: result.success && 'data' in result ? result.data?.alias : undefined
    })
  } catch {
    services.push({
      name: "Lightning Node",
      status: "offline",
      lastChecked: now
    })
  }

  // Check Supabase
  try {
    const supabase = createServerSupabaseClient()
    const start = Date.now()
    await supabase.from("profiles").select("id").limit(1)
    const latency = Date.now() - start
    
    services.push({
      name: "Supabase",
      status: "online",
      latency,
      lastChecked: now
    })
  } catch {
    services.push({
      name: "Supabase",
      status: "offline",
      lastChecked: now
    })
  }

  // Check Resend (just verify env var exists)
  services.push({
    name: "Resend Email",
    status: process.env.RESEND_API_KEY ? "online" : "offline",
    lastChecked: now,
    details: process.env.RESEND_API_KEY ? "API key configured" : "API key missing"
  })

  // Check Google Maps
  services.push({
    name: "Google Maps",
    status: process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ? "online" : "offline",
    lastChecked: now,
    details: process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ? "API key configured" : "API key missing"
  })

  // Check Groq
  services.push({
    name: "Groq AI",
    status: process.env.GROQ_API_KEY ? "online" : "offline",
    lastChecked: now,
    details: process.env.GROQ_API_KEY ? "API key configured" : "API key missing"
  })

  // Check GitHub
  services.push({
    name: "GitHub",
    status: process.env.GITHUB_TOKEN ? "online" : "offline",
    lastChecked: now,
    details: process.env.GITHUB_TOKEN ? "API token configured" : "API token missing"
  })

  return { success: true, services }
}

// ==================== PR LOG ====================

export async function getPRLog() {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false, error: "Unauthorized" }
  }

  try {
    const { data: prs, error } = await supabase
      .from("admin_pr_log")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100)

    if (error) {
      // Table might not exist yet
      if (error.code === "42P01") {
        return { success: true, prs: [] }
      }
      console.error("Error fetching PRs:", error)
      return { success: false, error: error.message }
    }

    return { success: true, prs: prs || [] }
  } catch (error) {
    console.error("Error in getPRLog:", error)
    return { success: false, error: "Failed to fetch PR log" }
  }
}

// ==================== SYSTEM SETTINGS / KILL SWITCHES ====================

export async function getSystemSettings() {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false, error: "Unauthorized" }
  }

  try {
    const { data, error } = await supabase
      .from("system_settings")
      .select("*")
      .eq("id", "main")
      .single()

    if (error) {
      console.error("Error fetching system settings:", error)
      return { success: false, error: error.message }
    }

    return { 
      success: true, 
      settings: {
        withdrawalsEnabled: data?.withdrawals_enabled ?? true,
        signupsEnabled: data?.signups_enabled ?? true,
        updatedAt: data?.updated_at,
        updatedBy: data?.updated_by
      }
    }
  } catch (error) {
    console.error("Error in getSystemSettings:", error)
    return { success: false, error: "Failed to fetch system settings" }
  }
}

export async function toggleWithdrawals(enabled: boolean, reason?: string) {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false, error: "Unauthorized" }
  }

  try {
    const { error } = await supabase
      .from("system_settings")
      .update({
        withdrawals_enabled: enabled,
        updated_at: new Date().toISOString(),
        updated_by: reason || (enabled ? "admin_enabled" : "admin_disabled")
      })
      .eq("id", "main")

    if (error) {
      console.error("Error toggling withdrawals:", error)
      return { success: false, error: error.message }
    }

    console.log(`[ADMIN] Withdrawals ${enabled ? 'ENABLED' : 'DISABLED'} by admin. Reason: ${reason || 'manual toggle'}`)
    
    return { success: true, enabled }
  } catch (error) {
    console.error("Error in toggleWithdrawals:", error)
    return { success: false, error: "Failed to toggle withdrawals" }
  }
}

export async function toggleSignups(enabled: boolean, reason?: string) {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false, error: "Unauthorized" }
  }

  try {
    const { error } = await supabase
      .from("system_settings")
      .update({
        signups_enabled: enabled,
        updated_at: new Date().toISOString(),
        updated_by: reason || (enabled ? "admin_enabled" : "admin_disabled")
      })
      .eq("id", "main")

    if (error) {
      console.error("Error toggling signups:", error)
      return { success: false, error: error.message }
    }

    console.log(`[ADMIN] Signups ${enabled ? 'ENABLED' : 'DISABLED'} by admin. Reason: ${reason || 'manual toggle'}`)
    
    return { success: true, enabled }
  } catch (error) {
    console.error("Error in toggleSignups:", error)
    return { success: false, error: "Failed to toggle signups" }
  }
}

// ==================== ADMIN STATS ====================

export async function getAdminStats() {
  const { authorized, supabase } = await verifyAdmin()
  if (!authorized || !supabase) {
    return { success: false, error: "Unauthorized" }
  }

  try {
    const [ordersResult, usersResult, postsResult, transactionsResult] = await Promise.all([
      supabase.from("pet_orders").select("id, payment_status, order_status", { count: "exact" }),
      supabase.from("profiles").select("id", { count: "exact" }),
      supabase.from("posts").select("id", { count: "exact" }),
      supabase.from("transactions").select("id", { count: "exact" }),
    ])

    const orders = ordersResult.data || []
    // Paid orders still waiting to ship
    const pendingOrders = orders.filter(
      (o: any) => o.payment_status === "paid" && ["pending", "confirmed", "processing"].includes(o.order_status)
    ).length

    return {
      success: true,
      stats: {
        totalOrders: ordersResult.count || 0,
        pendingOrders,
        totalUsers: usersResult.count || 0,
        totalPosts: postsResult.count || 0,
        totalTransactions: transactionsResult.count || 0,
      }
    }
  } catch (error) {
    console.error("Error in getAdminStats:", error)
    return { success: false, error: "Failed to fetch stats" }
  }
}

