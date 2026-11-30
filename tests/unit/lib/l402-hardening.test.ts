/**
 * L402 hardening: root-key handling (fail closed, rotation), endpoint binding
 * and the paid-amount check in verifyL402Token.
 */
import crypto from 'crypto'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/lib/lightning', () => ({
  createInvoice: vi.fn(),
  checkInvoice: vi.fn(),
}))

import { createMacaroon, verifyL402Token, createL402Challenge, getL402RootKeys } from '@/lib/l402'
import { createInvoice, checkInvoice } from '@/lib/lightning'

const KEY = 'k'.repeat(40)
const OLD_KEY = 'o'.repeat(40)
const preimage = crypto.randomBytes(32).toString('hex')
const paymentHash = crypto.createHash('sha256').update(Buffer.from(preimage, 'hex')).digest('hex')

function token(rootKey: string, { location = 'ganamos-posts', amount = '1010' } = {}) {
  const mac = createMacaroon(paymentHash, location, rootKey, [
    { condition: 'action', value: 'create_post' },
    { condition: 'amount', value: amount },
    { condition: 'expires', value: String(Date.now() + 60_000) },
  ])
  return { macaroon: Buffer.from(JSON.stringify(mac)).toString('base64'), preimage }
}

const env = { ...process.env }
beforeEach(() => {
  vi.clearAllMocks()
  process.env.L402_ROOT_KEY = KEY
  delete process.env.L402_ROOT_KEY_PREVIOUS
  vi.mocked(checkInvoice).mockResolvedValue({ success: true, settled: true, amountPaid: '1010', state: 'SETTLED' } as any)
})
afterEach(() => {
  process.env = { ...env }
})

describe('verifyL402Token', () => {
  it('accepts a valid paid token', async () => {
    expect(await verifyL402Token(token(KEY))).toMatchObject({ success: true, paymentHash })
  })

  it('rejects a macaroon signed with another key (forgery)', async () => {
    expect(await verifyL402Token(token('attacker-key'))).toMatchObject({ success: false, error: 'Invalid macaroon signature' })
  })

  it('rejects a token whose invoice paid less than its amount caveat', async () => {
    vi.mocked(checkInvoice).mockResolvedValue({ success: true, settled: true, amountPaid: '10', state: 'SETTLED' } as any)
    expect(await verifyL402Token(token(KEY))).toMatchObject({ success: false, error: 'Invoice paid less than required' })
  })

  it('rejects when the node does not report the amount paid', async () => {
    vi.mocked(checkInvoice).mockResolvedValue({ success: true, settled: true, state: 'SETTLED' } as any)
    expect(await verifyL402Token(token(KEY))).toMatchObject({ success: false })
  })

  it('binds a token to the endpoint it was issued for', async () => {
    const fixFee = token(KEY, { location: 'ganamos-fixes', amount: '10' })
    vi.mocked(checkInvoice).mockResolvedValue({ success: true, settled: true, amountPaid: '10', state: 'SETTLED' } as any)
    expect(await verifyL402Token(fixFee, { service: 'ganamos-posts' })).toMatchObject({ success: false })
    expect(await verifyL402Token(fixFee, { service: 'ganamos-fixes' })).toMatchObject({ success: true })
  })

  it('keeps accepting tokens signed with the previous key during a rotation', async () => {
    const old = token(OLD_KEY)
    expect(await verifyL402Token(old)).toMatchObject({ success: false })
    process.env.L402_ROOT_KEY_PREVIOUS = OLD_KEY
    expect(await verifyL402Token(old)).toMatchObject({ success: true })
  })
})

describe('root key in production', () => {
  beforeEach(() => {
    ;(process.env as any).NODE_ENV = 'production'
  })

  it('refuses to issue invoices without a configured key', async () => {
    delete process.env.L402_ROOT_KEY
    const result = await createL402Challenge(1010, 'memo', 'ganamos-posts')
    expect(result.success).toBe(false)
    expect(createInvoice).not.toHaveBeenCalled()
  })

  it('refuses the public default key', async () => {
    process.env.L402_ROOT_KEY = 'default-root-key-change-in-production'
    expect(() => getL402RootKeys()).toThrow()
    expect(await verifyL402Token(token('default-root-key-change-in-production'))).toMatchObject({ success: false })
  })

  it('signs new challenges with the current key and sets the endpoint action', async () => {
    vi.mocked(createInvoice).mockResolvedValue({ success: true, rHash: paymentHash, paymentRequest: 'lnbc1' } as any)
    const result = await createL402Challenge(10, 'memo', 'ganamos-fixes')
    const mac = JSON.parse(Buffer.from(result.challenge!.macaroon, 'base64').toString())
    expect(mac.location).toBe('ganamos-fixes')
    expect(mac.caveats).toContainEqual({ condition: 'action', value: 'submit_fix' })
    vi.mocked(checkInvoice).mockResolvedValue({ success: true, settled: true, amountPaid: '10', state: 'SETTLED' } as any)
    expect(await verifyL402Token({ macaroon: result.challenge!.macaroon, preimage })).toMatchObject({ success: true })
  })
})
