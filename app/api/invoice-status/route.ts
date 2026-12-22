import { NextRequest, NextResponse } from 'next/server'
import { checkInvoice } from '@/lib/lightning'
import { getL402RootKeys, verifyMacaroon, l402ClientIp, type Macaroon } from '@/lib/l402'
import { checkRateLimit } from '@/lib/rate-limiter'

// Force dynamic rendering for this route
export const dynamic = 'force-dynamic'

/**
 * Has an L402 invoice been paid? Used by browsers paying a job's invoice from
 * another wallet (no account): once it's paid they need the preimage to make
 * the L402 token. Agents paying with their own wallet already have it.
 *
 * POST /api/invoice-status  { macaroon }  ->  { success, settled, r_hash, preimage }
 *   The macaroon from the 402 challenge proves the caller is the one the
 *   invoice was issued to (it is signed with the L402 root key, and its
 *   identifier is the payment hash). The preimage is returned only for that
 *   invoice and only once the node says it is SETTLED (LND also reports a
 *   preimage for unpaid invoices, which must not leak).
 *
 * GET /api/invoice-status?r_hash=<hex>  ->  { success, settled, r_hash }
 *   Kept for old clients: settled or not, never a preimage.
 *
 * Both are rate-limited per IP. No cookies or sessions are involved, so CORS
 * stays open for the reference site and other front ends.
 */

const HEX_HASH = /^[0-9a-f]{64}$/i
const LIMIT = { windowMs: 60_000, maxRequests: 60 }

function cors(res: NextResponse) {
  res.headers.set('Access-Control-Allow-Origin', '*')
  res.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.headers.set('Access-Control-Allow-Headers', 'Content-Type')
  res.headers.set('Cache-Control', 'no-store')
  return res
}

const json = (body: unknown, status = 200) => cors(NextResponse.json(body, { status }))

function limited(request: NextRequest) {
  const ip = l402ClientIp(request.headers)
  return !checkRateLimit(`invoice-status:${ip}`, LIMIT).allowed
}

/** settled only when the node says so, by both flags */
function isSettled(status: any): boolean {
  return !!status?.success && status.settled === true && status.state === 'SETTLED'
}

export async function GET(request: NextRequest) {
  try {
    if (limited(request)) return json({ error: 'Too many requests' }, 429)
    const rHash = new URL(request.url).searchParams.get('r_hash')
    if (!rHash) return json({ error: 'r_hash parameter is required' }, 400)
    if (!HEX_HASH.test(rHash)) return json({ error: 'Invalid r_hash' }, 400)

    const status = await checkInvoice(rHash)
    if (!status.success) return json({ success: false, settled: false, r_hash: rHash, error: 'Failed to check invoice status' })
    return json({ success: true, settled: isSettled(status), r_hash: rHash })
  } catch (error) {
    console.error('Error checking invoice status:', error)
    return json({ error: 'Failed to check invoice status' }, 500)
  }
}

export async function POST(request: NextRequest) {
  try {
    if (limited(request)) return json({ error: 'Too many requests' }, 429)

    const body = await request.json().catch(() => null)
    const encoded = typeof body?.macaroon === 'string' ? body.macaroon.trim() : ''
    if (!encoded || encoded.length > 8192) return json({ error: 'macaroon is required' }, 400)

    let macaroon: Macaroon
    try {
      macaroon = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))
    } catch {
      return json({ error: 'Malformed macaroon' }, 400)
    }
    if (!macaroon || typeof macaroon !== 'object' || typeof macaroon.identifier !== 'string' || !Array.isArray(macaroon.caveats)) {
      return json({ error: 'Malformed macaroon' }, 400)
    }

    const { verify: keys } = getL402RootKeys()
    if (!keys.some((k) => verifyMacaroon(macaroon, k))) {
      return json({ error: 'Invalid macaroon' }, 401)
    }

    const rHash = macaroon.identifier
    if (!HEX_HASH.test(rHash)) return json({ error: 'Malformed macaroon' }, 400)

    const status = await checkInvoice(rHash)
    if (!status.success) {
      return json({ success: false, settled: false, r_hash: rHash, preimage: null, error: 'Failed to check invoice status' })
    }
    const settled = isSettled(status)
    const preimage = settled ? (status as any).preimage : null
    // The preimage must really be this invoice's
    const valid =
      typeof preimage === 'string' &&
      /^[0-9a-f]{64}$/i.test(preimage) &&
      (await sha256Hex(preimage)) === rHash.toLowerCase()

    return json({ success: true, settled, r_hash: rHash, preimage: settled && valid ? preimage : null })
  } catch (error) {
    console.error('Error checking invoice status:', error)
    return json({ error: 'Failed to check invoice status' }, 500)
  }
}

async function sha256Hex(hex: string) {
  const crypto = await import('crypto')
  return crypto.createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex')
}

export async function OPTIONS() {
  return cors(new NextResponse(null, { status: 200 }))
}
