import { describe, it, expect, vi, beforeEach } from 'vitest'
import crypto from 'crypto'
import { NextRequest } from 'next/server'

vi.mock('@/lib/lightning', () => ({ checkInvoice: vi.fn(), createInvoice: vi.fn() }))

import { GET, POST, OPTIONS } from '@/app/api/invoice-status/route'
import { checkInvoice, createInvoice } from '@/lib/lightning'
import { createMacaroon, getL402RootKeys, verifyL402Token, createL402Challenge, L402_SERVICES } from '@/lib/l402'

/**
 * /api/invoice-status: a browser paying a job's L402 invoice from another
 * wallet (no account) gets the preimage once the invoice is paid, by proving
 * with the macaroon that the invoice is theirs. Nobody else gets a preimage,
 * and an unpaid invoice never yields one.
 */

let ipCounter = 0
const preimageFor = () => crypto.randomBytes(32).toString('hex')
const hashOf = (preimage: string) => crypto.createHash('sha256').update(Buffer.from(preimage, 'hex')).digest('hex')
const macaroonFor = (hash: string, key = getL402RootKeys().current) =>
  Buffer.from(JSON.stringify(createMacaroon(hash, L402_SERVICES.posts.location, key, [{ condition: 'amount', value: '1010' }]))).toString('base64')

function post(body: unknown, ip?: string) {
  return POST(
    new NextRequest('http://localhost/api/invoice-status', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip ?? `10.0.0.${++ipCounter}` },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  )
}
const get = (q: string, ip?: string) =>
  GET(new NextRequest(`http://localhost/api/invoice-status${q}`, { headers: { 'x-forwarded-for': ip ?? `10.1.0.${++ipCounter}` } }))

const settledWith = (preimage: string) => ({ success: true, settled: true, state: 'SETTLED', amountPaid: '1010', preimage }) as any
const openWith = (preimage: string) => ({ success: true, settled: false, state: 'OPEN', amountPaid: '0', preimage }) as any

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/invoice-status (with the macaroon)', () => {
  it('returns the preimage for your paid invoice', async () => {
    const pre = preimageFor()
    const hash = hashOf(pre)
    vi.mocked(checkInvoice).mockResolvedValue(settledWith(pre))
    const res = await post({ macaroon: macaroonFor(hash) })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, settled: true, r_hash: hash, preimage: pre })
    expect(checkInvoice).toHaveBeenCalledWith(hash)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
  })

  it('never returns a preimage while the invoice is unpaid (LND reports one for open invoices)', async () => {
    const pre = preimageFor()
    vi.mocked(checkInvoice).mockResolvedValue(openWith(pre))
    const data = await (await post({ macaroon: macaroonFor(hashOf(pre)) })).json()
    expect(data).toMatchObject({ success: true, settled: false, preimage: null })
  })

  it.each(['ACCEPTED', 'CANCELED', undefined])('settled=true with state %s is not settled: no preimage', async state => {
    const pre = preimageFor()
    vi.mocked(checkInvoice).mockResolvedValue({ ...settledWith(pre), state })
    expect(await (await post({ macaroon: macaroonFor(hashOf(pre)) })).json()).toMatchObject({ settled: false, preimage: null })
  })

  it("won't hand over a preimage that isn't this invoice's", async () => {
    const pre = preimageFor()
    vi.mocked(checkInvoice).mockResolvedValue(settledWith(preimageFor()))
    expect(await (await post({ macaroon: macaroonFor(hashOf(pre)) })).json()).toMatchObject({ settled: true, preimage: null })
  })

  it('refuses a macaroon signed with another key (forged)', async () => {
    const pre = preimageFor()
    vi.mocked(checkInvoice).mockResolvedValue(settledWith(pre))
    const res = await post({ macaroon: macaroonFor(hashOf(pre), 'attacker-key') })
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Invalid macaroon' })
    expect(checkInvoice).not.toHaveBeenCalled()
  })

  it('refuses a real macaroon edited to point at another invoice', async () => {
    const victim = hashOf(preimageFor())
    const m = JSON.parse(Buffer.from(macaroonFor(hashOf(preimageFor())), 'base64').toString())
    m.identifier = victim
    const res = await post({ macaroon: Buffer.from(JSON.stringify(m)).toString('base64') })
    expect(res.status).toBe(401)
    expect(checkInvoice).not.toHaveBeenCalled()
  })

  it.each([
    ['nothing', {}],
    ['not base64 JSON', { macaroon: '!!!not-a-macaroon' }],
    ['JSON without fields', { macaroon: Buffer.from('{"a":1}').toString('base64') }],
    ['a huge value', { macaroon: 'A'.repeat(9000) }],
    ['a bad body', 'not json'],
  ])('rejects %s', async (_l, body) => {
    const res = await post(body)
    expect(res.status).toBe(400)
    expect(checkInvoice).not.toHaveBeenCalled()
  })

  it('a signed macaroon whose identifier is not a payment hash is rejected', async () => {
    const res = await post({ macaroon: macaroonFor('not-a-hash') })
    expect(res.status).toBe(400)
    expect(checkInvoice).not.toHaveBeenCalled()
  })

  it('rate-limits per IP', async () => {
    const pre = preimageFor()
    vi.mocked(checkInvoice).mockResolvedValue(openWith(pre))
    const m = macaroonFor(hashOf(pre))
    let last = 0
    for (let i = 0; i < 61; i++) last = (await post({ macaroon: m }, '203.0.113.7')).status
    expect(last).toBe(429)
  })

  it('anonymous job flow end to end: challenge -> pay elsewhere -> poll with the macaroon -> L402 token works', async () => {
    const pre = preimageFor()
    const hash = hashOf(pre)
    vi.mocked(createInvoice).mockResolvedValue({ success: true, paymentRequest: 'lnbc1010', rHash: hash } as any)
    const challenge = await createL402Challenge(1010, 'Job', L402_SERVICES.posts.location)
    expect(challenge.success).toBe(true)
    const macaroon = challenge.challenge!.macaroon

    // Not paid yet
    vi.mocked(checkInvoice).mockResolvedValue(openWith(pre))
    expect(await (await post({ macaroon })).json()).toMatchObject({ settled: false, preimage: null })

    // Paid from another wallet
    vi.mocked(checkInvoice).mockResolvedValue(settledWith(pre))
    const data = await (await post({ macaroon })).json()
    expect(data.preimage).toBe(pre)

    const verified = await verifyL402Token({ macaroon, preimage: data.preimage }, { service: L402_SERVICES.posts.location })
    expect(verified).toMatchObject({ success: true, paymentHash: hash })
  })
})

describe('GET /api/invoice-status?r_hash= (old clients)', () => {
  it('says whether it is paid, but never returns a preimage', async () => {
    const pre = preimageFor()
    const hash = hashOf(pre)
    vi.mocked(checkInvoice).mockResolvedValue(settledWith(pre))
    const data = await (await get(`?r_hash=${hash}`)).json()
    expect(data).toEqual({ success: true, settled: true, r_hash: hash })
    expect(JSON.stringify(data)).not.toContain(pre)
  })

  it('an unpaid invoice is not settled, and no preimage', async () => {
    const pre = preimageFor()
    vi.mocked(checkInvoice).mockResolvedValue(openWith(pre))
    const data = await (await get(`?r_hash=${hashOf(pre)}`)).json()
    expect(data).toEqual({ success: true, settled: false, r_hash: hashOf(pre) })
  })

  it('requires a hex payment hash', async () => {
    expect((await get('')).status).toBe(400)
    expect((await get('?r_hash=abc')).status).toBe(400)
    expect(checkInvoice).not.toHaveBeenCalled()
  })

  it('reports a node error without details', async () => {
    vi.mocked(checkInvoice).mockResolvedValue({ success: false, error: 'lnd down', details: 'secret' } as any)
    const data = await (await get(`?r_hash=${'a'.repeat(64)}`)).json()
    expect(data).toMatchObject({ success: false, settled: false })
    expect(JSON.stringify(data)).not.toContain('secret')
  })

  it('rate-limits per IP', async () => {
    vi.mocked(checkInvoice).mockResolvedValue(openWith(preimageFor()))
    let last = 0
    for (let i = 0; i < 61; i++) last = (await get(`?r_hash=${'b'.repeat(64)}`, '203.0.113.9')).status
    expect(last).toBe(429)
  })
})

it('OPTIONS allows GET and POST from any origin', async () => {
  const res = await OPTIONS()
  expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET, POST, OPTIONS')
  expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
})
