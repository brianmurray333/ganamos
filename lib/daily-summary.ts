import { createClient } from '@supabase/supabase-js'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Database } from './database.types'
import { sendEmail } from './email'
import { renderEmail, escapeHtml, EMAIL_BASE_URL } from './email-layout'
import { lndRequest } from './lightning'
import { getNodeTelemetry, type NodeTelemetry } from './node-telemetry'
import { collectDailyActivity, type DailyActivity } from './daily-summary-activity'
import { balanceVerdict, sats, signedSats, summaryBlocks, summaryPreheader, TONES } from './daily-summary-email'

let supabase: SupabaseClient<Database> | null = null

function getSupabaseClient() {
  if (!supabase) {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
    // Use SUPABASE_SECRET_API_KEY (required - matches Vercel production)
    const supabaseKey = process.env.SUPABASE_SECRET_API_KEY
    
    console.log('[SUPABASE CLIENT] Environment check:', {
      hasUrl: !!supabaseUrl,
      hasSecretKey: !!process.env.SUPABASE_SECRET_API_KEY,
      hasFinalKey: !!supabaseKey,
      urlPrefix: supabaseUrl?.substring(0, 30),
      // Never log key prefixes - security risk
    })
    
    if (!supabaseUrl || !supabaseKey) {
      throw new Error('Supabase credentials not configured')
    }
    supabase = createClient<Database>(
      supabaseUrl,
      supabaseKey
    )
  }
  return supabase
}

/**
 * Get node balance directly from LND API (no HTTP self-call)
 * This avoids rate limiting and bot protection issues
 */
async function getNodeBalanceDirect(): Promise<{
  success: boolean
  balances: {
    channel_balance: number
    pending_balance: number
    onchain_balance: number
    total_balance: number
  }
  error?: string
}> {
  console.log('[NODE BALANCE] Fetching balance directly from LND...')
  
  try {
    // Get channel balance from LND
    const channelResult = await lndRequest("/v1/balance/channels")
    
    if (!channelResult.success) {
      console.error("[NODE BALANCE] Failed to get channel balance:", channelResult.error)
      return {
        success: false,
        balances: { channel_balance: 0, pending_balance: 0, onchain_balance: 0, total_balance: 0 },
        error: channelResult.error
      }
    }

    const channelBalance = parseInt(channelResult.data.balance || "0")
    const pendingBalance = parseInt(channelResult.data.pending_open_balance || "0")
    
    // Get on-chain balance
    const onChainResult = await lndRequest("/v1/balance/blockchain")
    const onChainBalance = onChainResult.success 
      ? parseInt(onChainResult.data.confirmed_balance || "0")
      : 0

    const totalBalance = channelBalance + pendingBalance + onChainBalance
    
    console.log(`[NODE BALANCE] Channel: ${channelBalance}, Pending: ${pendingBalance}, On-chain: ${onChainBalance}, Total: ${totalBalance}`)

    return {
      success: true,
      balances: {
        channel_balance: channelBalance,
        pending_balance: pendingBalance,
        onchain_balance: onChainBalance,
        total_balance: totalBalance
      }
    }
  } catch (error) {
    console.error('[NODE BALANCE] Error fetching balance:', error)
    return {
      success: false,
      balances: { channel_balance: 0, pending_balance: 0, onchain_balance: 0, total_balance: 0 },
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

async function checkVoltageAPI(): Promise<{
  status: 'online' | 'offline' | 'error'
  nodeBalance: number
  discrepancy: number
  error?: string
}> {
  console.log('[API HEALTH] Checking Voltage API...')
  
  try {
    // Get node balance directly from LND (no HTTP self-call)
    const nodeData = await getNodeBalanceDirect()
    
    if (!nodeData.success) {
      return {
        status: 'error',
        nodeBalance: 0,
        discrepancy: 0,
        error: nodeData.error || 'Unknown error'
      }
    }
    
    const nodeBalance = nodeData.balances.total_balance
    
    // Get app total balance for comparison (exclude deleted/suspended accounts)
    const supabaseClient = getSupabaseClient()
    const { data: profiles } = await supabaseClient
      .from('profiles')
      .select('balance')
      .neq('status', 'deleted')
      .neq('status', 'suspended')
      
    const appTotalBalance = profiles?.reduce((sum, profile) => sum + profile.balance, 0) || 0
    const discrepancy = nodeBalance - appTotalBalance
    
    console.log(`[API HEALTH] Voltage API: Online`)
    console.log(`[API HEALTH] Node Balance: ${nodeBalance.toLocaleString()} sats`)
    console.log(`[API HEALTH] App Balance: ${appTotalBalance.toLocaleString()} sats`)
    console.log(`[API HEALTH] Discrepancy: ${discrepancy.toLocaleString()} sats`)
    
    return {
      status: 'online',
      nodeBalance,
      discrepancy
    }
    
  } catch (error) {
    console.error('[API HEALTH] Voltage API error:', error)
    return {
      status: 'offline',
      nodeBalance: 0,
      discrepancy: 0,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

async function checkGroqAPI(): Promise<{
  status: 'online' | 'offline' | 'error'
  error?: string
}> {
  console.log('[API HEALTH] Checking Groq API...')
  
  try {
    // Import serverEnv for mock checking
    const { serverEnv } = await import('./env')
    
    // If using mocks, always return online
    if (serverEnv?.useMock) {
      console.log('[API HEALTH] Groq API (MOCK MODE): Online')
      return { status: 'online' }
    }

    // Test real GROQ API
    if (!serverEnv?.groq?.apiKey) {
      return {
        status: 'error',
        error: 'GROQ_API_KEY not configured'
      }
    }

    // Check the model AI fix review actually uses, through the same call
    const { createChatCompletion } = await import('./groq-wrapper')
    const { FIX_VERIFICATION_MODEL } = await import('./verify-fix')
    const response = await createChatCompletion({
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "Health check. Reply with OK." }]
        }
      ],
      model: FIX_VERIFICATION_MODEL,
      max_completion_tokens: 16,
      temperature: 0
    })
    
    const content = response.choices[0]?.message?.content || ""
    
    console.log(`[API HEALTH] Groq API: Online`)
    console.log(`[API HEALTH] Response: ${content}`)
    
    return {
      status: 'online'
    }
    
  } catch (error) {
    console.error('[API HEALTH] Groq API error:', error)
    return {
      status: 'offline',
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function getMergedPRs(): Promise<
  Array<{ number: number; title: string; url: string; mergedAt: Date }>
> {
  // Import centralized configuration
  const { serverEnv } = await import('./env')
  
  if (!serverEnv?.integrations.github.isConfigured) {
    console.warn('[PR SUMMARY] GitHub integration not configured, skipping PR fetch')
    return []
  }

  const { token, repo } = serverEnv.integrations.github

  try {
    // Calculate 24 hours ago for the search query
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)
    const since = yesterday.toISOString().split('T')[0] // Format as YYYY-MM-DD
    
    // Use GitHub Search API to find PRs merged in the last 24 hours
    // This is more reliable than sorting by 'updated' which includes comments, labels, etc.
    const searchQuery = `repo:${repo} is:pr is:merged merged:>=${since}`
    
    // Use centralized URL getter (handles mock/real mode)
    const url = serverEnv.integrations.github.getSearchUrl(searchQuery)
    
    console.log('[PR SUMMARY] Fetching merged PRs from GitHub Search API:', url)
    console.log('[PR SUMMARY] Mock mode:', serverEnv.integrations.github.useMock)
    
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github.v3+json',
    }
    
    // Only add Authorization header for real GitHub API
    if (!serverEnv.integrations.github.useMock && token) {
      headers.Authorization = `token ${token}`
    }
    
    const response = await fetch(url, { headers })

    if (!response.ok) {
      throw new Error(`GitHub API error: ${response.status} ${response.statusText}`)
    }

    const data = await response.json()
    const prs = data.items || []
    
    console.log('[PR SUMMARY] Fetched', prs.length, 'merged PRs from GitHub (total:', data.total_count || 0, ')')

    // Map to our format - search API already filtered by merge date
    // Note: Search API returns merged_at inside pull_request object, not at top level
    const mergedPRs = prs
      .filter((pr: any) => pr.pull_request?.merged_at) // Extra safety check
      .map((pr: any) => ({
        number: pr.number,
        title: pr.title,
        url: pr.html_url,
        mergedAt: new Date(pr.pull_request.merged_at),
      }))

    console.log('[PR SUMMARY] Found', mergedPRs.length, 'PRs merged in last 24 hours')
    
    return mergedPRs
  } catch (error) {
    console.error('[PR SUMMARY] Error fetching merged PRs:', error)
    throw error
  }
}

// Internal function for backward compatibility with email summaries
async function getMergedPRsForEmail(): Promise<{
  count: number
  prs: Array<{
    number: number
    title: string
    url: string
    mergedAt: string
  }>
}> {
  try {
    const mergedPRs = await getMergedPRs()
    return {
      count: mergedPRs.length,
      prs: mergedPRs.map(pr => ({
        ...pr,
        mergedAt: pr.mergedAt.toISOString(),
      })),
    }
  } catch (error) {
    console.error('[GITHUB PR] Error in getMergedPRsForEmail:', error)
    return { count: 0, prs: [] }
  }
}

async function checkResendAPI(): Promise<{
  status: 'online' | 'offline' | 'error'
  error?: string
}> {
  console.log('[API HEALTH] Checking Resend API...')
  
  try {
    if (!process.env.RESEND_API_KEY) {
      return {
        status: 'error',
        error: 'RESEND_API_KEY not configured'
      }
    }
    
    // Test Resend API with a simple validation request
    const { Resend } = await import('resend')
    const resend = new Resend(process.env.RESEND_API_KEY)
    
    // Make a simple test request to validate the API key
    // We'll try to get the API key info or make a minimal request
    const response = await resend.domains.list()
    
    console.log(`[API HEALTH] Resend API: Online`)
    console.log(`[API HEALTH] Domains count: ${response.data?.length || 0}`)
    
    return {
      status: 'online'
    }
    
  } catch (error) {
    console.error('[API HEALTH] Resend API error:', error)
    return {
      status: 'offline',
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

async function getDeviceCoinStats(yesterdayIso: string): Promise<Array<{
  deviceId: string
  petName: string
  petType: string
  userName: string
  coinsEarned: number
  coinsSpent: number
  netCoins: number
  lastSeenAt: string
}>> {
  console.log('[DEVICE COINS] Getting device coin stats...')
  const supabaseClient = getSupabaseClient()
  
  // Get all paired devices
  const { data: devices, error: devicesError } = await supabaseClient
    .from('devices')
    .select('id, pet_name, pet_type, user_id, created_at, last_seen_at')
    .eq('status', 'paired')
  
  if (devicesError || !devices) {
    console.error('[DEVICE COINS] Error fetching devices:', devicesError)
    return []
  }
  
  const deviceStats = []
  
  for (const device of devices) {
    // Get user name
    const { data: profile } = await supabaseClient
      .from('profiles')
      .select('name')
      .eq('id', device.user_id)
      .single()
    
    // Calculate coins earned (transactions since yesterday, after device was paired)
    const { data: earnings } = await supabaseClient
      .from('transactions')
      .select('amount')
      .eq('user_id', device.user_id)
      .eq('status', 'completed')
      .in('type', ['deposit', 'internal'])
      .gt('amount', 0)
      .gte('created_at', device.created_at)  // Only after device paired
      .gte('created_at', yesterdayIso)  // In last 24 hours
    
    const coinsEarned = earnings?.reduce((sum, tx) => sum + tx.amount, 0) || 0
    
    // Calculate coins spent (from pending_spends table)
    const { data: spends } = await supabaseClient
      .from('pending_spends')
      .select('amount')
      .eq('device_id', device.id)
      .gte('timestamp', yesterdayIso)
    
    const coinsSpent = spends?.reduce((sum, s) => sum + s.amount, 0) || 0
    
    deviceStats.push({
      deviceId: device.id,
      petName: device.pet_name,
      petType: device.pet_type,
      userName: profile?.name || 'Unknown',
      coinsEarned,
      coinsSpent,
      netCoins: coinsEarned - coinsSpent,
      lastSeenAt: device.last_seen_at || device.created_at
    })
  }
  
  console.log(`[DEVICE COINS] Found ${deviceStats.length} devices`)
  return deviceStats
}

async function performBalanceAudit(): Promise<{
  status: 'passed' | 'failed'
  totalUsers: number
  usersWithDiscrepancies: number
  totalDiscrepancy: number
  discrepancies: Array<{
    email: string
    profileBalance: number
    calculatedBalance: number
    difference: number
  }>
}> {
  console.log('[BALANCE AUDIT] Starting balance audit...')
  const supabaseClient = getSupabaseClient()
  
  // Get all active profiles (exclude deleted accounts)
  const { data: profiles, error: profilesError } = await supabaseClient
    .from('profiles')
    .select('id, email, balance')
    .neq('status', 'deleted')
    .order('created_at', { ascending: false })

  if (profilesError) {
    console.error('[BALANCE AUDIT] Error fetching profiles:', profilesError)
    return {
      status: 'failed',
      totalUsers: 0,
      usersWithDiscrepancies: 0,
      totalDiscrepancy: 0,
      discrepancies: []
    }
  }

  const discrepancies: Array<{
    email: string
    profileBalance: number
    calculatedBalance: number
    difference: number
  }> = []

  let totalDiscrepancy = 0

  for (const profile of profiles || []) {
    // Calculate balance from transactions
    const { data: transactions, error: txError } = await supabaseClient
      .from('transactions')
      .select('amount, type')
      .eq('user_id', profile.id)
      .eq('status', 'completed')

    if (txError) {
      console.error(`[BALANCE AUDIT] Error fetching transactions for ${profile.email}:`, txError)
      continue
    }

    // Calculate balance from transactions
    const calculatedBalance = transactions?.reduce((sum, tx) => {
      if (tx.type === 'deposit') {
        return sum + tx.amount
      } else if (tx.type === 'withdrawal') {
        return sum - tx.amount
      } else if (tx.type === 'internal') {
        // Internal transactions can be positive (incoming) or negative (outgoing)
        // The amount already has the correct sign, so just add it
        return sum + tx.amount
      }
      return sum
    }, 0) || 0

    const difference = profile.balance - calculatedBalance

    if (difference !== 0) {
      discrepancies.push({
        email: profile.email,
        profileBalance: profile.balance,
        calculatedBalance: calculatedBalance,
        difference: difference
      })
      totalDiscrepancy += Math.abs(difference)
    }
  }

  const status = discrepancies.length === 0 ? 'passed' : 'failed'
  
  console.log(`[BALANCE AUDIT] Audit complete: ${status}`)
  console.log(`[BALANCE AUDIT] Total users: ${profiles?.length || 0}`)
  console.log(`[BALANCE AUDIT] Users with discrepancies: ${discrepancies.length}`)
  console.log(`[BALANCE AUDIT] Total discrepancy: ${totalDiscrepancy}`)

  return {
    status,
    totalUsers: profiles?.length || 0,
    usersWithDiscrepancies: discrepancies.length,
    totalDiscrepancy,
    discrepancies
  }
}

export interface BalanceBreakdown {
  userBalances: number       // Sum of every profile.balance (suspended/deleted accounts' sats are still on the node)
  openIssuesBalance: number  // Rewards held for open, non-deleted posts
  unclaimedRewards: number   // Funded rewards of approved anonymous fixes not yet paid out
  donationsBalance: number   // Completed donations (held by Ganamos, not credited to any user)
  paidOrdersBalance: number  // Paid pet orders
  gamePotsHeld?: number      // Bets held in live game rooms (owed back to players)
  adjustments: number        // Operator credits/debits (node_balance_adjustments)
  totalAppBalance: number    // Sum of the above; should equal the node balance
}

const PAGE = 1000

/** Sums a column across every matching row (PostgREST caps a select at 1000 rows). */
async function sumRows(
  build: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any }>,
  column: string
): Promise<number> {
  let total = 0
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1)
    if (error) throw new Error(`[BALANCE] ${error.message ?? error}`)
    for (const row of data ?? []) total += Number(row[column]) || 0
    if (!data || data.length < PAGE) return total
  }
}

/**
 * Rewards of approved anonymous fixes that haven't been paid out. Only funded
 * rewards count: an unfunded legacy reward was never on the node.
 */
async function sumUnclaimedFundedRewards(db: SupabaseClient<any>): Promise<number> {
  const rows: Array<{ id: string; reward: number }> = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('posts')
      .select('id, reward')
      .eq('fixed', true).is('fixed_by', null).is('deleted_at', null).gt('reward', 0)
      .is('anonymous_reward_paid_at', null).is('reward_paid_at', null)
      .order('id').range(from, from + PAGE - 1)
    if (error) throw new Error(`[BALANCE] ${error.message ?? error}`)
    rows.push(...(data ?? []))
    if (!data || data.length < PAGE) break
  }
  let total = 0
  for (const row of rows) {
    const { data: funded, error } = await db.rpc('post_reward_is_funded', { p_post_id: row.id })
    if (error) throw new Error(`[BALANCE] post_reward_is_funded: ${error.message ?? error}`)
    if (funded === true) total += Number(row.reward) || 0
  }
  return total
}

/**
 * Every sat the app accounts for. The node balance is the source of truth;
 * this should equal it, give or take in-flight payments.
 */
export async function getAppBalanceBreakdown(client: SupabaseClient<Database>): Promise<BalanceBreakdown> {
  const db = client as SupabaseClient<any>
  const [userBalances, openIssuesBalance, unclaimedRewards, donationsBalance, paidOrdersBalance, adjustments] = await Promise.all([
    sumRows((f, t) => db.from('profiles').select('balance').order('id').range(f, t), 'balance'),
    sumRows(
      (f, t) => db.from('posts').select('reward').eq('fixed', false).is('deleted_at', null).gt('reward', 0).order('id').range(f, t),
      'reward'
    ),
    sumUnclaimedFundedRewards(db),
    sumRows((f, t) => db.from('donations').select('amount').eq('status', 'completed').order('id').range(f, t), 'amount'),
    sumRows((f, t) => db.from('pet_orders').select('total_price_sats').eq('payment_status', 'paid').order('id').range(f, t), 'total_price_sats'),
    sumRows((f, t) => db.from('node_balance_adjustments').select('amount').order('id').range(f, t), 'amount'),
  ])
  // Bets held in live game rooms left the players' balances but are still owed
  const { data: held, error: heldError } = await db.rpc('game_rooms_held_sats')
  if (heldError) throw new Error(`[BALANCE] game_rooms_held_sats: ${heldError.message ?? heldError}`)
  const gamePotsHeld = Number(held) || 0
  return {
    userBalances,
    openIssuesBalance,
    unclaimedRewards,
    donationsBalance,
    paidOrdersBalance,
    gamePotsHeld,
    adjustments,
    totalAppBalance: userBalances + openIssuesBalance + unclaimedRewards + donationsBalance + paidOrdersBalance + gamePotsHeld + adjustments,
  }
}

export interface DailySummaryData {
  nodeBalance: {
    channel_balance: number
    pending_balance: number
    onchain_balance: number
    total_balance: number
  }
  /** Set when the node balance couldn't be read (total_balance is then 0, not real) */
  nodeBalanceError?: string
  /** Where the node balance moved on its own since the last reconciliation */
  nodeTelemetry?: NodeTelemetry
  // Balance breakdown - all sats in the system
  balanceBreakdown: BalanceBreakdown
  // Legacy field for backwards compatibility
  appTotalBalance: number
  balanceAudit: {
    status: 'passed' | 'failed'
    totalUsers: number
    usersWithDiscrepancies: number
    totalDiscrepancy: number
    discrepancies: Array<{
      email: string
      profileBalance: number
      calculatedBalance: number
      difference: number
    }>
  }
  devices: Array<{
    deviceId: string
    petName: string
    petType: string
    userName: string
    coinsEarned: number
    coinsSpent: number
    netCoins: number
    lastSeenAt: string
  }>
  apiHealth: {
    voltage: {
      status: 'online' | 'offline' | 'error'
      nodeBalance: number
      discrepancy: number
      error?: string
    }
    groq: {
      status: 'online' | 'offline' | 'error'
      error?: string
    }
    resend: {
      status: 'online' | 'offline' | 'error'
      error?: string
    }
  }
  last24Hours: {
    transactions: {
      count: number
    }
    deposits: {
      count: number
      amount: number
    }
    withdrawals: {
      count: number
      amount: number
    }
    rewards: {
      count: number
      amount: number
    }
    earnings: {
      count: number
      amount: number
    }
    activeUsers: number
  }
  /** Referral alerts sent (a referrer over the daily threshold) and paid pet orders refunded, last 24 hours */
  notices?: {
    referralAlerts: number
    refunds: number
  }
  /** The last 24 hours: users, jobs, fixes, money, orders, pets, and what needs the admin */
  activity?: DailyActivity
  mergedPRs: {
    count: number
    prs: Array<{
      number: number
      title: string
      url: string
      mergedAt: string
    }>
  }
}

export async function getDailySummaryData(): Promise<DailySummaryData> {
  console.log('[DATA DEBUG] Starting getDailySummaryData function')
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  const yesterdayIso = yesterday.toISOString()
  console.log('[DATA DEBUG] Yesterday ISO:', yesterdayIso)

  // Get node balance directly from LND (no HTTP self-call to avoid rate limiting)
  console.log('[DATA DEBUG] Fetching node balance directly from LND...')
  const nodeBalanceData = await getNodeBalanceDirect()
  console.log('[DATA DEBUG] Node balance data:', JSON.stringify(nodeBalanceData, null, 2))

  const supabaseClient = getSupabaseClient()
  
  const balanceBreakdown = await getAppBalanceBreakdown(supabaseClient)

  // Node telemetry since the last operator reconciliation (or the last 7 days)
  let nodeTelemetry: NodeTelemetry | undefined
  if (nodeBalanceData.success) {
    try {
      const { data: lastAdj } = await (supabaseClient as SupabaseClient<any>)
        .from('node_balance_adjustments')
        .select('created_at')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      const since = lastAdj?.created_at ? new Date(lastAdj.created_at) : new Date(Date.now() - 7 * 86400_000)
      nodeTelemetry = await getNodeTelemetry(since)
    } catch (error) {
      console.error('[NODE TELEMETRY] Failed:', error)
    }
  }

  // Legacy field for backwards compatibility
  const appTotalBalance = balanceBreakdown.userBalances

  // Get transactions in last 24 hours
  const { data: transactions } = await supabaseClient
    .from('transactions')
    .select('type, amount, status')
    .gte('created_at', yesterdayIso)
    .eq('status', 'completed')

  const transactionsCount = transactions?.length || 0
  const deposits = transactions?.filter(t => t.type === 'deposit') || []
  const withdrawals = transactions?.filter(t => t.type === 'withdrawal') || []

  // Get posts created in last 24 hours (rewards)
  const { data: createdPosts } = await supabaseClient
    .from('posts')
    .select('reward')
    .gte('created_at', yesterdayIso)

  const rewardsCount = createdPosts?.length || 0
  const rewardsAmount = createdPosts?.reduce((sum, post) => sum + post.reward, 0) || 0

  // Get posts completed in last 24 hours (earnings)
  const { data: completedPosts } = await supabaseClient
    .from('posts')
    .select('reward')
    .gte('fixed_at', yesterdayIso)
    .eq('fixed', true)

  const earningsCount = completedPosts?.length || 0
  const earningsAmount = completedPosts?.reduce((sum, post) => sum + post.reward, 0) || 0

  // Get active users (users who had any transaction, created post, or fixed post in last 24 hours)
  const { data: activeUserIds } = await supabaseClient
    .rpc('get_active_users_last_24h', { since_timestamp: yesterdayIso })

  const activeUsers = activeUserIds?.length || 0

  // Referral alerts and pet order refunds (lib/referral-admin.ts), last 24 hours
  const notices = await getNoticeCounts(supabaseClient as SupabaseClient<any>, yesterdayIso)

  // Last 24 hours of activity; never throws (a failed metric shows as n/a)
  const activity = await collectDailyActivity(supabaseClient as SupabaseClient<any>)

  // Perform balance audit
  const balanceAudit = await performBalanceAudit()

  // Get device coin stats
  const devices = await getDeviceCoinStats(yesterdayIso)

  // Check API health and get merged PRs
  const [voltageHealth, groqHealth, resendHealth, mergedPRsData] = await Promise.all([
    checkVoltageAPI(),
    checkGroqAPI(),
    checkResendAPI(),
    getMergedPRsForEmail()
  ])

  return {
    nodeBalance: nodeBalanceData.balances,
    nodeBalanceError: nodeBalanceData.success ? undefined : nodeBalanceData.error || 'Could not read the node balance.',
    nodeTelemetry,
    balanceBreakdown,
    appTotalBalance, // Legacy field
    balanceAudit,
    devices,
    apiHealth: {
      voltage: voltageHealth,
      groq: groqHealth,
      resend: resendHealth
    },
    last24Hours: {
      transactions: {
        count: transactionsCount
      },
      deposits: {
        count: deposits.length,
        amount: deposits.reduce((sum, d) => sum + d.amount, 0)
      },
      withdrawals: {
        count: withdrawals.length,
        amount: withdrawals.reduce((sum, w) => sum + w.amount, 0)
      },
      rewards: {
        count: rewardsCount,
        amount: rewardsAmount
      },
      earnings: {
        count: earningsCount,
        amount: earningsAmount
      },
      activeUsers
    },
    notices,
    activity,
    mergedPRs: mergedPRsData
  }
}

async function getNoticeCounts(db: SupabaseClient<any>, sinceIso: string): Promise<{ referralAlerts: number; refunds: number }> {
  const count = async (table: string, column: string) => {
    const { count, error } = await db.from(table).select('*', { count: 'exact', head: true }).gte(column, sinceIso)
    if (error) {
      console.error(`[DAILY SUMMARY] ${table} count failed:`, error.message)
      return 0
    }
    return count || 0
  }
  const [referralAlerts, refunds] = await Promise.all([
    count('referral_alerts', 'created_at'),
    count('pet_orders', 'refund_alerted_at'),
  ])
  return { referralAlerts, refunds }
}

export { BALANCE_TOLERANCE_SATS, SURPLUS_ALERT_SATS, balanceVerdict } from './daily-summary-email'

/**
 * Sats the node holds back to pay the closing fee of channels it opened. LND
 * leaves it out of the channel balance and moves it with on-chain fee rates,
 * so counting it keeps fee swings from showing up as a balance difference.
 * Null when telemetry couldn't read the channels.
 */
export function closingFeeReserveSats(data: DailySummaryData): number | null {
  const t = data.nodeTelemetry
  if (!t || t.errors.includes('channels')) return null
  return t.channels.closingFeeReserve
}

/**
 * The admin's daily email. Difference = node (channel + pending + on-chain +
 * closing-fee reserve) − app (everything owed or held): positive is a surplus
 * on the node, negative a shortfall. See lib/daily-summary-email.ts.
 */
export function generateEmailHTML(data: DailySummaryData, date: Date = new Date()): string {
  const b = data.balanceBreakdown
  const reserve = closingFeeReserveSats(data)
  // Compared against the app: channel + pending + on-chain + closing-fee reserve
  const node = data.nodeBalance.total_balance + (reserve ?? 0)
  const difference = node - b.totalAppBalance
  const nodeUnavailable = Boolean(data.nodeBalanceError)
  const verdict = balanceVerdict(nodeUnavailable ? null : difference, { nodeError: data.nodeBalanceError })
  const diffColor = TONES[verdict.tone].text

  const details: Array<[string, string]> = [
    ['Node balance', nodeUnavailable ? 'Unavailable' : `<strong>${sats(node)}</strong>${reserve === null ? ' (closing-fee reserve not counted: channels unreadable)' : ''}`],
    ['App balance', `<strong>${sats(b.totalAppBalance)}</strong>`],
    ['Difference (node − app)', nodeUnavailable ? 'Unknown' : `<strong style="color:${diffColor};">${signedSats(difference)}</strong>`],
    ['User balances', sats(b.userBalances)],
    ['Open rewards', sats(b.openIssuesBalance)],
  ]
  if (b.unclaimedRewards) details.push(['Unclaimed rewards', sats(b.unclaimedRewards)])
  if (b.donationsBalance) details.push(['Donations', sats(b.donationsBalance)])
  if (b.paidOrdersBalance) details.push(['Pet orders', sats(b.paidOrdersBalance)])
  if (b.gamePotsHeld) details.push(['Game bets held', sats(b.gamePotsHeld)])
  if (b.adjustments) details.push(['Operator credit', signedSats(b.adjustments)])
  if (data.notices?.referralAlerts) details.push(['Referral alerts today', `<a href="${EMAIL_BASE_URL}/admin/referrals">${data.notices.referralAlerts}</a>`])
  if (data.notices?.refunds) details.push(['Refunds today', `<a href="${EMAIL_BASE_URL}/admin/orders">${data.notices.refunds}</a>`])

  // Node-side movement that the app ledger doesn't see
  const t = data.nodeTelemetry
  if (t && !nodeUnavailable) {
    const sinceLabel = new Date(t.since).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })
    details.push(
      ['Node: channel / on-chain / closing-fee reserve', `${sats(data.nodeBalance.channel_balance)} / ${sats(data.nodeBalance.onchain_balance)} / ${reserve === null ? 'unknown' : sats(reserve)}`],
      [`Routing fees earned since ${sinceLabel}`, `${signedSats(t.routingFeesEarned.sats)} (${t.routingFeesEarned.events} forwards)`],
      [`Fees paid since ${sinceLabel}`, `${signedSats(-t.paymentFeesPaid.sats)} (${t.paymentFeesPaid.payments} payments)`],
      [`Payments received since ${sinceLabel}`, `${sats(t.invoicesSettled.sats)} (${t.invoicesSettled.count} invoices)`],
      ['Closing-fee reserve', reserve === null
        ? 'Unknown (channels unreadable), not counted in the node balance'
        : `${sats(reserve)}, counted in the node balance; ${sats(t.channels.anchorReserve)} in anchors, not counted (${t.channels.opened} of ${t.channels.count} channels opened by us)`],
    )
    if (t.channels.inFlight) details.push(['Payments in flight', sats(t.channels.inFlight)])
    if (t.onchainUnconfirmed) details.push(['Unconfirmed on-chain', sats(t.onchainUnconfirmed)])
    if (t.errors.length) details.push(['Telemetry unavailable', escapeHtml(t.errors.join(', '))])
  }
  const audit = data.balanceAudit
  if (audit) {
    details.push(['Per-user ledger audit', audit.status === 'passed'
      ? `Passed (${audit.totalUsers} users)`
      : `<span style="color:#b91c1c;">${audit.usersWithDiscrepancies} of ${audit.totalUsers} users don't match their transactions (${sats(audit.totalDiscrepancy)} total)</span>`])
  }

  const dateLabel = date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })

  return renderEmail({
    theme: 'amber',
    title: 'Daily Summary',
    preheader: summaryPreheader(verdict, data.activity),
    paragraphs: [`<span style="color:#6b7280;">${escapeHtml(dateLabel)}</span>`],
    blocks: summaryBlocks({
      verdict,
      treasuryRows: details,
      activity: data.activity,
      apiHealth: data.apiHealth as any,
      now: data.activity ? new Date(data.activity.now) : date,
    }),
    button: { label: 'Open Admin', href: `${EMAIL_BASE_URL}/admin` },
  })
}

export async function sendDailySummaryEmail(toEmail: string = 'admin@example.com') {
  console.log('[DAILY SUMMARY DEBUG] Starting sendDailySummaryEmail function')
  console.log('[DAILY SUMMARY DEBUG] toEmail:', toEmail)
  
  try {
    console.log('[DAILY SUMMARY DEBUG] Generating daily summary data...')
    const data = await getDailySummaryData()
    console.log('[DAILY SUMMARY DEBUG] Data generated successfully:', JSON.stringify(data, null, 2))
    
    console.log('[DAILY SUMMARY DEBUG] Generating email content...')
    const now = new Date()
    const emailHTML = generateEmailHTML(data, now)
    console.log('[DAILY SUMMARY DEBUG] Email HTML generated, length:', emailHTML.length)
    
    console.log('[DAILY SUMMARY DEBUG] About to call sendEmail...')
    const result = await sendEmail(
      toEmail,
      `Ganamos Daily Summary - ${now.toLocaleDateString('en-US', { timeZone: 'America/New_York' })}`,
      emailHTML
    )
    console.log('[DAILY SUMMARY DEBUG] sendEmail result:', JSON.stringify(result, null, 2))

    if (result.success) {
      console.log('[DAILY SUMMARY DEBUG] Daily summary email sent successfully')
      return { success: true, messageId: result.messageId }
    } else {
      console.error('[DAILY SUMMARY DEBUG] Failed to send daily summary email:', result.error)
      return { success: false, error: result.error }
    }
  } catch (error) {
    console.error('[DAILY SUMMARY DEBUG] Exception in sendDailySummaryEmail:', error)
    console.error('[DAILY SUMMARY DEBUG] Exception stack:', error instanceof Error ? error.stack : 'No stack')
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Send daily PR summary to Sphinx tribe
 */
export async function sendPRSummaryToSphinx() {
  console.log('[PR SUMMARY] Starting sendPRSummaryToSphinx function')
  
  try {
    // Import Sphinx integration
    const { postToSphinx, isSphinxEnabled } = await import('./sphinx')
    
    // Check if Sphinx is enabled
    if (!isSphinxEnabled()) {
      console.log('[PR SUMMARY] Sphinx integration is disabled')
      return { success: false, error: 'Sphinx integration is not enabled' }
    }
    
    console.log('[PR SUMMARY] Fetching merged PRs...')
    const mergedPRs = await getMergedPRs()
    console.log(`[PR SUMMARY] Found ${mergedPRs.length} merged PRs`)
    
    // Format the message for Sphinx
    const date = new Date().toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    })
    
    let content = `📊 Ganamos Daily Development Update - ${date}\n\n`
    
    if (mergedPRs.length === 0) {
      content += `No pull requests were merged in the last 24 hours.`
    } else {
      content += `🚀 ${mergedPRs.length} pull request${mergedPRs.length > 1 ? 's' : ''} merged:\n\n`
      
      mergedPRs.forEach((pr, index) => {
        content += `${index + 1}. ${pr.title}\n   ${pr.url}\n\n`
      })
      
      content += `Keep building! 💪`
    }
    
    console.log('[PR SUMMARY] Sending to Sphinx...')
    console.log('[PR SUMMARY] Content:', content)
    
    // Use Sphinx API directly to post the message
    // We need to call the Sphinx bot API with the formatted message
    const { serverEnv } = await import('./env')
    
    if (!serverEnv?.integrations.sphinx.isConfigured) {
      return { success: false, error: 'Sphinx configuration is incomplete' }
    }
    
    const sphinxApiUrl = serverEnv.integrations.sphinx.apiUrl
    const config = {
      chatPubkey: serverEnv.integrations.sphinx.chatPubkey,
      botId: serverEnv.integrations.sphinx.botId,
      botSecret: serverEnv.integrations.sphinx.botSecret
    }
    
    console.log('[PR SUMMARY] Sphinx API URL:', sphinxApiUrl)
    console.log('[PR SUMMARY] Config:', {
      chatPubkey: config.chatPubkey?.substring(0, 20) + '...',
      botId: config.botId,
      botSecret: config.botSecret ? '***SET***' : 'NOT SET'
    })
    
    const response = await fetch(sphinxApiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        chat_pubkey: config.chatPubkey,
        bot_id: config.botId,
        content: content,
        bot_secret: config.botSecret,
        action: 'broadcast'
      })
    })
    
    console.log('[PR SUMMARY] Sphinx API HTTP status:', response.status)
    
    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`Sphinx API error: ${response.status} - ${errorText}`)
    }
    
    const result = await response.json()
    
    // Log full response for debugging
    console.log('[PR SUMMARY] Sphinx API response:', JSON.stringify(result, null, 2))

    // Check for explicit error responses
    if (result.success === false || result.error) {
      throw new Error(`Sphinx returned error: ${result.error || 'Unknown error'}`)
    }

    // Validate that Sphinx actually broadcasted the message
    // A successful broadcast should return a message_id
    if (!result.message_id && result.success !== true) {
      console.warn('[PR SUMMARY] Sphinx response lacks message confirmation:', result)
      throw new Error('Sphinx did not confirm message was sent - missing message_id')
    }

    console.log('[PR SUMMARY] Successfully posted to Sphinx, message_id:', result.message_id)
    return { success: true, prCount: mergedPRs.length }
    
  } catch (error) {
    console.error('[PR SUMMARY] Exception in sendPRSummaryToSphinx:', error)
    console.error('[PR SUMMARY] Exception stack:', error instanceof Error ? error.stack : 'No stack')
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
}
