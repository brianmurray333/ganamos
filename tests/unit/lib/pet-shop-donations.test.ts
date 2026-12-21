import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createHash } from 'crypto'

vi.mock('@/lib/lightning', () => ({ payInvoice: vi.fn(), lndRequest: vi.fn() }))

import {
  payOwedDonations,
  donationBackoffMinutes,
  checkInvoice,
  lookupLightningAddress,
  DEFAULT_DONATION_ADDRESS,
  DAILY_DONATION_CAP_SATS,
  MAX_DONATION_SATS,
} from '@/lib/pet-shop/donations'
import { SHOP_ITEMS } from '@/lib/pet-shop/catalog'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const ADDRESS = 'fund@pay.example.com'
const METADATA = '[["text/plain","Donate"],["text/identifier","fund@pay.example.com"]]'
const DESC_HASH = createHash('sha256').update(METADATA).digest('hex')
const HASH = 'ab'.repeat(32)
const NOW = Date.parse('2026-12-21T12:00:00Z')

let db: FakeSupabase

// The SQL functions' rules, on the fake tables
function setup(rows: Array<Record<string, any>>, withdrawalsEnabled = true) {
  db = createFakeSupabase({
    pet_shop_donations: rows.map((r) => ({ status: 'owed', attempts: 0, next_attempt_at: '2000-01-01', created_at: '2026-12-21', ...r })),
    system_settings: [{ id: 'main', withdrawals_enabled: withdrawalsEnabled }],
  }).install()
  const rowsOf = () => db.tables.pet_shop_donations as any[]
  db.rpcHandlers.pet_shop_claim_donation = ({ p_daily_cap, p_max_amount }: any) => {
    if (rowsOf().some((d) => d.status === 'paying' || d.status === 'sending')) return { data: [], error: null }
    const d = rowsOf().find((x) => x.status === 'owed' && Date.parse(x.next_attempt_at) <= Date.now())
    if (!d) return { data: [], error: null }
    if (d.amount > p_max_amount) { d.status = 'review'; return { data: [], error: null } }
    const day = rowsOf().filter((x) => ['paid', 'paying', 'sending'].includes(x.status)).reduce((s, x) => s + x.amount, 0)
    if (day + d.amount > p_daily_cap) return { data: [], error: null }
    Object.assign(d, { status: 'paying', attempts: d.attempts + 1, claimed_at: new Date(NOW).toISOString(), payment_hash: null })
    return { data: [{ ...d }], error: null }
  }
  db.rpcHandlers.pet_shop_mark_sending = (a: any) => {
    const d = rowsOf().find((x) => x.id === a.p_id && x.status === 'paying')
    if (d) Object.assign(d, { status: 'sending', payment_request: a.p_payment_request, payment_hash: a.p_payment_hash })
    return { data: !!d, error: null }
  }
  db.rpcHandlers.pet_shop_finish_donation = (a: any) => {
    const d = rowsOf().find((x) => x.id === a.p_id && (x.status === 'paying' || x.status === 'sending'))
    if (d && !(a.p_status === 'paid' && !d.payment_hash)) Object.assign(d, { status: a.p_status, last_error: a.p_error, payment_preimage: a.p_payment_preimage ?? d.payment_preimage, next_attempt_at: a.p_next_attempt_at ?? d.next_attempt_at })
    return { data: !!d, error: null }
  }
}

const lnurl = (overrides: Record<string, unknown> = {}, pr = 'lnbc5u1pfake') =>
  vi.fn(async (url: string) => {
    const body = url.includes('/.well-known/lnurlp/')
      ? { tag: 'payRequest', callback: 'https://pay.example.com/cb', minSendable: 1000, maxSendable: 100_000_000, metadata: METADATA, ...overrides }
      : { pr }
    return new Response(JSON.stringify(body), { status: 200 })
  }) as unknown as typeof fetch

// LND: decodes invoices and lists payments
function lnd(decode: Record<string, unknown> = {}, payments: any[] = []) {
  return vi.fn(async (endpoint: string) => {
    if (endpoint.startsWith('/v1/payreq/')) {
      return { success: true, data: { num_msat: '500000', timestamp: String(NOW / 1000), expiry: '3600', description_hash: DESC_HASH, payment_hash: HASH, ...decode } }
    }
    if (endpoint.startsWith('/v1/payments')) return { success: true, data: { payments } }
    return { success: false }
  })
}

const run = (o: Record<string, any> = {}) =>
  payOwedDonations(db.adminClient, { address: ADDRESS, fetchImpl: lnurl(), lnd: lnd(), now: () => NOW, ...o })

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})

describe('payOwedDonations', () => {
  it('pays OpenSats by default and can be switched off', async () => {
    expect(DEFAULT_DONATION_ADDRESS).toBe('opensats@npub.cash')
    setup([{ id: 'd1', amount: 500 }])
    const pay = vi.fn()
    const r = await run({ address: 'OFF', pay })
    expect(r.skipped).toBe('no_address')
    expect(pay).not.toHaveBeenCalled()
  })

  it('pays an exact, checked invoice, saving its hash before paying', async () => {
    setup([{ id: 'd1', amount: 500 }])
    const pay = vi.fn(async () => {
      expect(db.tables.pet_shop_donations[0]).toMatchObject({ status: 'sending', payment_hash: HASH })
      return { success: true, paymentHash: 'x', data: { payment_preimage: 'p1' } }
    })
    const r = await run({ pay })
    expect(r.paid).toBe(1)
    expect(pay).toHaveBeenCalledWith('lnbc5u1pfake', undefined, { feeLimitSats: 5 })
    expect(db.tables.pet_shop_donations[0]).toMatchObject({ status: 'paid', payment_preimage: 'p1' })
  })

  it('pays one donation per run', async () => {
    setup([{ id: 'd1', amount: 500 }, { id: 'd2', amount: 500 }])
    const pay = vi.fn(async () => ({ success: true, paymentHash: 'x', data: {} }))
    await run({ pay })
    expect(pay).toHaveBeenCalledTimes(1)
    expect(db.tables.pet_shop_donations[1].status).toBe('owed')
  })

  it.each([
    ['a different amount', { num_msat: '600000' }],
    ['an expired invoice', { timestamp: String(NOW / 1000 - 4000) }],
    ['an invoice not tied to the address (description hash)', { description_hash: 'cd'.repeat(32) }],
  ])('never pays %s', async (_label, decode) => {
    setup([{ id: 'd1', amount: 500 }])
    const pay = vi.fn()
    const r = await run({ pay, lnd: lnd(decode) })
    expect(pay).not.toHaveBeenCalled()
    expect(r.retry).toBe(1)
    expect(db.tables.pet_shop_donations[0].status).toBe('owed')
  })

  it('refuses a testnet invoice and a callback on another host', async () => {
    setup([{ id: 'd1', amount: 500 }])
    const pay = vi.fn()
    await run({ pay, fetchImpl: lnurl({}, 'lntb5u1pfake') })
    setup([{ id: 'd1', amount: 500 }])
    await run({ pay, fetchImpl: lnurl({ callback: 'https://evil.example.org/cb' }) })
    expect(pay).not.toHaveBeenCalled()
    await expect(lookupLightningAddress(ADDRESS, lnurl({ callback: 'http://pay.example.com/cb' }))).rejects.toThrow(/https/)
  })

  it('checks the invoice with LND, not just its prefix', async () => {
    await expect(checkInvoice(lnd(), 'lnbc5u1pfake', 500, METADATA)).resolves.toBe(HASH)
    await expect(checkInvoice(lnd({ num_msat: '500001' }), 'lnbc5u1pfake', 500, METADATA)).rejects.toThrow(/amount/)
  })

  it('sends a refused payment back to owed with a backoff', async () => {
    setup([{ id: 'd1', amount: 500 }])
    const pay = vi.fn(async () => ({ success: false, error: 'Payment failed: no route', details: { payment_error: 'no route' } }))
    const r = await run({ pay })
    expect(r.retry).toBe(1)
    expect(db.tables.pet_shop_donations[0].status).toBe('owed')
    expect(donationBackoffMinutes(1)).toBe(5)
  })

  it('leaves an unclear payment in flight, then settles it from LND (sent → paid)', async () => {
    setup([{ id: 'd1', amount: 500 }, { id: 'd2', amount: 500 }])
    const pay = vi.fn(async () => ({ success: false, error: 'LND API error: 500' }))
    const r = await run({ pay })
    expect(r.unclear).toBe(1)
    expect(db.tables.pet_shop_donations[0].status).toBe('sending')

    // Next minute: still too new to judge, and nothing else is claimed
    const r2 = await run({ pay, now: () => NOW + 60_000 })
    expect(r2.skipped).toBe('in_flight')
    expect(pay).toHaveBeenCalledTimes(1)

    // Later: LND says it went out
    const r3 = await run({ pay: vi.fn(), now: () => NOW + 5 * 60_000, lnd: lnd({}, [{ payment_hash: HASH, status: 'SUCCEEDED', payment_preimage: 'pp' }]) })
    expect(r3.settled).toBe('paid')
    expect(db.tables.pet_shop_donations[0]).toMatchObject({ status: 'paid', payment_preimage: 'pp' })
  })

  it('settles an unclear payment LND never took back to owed (never twice)', async () => {
    setup([{ id: 'd1', amount: 500 }])
    await run({ pay: vi.fn(async () => { throw new Error('timeout') }) })
    expect(db.tables.pet_shop_donations[0].status).toBe('sending')
    const pay = vi.fn()
    // In flight at LND: wait
    const waiting = await run({ pay, now: () => NOW + 20 * 60_000, lnd: lnd({}, [{ payment_hash: HASH, status: 'IN_FLIGHT' }]) })
    expect(waiting.skipped).toBe('in_flight')
    // No record after 10 minutes: nothing went out
    const r = await run({ pay, now: () => NOW + 20 * 60_000, lnd: lnd({}, []) })
    expect(r.settled).toBe('reset')
    expect(pay).not.toHaveBeenCalled()
  })

  it('resets a claim that stopped before an invoice was saved', async () => {
    setup([{ id: 'd1', amount: 500, status: 'paying', attempts: 1, claimed_at: new Date(NOW - 5 * 60_000).toISOString() }])
    const r = await run({ pay: vi.fn(), address: 'off' })
    expect(r.settled).toBe('reset')
    expect(db.tables.pet_shop_donations[0].status).toBe('owed')
  })

  it('keeps every shop price under the per-payment limit and sends bigger rows to review', async () => {
    expect(Math.max(...SHOP_ITEMS.map((i) => i.price))).toBeLessThanOrEqual(MAX_DONATION_SATS)
    setup([{ id: 'd1', amount: MAX_DONATION_SATS + 1 }])
    const pay = vi.fn()
    await run({ pay })
    expect(pay).not.toHaveBeenCalled()
    expect(db.tables.pet_shop_donations[0].status).toBe('review')
  })

  it('waits at the daily cap', async () => {
    setup([{ id: 'old', amount: DAILY_DONATION_CAP_SATS - 300, status: 'paid' }, { id: 'd1', amount: 500 }])
    const pay = vi.fn()
    const r = await run({ pay })
    expect(r.claimed).toBe(0)
    expect(pay).not.toHaveBeenCalled()
    expect(db.tables.pet_shop_donations[1]).toMatchObject({ status: 'owed', attempts: 0 })
  })

  it('pays nothing while withdrawals are switched off', async () => {
    setup([{ id: 'd1', amount: 500 }], false)
    const pay = vi.fn()
    const r = await run({ pay })
    expect(r.skipped).toBe('withdrawals_disabled')
    expect(pay).not.toHaveBeenCalled()
  })
})
