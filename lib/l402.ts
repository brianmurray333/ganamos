/**
 * L402 (Lightning HTTP 402 Protocol) implementation
 * Based on the L402 specification: https://docs.lightning.engineering/the-lightning-network/l402
 * 
 * L402 combines Macaroons for authentication with Lightning payments for authorization.
 * The flow is:
 * 1. Client makes request without L402 token
 * 2. Server responds with 402 Payment Required + Lightning invoice + Macaroon
 * 3. Client pays Lightning invoice, getting preimage
 * 4. Client makes request with L402 token (Macaroon + preimage)
 * 5. Server validates token and processes request
 */

import crypto from 'crypto'
import { createInvoice, checkInvoice } from './lightning'

// Simple macaroon implementation for L402
// In production, you'd want to use a proper macaroon library
export interface Macaroon {
  identifier: string
  location: string
  signature: string
  caveats: Caveat[]
}

export interface Caveat {
  condition: string
  value: string
}

export interface L402Challenge {
  macaroon: string // Base64 encoded macaroon
  invoice: string  // Lightning payment request
}

export interface L402Token {
  macaroon: string // Base64 encoded macaroon
  preimage: string // Payment preimage (hex)
}

/**
 * Create a simple macaroon for L402
 * This is a simplified implementation - in production use a proper macaroon library
 */
export function createMacaroon(identifier: string, location: string, rootKey: string, caveats: Caveat[] = []): Macaroon {
  // Simple signature based on identifier + location + root key
  const data = identifier + location + rootKey + JSON.stringify(caveats)
  const signature = crypto.createHmac('sha256', rootKey).update(data).digest('hex')
  
  return {
    identifier,
    location,
    signature,
    caveats
  }
}

/**
 * Verify a macaroon signature (constant-time comparison)
 */
export function verifyMacaroon(macaroon: Macaroon, rootKey: string): boolean {
  if (!macaroon || typeof macaroon.signature !== 'string') return false
  const data = macaroon.identifier + macaroon.location + rootKey + JSON.stringify(macaroon.caveats)
  const expected = Buffer.from(crypto.createHmac('sha256', rootKey).update(data).digest('hex'), 'utf8')
  const actual = Buffer.from(macaroon.signature, 'utf8')
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
}

const DEFAULT_ROOT_KEY = 'default-root-key-change-in-production'
let warnedShortKey = false

/**
 * Keys for signing and verifying macaroons.
 *
 * - L402_ROOT_KEY signs new macaroons and verifies tokens.
 * - L402_ROOT_KEY_PREVIOUS (optional) also verifies tokens, so the root key
 *   can be rotated without breaking tokens agents already hold (open jobs,
 *   unclaimed rewards). Remove it once those have run their course.
 *
 * In production a missing or default root key fails closed: with a known key
 * anyone could forge macaroons. A short key is logged (rotate it), not refused,
 * so an existing deployment keeps working.
 */
export function getL402RootKeys(): { current: string; verify: string[] } {
  const current = process.env.L402_ROOT_KEY
  const previous = process.env.L402_ROOT_KEY_PREVIOUS
  const isProd = process.env.NODE_ENV === 'production'
  const usable = (k?: string): k is string => !!k && k !== DEFAULT_ROOT_KEY
  if (!usable(current)) {
    if (isProd) throw new Error('L402_ROOT_KEY is not configured')
    return { current: DEFAULT_ROOT_KEY, verify: [DEFAULT_ROOT_KEY] }
  }
  if (isProd && current.length < 32 && !warnedShortKey) {
    warnedShortKey = true
    console.error('[L402] L402_ROOT_KEY is shorter than 32 characters; rotate it to a long random secret')
  }
  return { current, verify: usable(previous) && previous !== current ? [current, previous] : [current] }
}

/** Which signed service ("location") an endpoint accepts, and its action caveat. */
export const L402_SERVICES = {
  posts: { location: 'ganamos-posts', action: 'create_post' },
  fixes: { location: 'ganamos-fixes', action: 'submit_fix' },
} as const

/**
 * Create an L402 challenge (402 Payment Required response)
 * @param amount Amount in satoshis
 * @param memo Description for the invoice
 * @param service Service identifier (e.g., "ganamos-posts")
 * @returns L402 challenge with macaroon and invoice
 */
export async function createL402Challenge(
  amount: number,
  memo: string,
  service: string = "ganamos-api"
): Promise<{ success: boolean; challenge?: L402Challenge; error?: string }> {
  try {
    const rootKey = getL402RootKeys().current // fails closed before any invoice is made

    // Create Lightning invoice
    const invoiceResult = await createInvoice(amount, memo)
    if (!invoiceResult.success) {
      return { success: false, error: invoiceResult.error }
    }

    // Create macaroon with payment hash as identifier
    const identifier = invoiceResult.rHash! // Payment hash
    const location = service
    
    // Add caveats for this specific use case
    const caveats: Caveat[] = [
      { condition: 'action', value: service === L402_SERVICES.fixes.location ? L402_SERVICES.fixes.action : L402_SERVICES.posts.action },
      { condition: 'amount', value: amount.toString() },
      { condition: 'expires', value: (Date.now() + 3600000).toString() } // 1 hour from now
    ]

    const macaroon = createMacaroon(identifier, location, rootKey, caveats)
    const macaroonBase64 = Buffer.from(JSON.stringify(macaroon)).toString('base64')

    return {
      success: true,
      challenge: {
        macaroon: macaroonBase64,
        invoice: invoiceResult.paymentRequest!
      }
    }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create L402 challenge'
    }
  }
}

/**
 * Verify an L402 token
 * @param token L402 token with macaroon and preimage
 * @param options.skipExpiry If true, skip the expiry caveat check (for status polling with persistent tokens)
 * @param options.service If set, the macaroon must have been issued for this
 *   service (its signed location), e.g. a fix-fee token can't create a post
 * @returns Verification result with payment hash if valid
 */
export async function verifyL402Token(token: L402Token, options?: { skipExpiry?: boolean; service?: string }): Promise<{
  success: boolean
  paymentHash?: string
  error?: string
  macaroon?: Macaroon
}> {
  try {
    // Decode macaroon
    const macaroonData = Buffer.from(token.macaroon, 'base64').toString('utf8')
    const macaroon: Macaroon = JSON.parse(macaroonData)
    if (!macaroon || typeof macaroon !== 'object' || !Array.isArray(macaroon.caveats) || typeof macaroon.identifier !== 'string') {
      return { success: false, error: 'Malformed macaroon' }
    }

    // Verify macaroon signature (current key, or the previous one during a rotation)
    const { verify: keys } = getL402RootKeys()
    if (!keys.some((k) => verifyMacaroon(macaroon, k))) {
      return { success: false, error: 'Invalid macaroon signature' }
    }

    if (options?.service && macaroon.location !== options.service) {
      return { success: false, error: 'This L402 token was issued for a different endpoint' }
    }

    // Check expiry caveat (skipped for status polling — payment proof is permanent)
    if (!options?.skipExpiry) {
      const expiryCaveat = macaroon.caveats.find(c => c.condition === 'expires')
      if (expiryCaveat && parseInt(expiryCaveat.value) < Date.now()) {
        return { success: false, error: 'L402 token expired' }
      }
    }

    // Verify that the preimage corresponds to the payment hash (macaroon identifier)
    const paymentHash = macaroon.identifier
    const preimageHash = crypto.createHash('sha256').update(Buffer.from(token.preimage, 'hex')).digest('hex')
    
    if (preimageHash !== paymentHash) {
      return { success: false, error: 'Preimage does not match payment hash' }
    }

    // Check if the invoice was actually paid
    const invoiceStatus = await checkInvoice(paymentHash)
    if (!invoiceStatus.success || !invoiceStatus.settled) {
      return { success: false, error: 'Invoice not paid' }
    }

    // Defense in depth: the node must confirm at least the amount the
    // macaroon was issued for (not just "some invoice with this hash settled")
    const amountCaveat = macaroon.caveats.find(c => c.condition === 'amount')
    if (amountCaveat) {
      const owed = Number(amountCaveat.value)
      const paid = Number((invoiceStatus as { amountPaid?: string | number }).amountPaid)
      if (!Number.isFinite(owed) || !Number.isFinite(paid) || paid < owed) {
        return { success: false, error: 'Invoice paid less than required' }
      }
    }

    return {
      success: true,
      paymentHash,
      macaroon
    }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to verify L402 token'
    }
  }
}

/**
 * Parse L402 token from Authorization header
 * Format: "L402 <macaroon>:<preimage>"
 */
export function parseL402Header(authHeader: string): L402Token | null {
  if (!authHeader.startsWith('L402 ')) {
    return null
  }

  const token = authHeader.substring(5) // Remove "L402 " prefix
  const [macaroon, preimage] = token.split(':')
  
  if (!macaroon || !preimage) {
    return null
  }

  return { macaroon, preimage }
}

/**
 * Create L402 response headers for 402 Payment Required
 */
export function createL402Headers(challenge: L402Challenge): Record<string, string> {
  return {
    'WWW-Authenticate': `L402 macaroon="${challenge.macaroon}", invoice="${challenge.invoice}"`,
    'Content-Type': 'application/json'
  }
}

/**
 * Backstop cap on unpaid challenges per client IP: every 402 makes the
 * Lightning node create an invoice, which costs the caller nothing. The
 * Vercel firewall rate-limits these paths too; this per-instance limit covers
 * whatever reaches the app.
 */
export const L402_CHALLENGES_PER_MINUTE = 20

export function l402ClientIp(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')
  return (forwarded?.split(',')[0] || headers.get('x-real-ip') || 'unknown').trim()
}
