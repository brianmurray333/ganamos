import { NextRequest, NextResponse } from 'next/server'
import { createL402Challenge, verifyL402Token, parseL402Header, createL402Headers, L402_SERVICES, L402_CHALLENGES_PER_MINUTE, l402ClientIp } from '@/lib/l402'
import { checkRateLimit } from '@/lib/rate-limiter'
import { createFundedAnonymousPostAction } from '@/app/actions/post-actions'
import { v4 as uuidv4 } from '@/lib/uuid'

// Force dynamic rendering for this route
export const dynamic = 'force-dynamic'

// Configuration
const API_ACCESS_FEE = 10 // Fixed 10 sats fee for API access
const MIN_JOB_REWARD = 0 // Minimum job reward in sats
const DEFAULT_JOB_REWARD = 1000 // Default job reward in sats

/**
 * POST /api/posts - Create a new post via L402-protected API
 * 
 * Flow:
 * 1. If no L402 token provided, return 402 Payment Required with invoice
 * 2. If L402 token provided, verify payment and create post
 * 
 * Request body:
 * {
 *   "title": "Post title",
 *   "description": "Post description", 
 *   "image_url": "https://...", // optional
 *   "location": "Location name", // optional
 *   "latitude": 37.7749, // optional
 *   "longitude": -122.4194, // optional
 *   "reward": 1000 // reward in sats (total payment = reward + 10 sats API fee)
 * }
 */
export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('Authorization')
    
    // If no Authorization header, issue L402 challenge
    if (!authHeader) {
      const limit = checkRateLimit(`l402-challenge:${l402ClientIp(request.headers)}`, { maxRequests: L402_CHALLENGES_PER_MINUTE, windowMs: 60_000 })
      if (!limit.allowed) {
        return NextResponse.json(
          { error: 'Too many payment requests. Try again in a minute.' },
          { status: 429, headers: { 'Retry-After': String(Math.max(1, Math.ceil((limit.resetTime - Date.now()) / 1000))) } }
        )
      }
      // Parse request body to get job reward
      const body = await request.json()
      const { reward } = body
      const jobReward = typeof reward === 'number' ? Math.max(MIN_JOB_REWARD, reward) : DEFAULT_JOB_REWARD
      const totalCost = jobReward + API_ACCESS_FEE // Job reward + API fee
      
      return await issueL402Challenge(totalCost, jobReward)
    }

    // Parse L402 token
    const l402Token = parseL402Header(authHeader)
    if (!l402Token) {
      const errorResponse = NextResponse.json(
        { error: 'Invalid Authorization header format. Expected: L402 <macaroon>:<preimage>' },
        { status: 401 }
      )
      
      // Add CORS headers for development
      errorResponse.headers.set('Access-Control-Allow-Origin', '*')
      errorResponse.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      errorResponse.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
      
      return errorResponse
    }

    // Verify L402 token
    const verification = await verifyL402Token(l402Token, { service: L402_SERVICES.posts.location })
    if (!verification.success) {
      const verificationErrorResponse = NextResponse.json(
        { error: `L402 verification failed: ${verification.error}` },
        { status: 401 }
      )
      
      // Add CORS headers for development
      verificationErrorResponse.headers.set('Access-Control-Allow-Origin', '*')
      verificationErrorResponse.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      verificationErrorResponse.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
      
      return verificationErrorResponse
    }

    // Parse request body
    const body = await request.json()
    const { title, description, image_url, location, latitude, longitude, reward } = body

    // Validate required fields
    if (!description || typeof description !== 'string') {
      const validationErrorResponse = NextResponse.json(
        { error: 'Description is required and must be a string' },
        { status: 400 }
      )
      
      // Add CORS headers for development
      validationErrorResponse.headers.set('Access-Control-Allow-Origin', '*')
      validationErrorResponse.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      validationErrorResponse.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
      
      return validationErrorResponse
    }

    if (reward && (typeof reward !== 'number' || reward < 0)) {
      const rewardErrorResponse = NextResponse.json(
        { error: 'Reward must be a non-negative number' },
        { status: 400 }
      )
      
      // Add CORS headers for development
      rewardErrorResponse.headers.set('Access-Control-Allow-Origin', '*')
      rewardErrorResponse.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      rewardErrorResponse.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
      
      return rewardErrorResponse
    }

    // Calculate expected payment (job reward + API fee)
    const jobReward = typeof reward === 'number' ? Math.max(MIN_JOB_REWARD, reward) : DEFAULT_JOB_REWARD
    const expectedTotalPayment = jobReward + API_ACCESS_FEE

    // Verify the payment amount matches the expected total
    const amountCaveat = verification.macaroon?.caveats.find(c => c.condition === 'amount')
    if (amountCaveat && parseInt(amountCaveat.value) !== expectedTotalPayment) {
      const mismatchErrorResponse = NextResponse.json(
        { error: `Payment amount mismatch. Expected ${expectedTotalPayment} sats (${jobReward} reward + ${API_ACCESS_FEE} API fee), but token was for ${amountCaveat.value} sats` },
        { status: 401 }
      )
      
      // Add CORS headers for development
      mismatchErrorResponse.headers.set('Access-Control-Allow-Origin', '*')
      mismatchErrorResponse.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      mismatchErrorResponse.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
      
      return mismatchErrorResponse
    }

    // Replay protection: atomically record this payment hash as used
    const { createServerSupabaseClient } = await import('@/lib/supabase')
    const replaySupabase = createServerSupabaseClient()
    const { error: replayError } = await replaySupabase
      .from('l402_used_tokens')
      .insert({ payment_hash: verification.paymentHash!, endpoint: 'POST /api/posts' })

    if (replayError?.code === '23505') { // unique_violation (PRIMARY KEY conflict)
      // Look up the existing post to return its ID
      const { data: existingPost } = await replaySupabase
        .from('posts')
        .select('id')
        .eq('funding_r_hash', verification.paymentHash!)
        .maybeSingle()

      const replayResponse = NextResponse.json(
        { error: 'This L402 token has already been used to create a post. Pay for a new token to create another post.', existing_post_id: existingPost?.id || null },
        { status: 409 }
      )
      if (process.env.NODE_ENV === 'development') {
        replayResponse.headers.set('Access-Control-Allow-Origin', '*')
        replayResponse.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        replayResponse.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
      }
      return replayResponse
    }

    // Create the post using existing logic
    const postResult = await createFundedAnonymousPostAction({
      description,
      title: typeof title === 'string' ? title : null,
      reward: jobReward, // Use the validated job reward
      image_url: image_url || null,
      has_image: typeof image_url === 'string' && image_url.length > 0,
      location: location || null,
      latitude: latitude || null,
      longitude: longitude || null,
      city: location || null, // Use location as city for now
      funding_r_hash: verification.paymentHash!,
      funding_payment_request: '' // We don't have the original payment request, but it's paid
    })

    if (!postResult.success) {
      const postErrorResponse = NextResponse.json(
        { error: `Failed to create post: ${postResult.error}` },
        { status: 500 }
      )
      
      // Add CORS headers for development
      postErrorResponse.headers.set('Access-Control-Allow-Origin', '*')
      postErrorResponse.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      postErrorResponse.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
      
      return postErrorResponse
    }

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://www.ganamos.earth'

    const successResponse = NextResponse.json({
      success: true,
      post_id: postResult.postId,
      message: 'Job posted successfully. Poll status_url with your L402 token to track fix submissions.',
      job_reward: jobReward,
      api_fee: API_ACCESS_FEE,
      total_paid: expectedTotalPayment,
      payment_hash: verification.paymentHash,
      status_url: `${appUrl}/api/posts/${postResult.postId}`,
    }, { status: 201 })
    
    // Add CORS headers for development only
    if (process.env.NODE_ENV === 'development') {
      successResponse.headers.set('Access-Control-Allow-Origin', '*')
      successResponse.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      successResponse.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
    }
    
    return successResponse

  } catch (error) {
    console.error('Error in /api/posts:', error)
    const errorResponse = NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
    
    // Add CORS headers for development
    errorResponse.headers.set('Access-Control-Allow-Origin', '*')
    errorResponse.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    errorResponse.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
    
    return errorResponse
  }
}

/**
 * Issue L402 challenge (402 Payment Required)
 */
async function issueL402Challenge(totalAmount: number, jobReward: number) {
  const challengeResult = await createL402Challenge(
    totalAmount,
    `Pay ${totalAmount} sats to post job on Ganamos (${jobReward} reward + ${API_ACCESS_FEE} API fee)`,
    L402_SERVICES.posts.location
  )

  if (!challengeResult.success) {
    const challengeErrorResponse = NextResponse.json(
      { error: `Failed to create payment challenge: ${challengeResult.error}` },
      { status: 500 }
    )
    
    // Add CORS headers for development
    challengeErrorResponse.headers.set('Access-Control-Allow-Origin', '*')
    challengeErrorResponse.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    challengeErrorResponse.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
    
    return challengeErrorResponse
  }

  const challengeResponse = NextResponse.json({
    error: 'Payment required to post job',
    total_amount: totalAmount,
    job_reward: jobReward,
    api_fee: API_ACCESS_FEE,
    currency: 'sats',
    message: `Pay ${totalAmount} sats to post your job (${jobReward} reward + ${API_ACCESS_FEE} API fee)`,
    payment_request: challengeResult.challenge!.invoice
  }, { 
    status: 402
  })
  
  // Add L402 headers
  challengeResponse.headers.set('WWW-Authenticate', `L402 macaroon="${challengeResult.challenge!.macaroon}", invoice="${challengeResult.challenge!.invoice}"`)
  
  // Add CORS headers for development only
  if (process.env.NODE_ENV === 'development') {
    challengeResponse.headers.set('Access-Control-Allow-Origin', '*')
    challengeResponse.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    challengeResponse.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
    challengeResponse.headers.set('Access-Control-Expose-Headers', 'WWW-Authenticate')
  }
  
  return challengeResponse
}

/**
 * GET /api/posts - List open jobs (no payment or auth)
 *
 * Public jobs only: not fixed, not deleted, not expired, not awaiting review,
 * and not in a private group. Only public fields are returned.
 *
 * Query: limit (1-50, default 20), offset, unclaimed=true, min_reward, q (title search)
 */
const JOB_FIELDS = 'id, title, description, reward, location, city, latitude, longitude, image_url, created_at, expires_at, claimed'

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const int = (v: string | null, def: number, min: number, max: number) => {
    const n = Number.parseInt(v ?? '', 10)
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def
  }
  const limit = int(params.get('limit'), 20, 1, 50)
  const offset = int(params.get('offset'), 0, 0, 10_000)
  const minReward = int(params.get('min_reward'), 0, 0, Number.MAX_SAFE_INTEGER)
  const unclaimed = params.get('unclaimed') === 'true' || params.get('unclaimed') === '1'
  const q = (params.get('q') ?? '').trim().slice(0, 80)

  try {
    const { createServerSupabaseClient } = await import('@/lib/supabase')
    const supabase = createServerSupabaseClient()
    let query = supabase
      .from('posts')
      .select(JOB_FIELDS, { count: 'exact' })
      .eq('fixed', false)
      .is('deleted_at', null)
      .is('group_id', null)
      .not('under_review', 'is', true)
      .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1)
    if (minReward > 0) query = query.gte('reward', minReward)
    if (unclaimed) query = query.not('claimed', 'is', true)
    if (q) query = query.ilike('title', `%${q.replace(/[%_,()]/g, ' ')}%`)

    const { data, count, error } = await query
    if (error) {
      console.error('GET /api/posts:', error)
      return NextResponse.json({ error: 'Failed to load jobs' }, { status: 500 })
    }

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://www.ganamos.earth'
    return NextResponse.json(
      {
        // Shape documented in openapi.json (PostSummary) and on docs.ganamos.earth
        posts: (data ?? []).map((p: any) => ({
          id: p.id,
          title: p.title,
          description: p.description,
          reward: p.reward,
          location: p.location || p.city || null,
          latitude: p.latitude ?? null,
          longitude: p.longitude ?? null,
          image_url: p.image_url || null,
          claimed: !!p.claimed,
          fixed: false,
          created_at: p.created_at,
          expires_at: p.expires_at ?? null,
          url: `${appUrl}/post/${p.id}`,
        })),
        total: count ?? null,
        limit,
        offset,
        next_offset: (data?.length ?? 0) === limit ? offset + limit : null,
        how_to: {
          post_a_job: 'POST /api/posts with { description, reward } -> 402 + Lightning invoice -> pay -> retry with Authorization: L402 <macaroon>:<preimage>',
          submit_a_fix: 'POST /api/fixes with { post_id, proof_text | proof_image_url, payout_invoice } -> 402 (10 sat) -> pay -> retry with the L402 header',
          mcp: `${appUrl}/api/mcp`,
          openapi: `${appUrl}/openapi.json`,
        },
      },
      { headers: { 'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=30' } }
    )
  } catch (error) {
    console.error('GET /api/posts:', error)
    return NextResponse.json({ error: 'Failed to load jobs' }, { status: 500 })
  }
}

// Handle CORS preflight requests (development only)
export async function OPTIONS() {
  if (process.env.NODE_ENV === 'development') {
    return new NextResponse(null, {
      status: 200,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      },
    })
  }
  
  return new NextResponse(null, { status: 204 })
}
