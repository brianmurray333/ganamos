import { describe, it, expect, beforeEach, vi } from 'vitest'

const invoices = vi.hoisted(() => ({ amount: 500 as number | null, valid: true }))
vi.mock('@/lib/lightning-validation', () => ({
  validateLightningInvoice: () => invoices.valid,
  extractInvoiceAmount: () => invoices.amount,
}))
vi.mock('@/lib/lightning', () => ({ payInvoice: vi.fn() }))

import { payOwedDonations, donationBackoffMinutes, MAX_DONATION_SATS, DAILY_DONATION_CAP_SATS } from '@/lib/pet-shop/donations'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

let db: FakeSupabase
let finished: any[]

function setup(rows: Array<{ id: string; amount: number; status?: string; attempts?: number; paid_at?: string }>, withdrawalsEnabled = true) {
  db = createFakeSupabase({
    pet_shop_donations: rows.map((r) => ({ status: 'owed', attempts: 0, ...r })),
    system_settings: [{ id: 'main', withdrawals_enabled: withdrawalsEnabled }],
  }).install()
  finished = []
  // Same rules as the SQL: claim owed → paying; finish only from paying
  db.rpcHandlers.pet_shop_claim_donations = () => {
    const due = db.tables.pet_shop_donations.filter((d: any) => d.status === 'owed')
    for (const d of due) { d.status = 'paying'; d.attempts += 1 }
    return { data: due.map((d: any) => ({ ...d })), error: null }
  }
  db.rpcHandlers.pet_shop_finish_donation = (a: any) => {
    const d = db.tables.pet_shop_donations.find((x: any) => x.id === a.p_id && x.status === 'paying')
    if (d) Object.assign(d, { status: a.p_status, payment_hash: a.p_payment_hash ?? d.payment_hash })
    finished.push(a)
    return { data: !!d, error: null }
  }
}

const lnurl = (overrides: Record<string, unknown> = {}) =>
  vi.fn(async (url: string) => {
    const body = url.includes('/.well-known/lnurlp/')
      ? { tag: 'payRequest', callback: 'https://pay.example.com/cb', minSendable: 1000, maxSendable: 100_000_000, ...overrides }
      : { pr: 'lnbc5u1pfake' }
    return new Response(JSON.stringify(body), { status: 200 })
  }) as unknown as typeof fetch

beforeEach(() => {
  invoices.amount = 500
  invoices.valid = true
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('payOwedDonations', () => {
  it('defaults to the OpenSats address and can be switched off', async () => {
    const { DEFAULT_DONATION_ADDRESS } = await import('@/lib/pet-shop/donations')
    expect(DEFAULT_DONATION_ADDRESS).toBe('opensats@npub.cash')
    setup([{ id: 'd1', amount: 500 }])
    const pay = vi.fn()
    const r = await payOwedDonations(db.adminClient, { address: 'OFF', pay: pay as any })
    expect(r.skipped).toBe('no_address')
    expect(pay).not.toHaveBeenCalled()
  })

  it('does nothing without an address', async () => {
    setup([{ id: 'd1', amount: 500 }])
    const pay = vi.fn()
    const r = await payOwedDonations(db.adminClient, { address: '', pay })
    expect(r.skipped).toBe('no_address')
    expect(pay).not.toHaveBeenCalled()
    expect(db.tables.pet_shop_donations[0].status).toBe('owed')
  })

  it('pays an exact invoice and records the proof', async () => {
    setup([{ id: 'd1', amount: 500 }])
    const pay = vi.fn(async () => ({ success: true, paymentHash: 'h1', data: { payment_preimage: 'p1' } }))
    const fetchImpl = lnurl()
    const r = await payOwedDonations(db.adminClient, { address: 'fund@example.com', pay: pay as any, fetchImpl })
    expect(r).toMatchObject({ claimed: 1, paid: 1 })
    expect((fetchImpl as any).mock.calls[1][0]).toContain('amount=500000')
    expect(db.tables.pet_shop_donations[0]).toMatchObject({ status: 'paid', payment_hash: 'h1' })
    expect(finished[0]).toMatchObject({ p_payment_preimage: 'p1', p_lightning_address: 'fund@example.com' })
  })

  it('never pays an invoice for a different amount', async () => {
    setup([{ id: 'd1', amount: 500 }])
    invoices.amount = 5000
    const pay = vi.fn()
    const r = await payOwedDonations(db.adminClient, { address: 'fund@example.com', pay, fetchImpl: lnurl() })
    expect(pay).not.toHaveBeenCalled()
    expect(r.retry).toBe(1)
    expect(db.tables.pet_shop_donations[0].status).toBe('owed')
    expect(finished[0].p_error).toMatch(/mismatch/)
  })

  it('respects the address limits', async () => {
    setup([{ id: 'd1', amount: 500 }])
    const pay = vi.fn()
    await payOwedDonations(db.adminClient, { address: 'fund@example.com', pay, fetchImpl: lnurl({ minSendable: 1_000_000 }) })
    expect(pay).not.toHaveBeenCalled()
    expect(finished[0].p_error).toMatch(/limits/)
  })

  it('does not pay twice: a second run finds nothing to claim', async () => {
    setup([{ id: 'd1', amount: 500 }])
    const pay = vi.fn(async () => ({ success: true, paymentHash: 'h1', data: {} }))
    await payOwedDonations(db.adminClient, { address: 'fund@example.com', pay: pay as any, fetchImpl: lnurl() })
    await payOwedDonations(db.adminClient, { address: 'fund@example.com', pay: pay as any, fetchImpl: lnurl() })
    expect(pay).toHaveBeenCalledTimes(1)
  })

  it('leaves a payment with an unclear result for a person (no retry)', async () => {
    setup([{ id: 'd1', amount: 500 }])
    const pay = vi.fn(async () => { throw new Error('socket hang up') })
    const r = await payOwedDonations(db.adminClient, { address: 'fund@example.com', pay: pay as any, fetchImpl: lnurl() })
    expect(r.unclear).toBe(1)
    expect(db.tables.pet_shop_donations[0].status).toBe('paying')
    const again = await payOwedDonations(db.adminClient, { address: 'fund@example.com', pay: pay as any, fetchImpl: lnurl() })
    expect(again.claimed).toBe(0)
  })

  it('retries a refused payment later and backs off', async () => {
    setup([{ id: 'd1', amount: 500 }])
    const pay = vi.fn(async () => ({ success: false, error: 'Payment failed: no route', data: { payment_error: 'no route' } }))
    const r = await payOwedDonations(db.adminClient, { address: 'fund@example.com', pay: pay as any, fetchImpl: lnurl() })
    expect(r.retry).toBe(1)
    expect(db.tables.pet_shop_donations[0].status).toBe('owed')
    expect(donationBackoffMinutes(1)).toBe(5)
    expect(donationBackoffMinutes(4)).toBe(40)
    expect(donationBackoffMinutes(20)).toBe(1440)
  })

  it('never pays more than the dearest shop item, whatever the row says', async () => {
    setup([{ id: 'd1', amount: MAX_DONATION_SATS + 1 }])
    const pay = vi.fn()
    const r = await payOwedDonations(db.adminClient, { address: 'fund@example.com', pay: pay as any, fetchImpl: lnurl() })
    expect(pay).not.toHaveBeenCalled()
    expect(r.failed).toBe(1)
    expect(db.tables.pet_shop_donations[0].status).toBe('failed')
  })

  it('stops at the daily cap and leaves the rest owed', async () => {
    setup([
      { id: 'old', amount: DAILY_DONATION_CAP_SATS - 300, status: 'paid', paid_at: new Date().toISOString() },
      { id: 'd1', amount: 500 },
    ])
    const pay = vi.fn()
    const r = await payOwedDonations(db.adminClient, { address: 'fund@example.com', pay: pay as any, fetchImpl: lnurl() })
    expect(pay).not.toHaveBeenCalled()
    expect(r.capped).toBe(1)
    expect(db.tables.pet_shop_donations[1].status).toBe('owed')
  })

  it('pays nothing while withdrawals are switched off', async () => {
    setup([{ id: 'd1', amount: 500 }], false)
    const pay = vi.fn()
    const r = await payOwedDonations(db.adminClient, { address: 'fund@example.com', pay: pay as any, fetchImpl: lnurl() })
    expect(r.skipped).toBe('withdrawals_disabled')
    expect(pay).not.toHaveBeenCalled()
    expect(db.tables.pet_shop_donations[0].status).toBe('owed')
  })

  it('caps the routing fee', async () => {
    setup([{ id: 'd1', amount: 500 }])
    const pay = vi.fn(async () => ({ success: true, paymentHash: 'h1', data: { payment_preimage: 'p1' } }))
    await payOwedDonations(db.adminClient, { address: 'fund@example.com', pay: pay as any, fetchImpl: lnurl() })
    expect(pay).toHaveBeenCalledWith('lnbc5u1pfake', undefined, { feeLimitSats: 5 })
  })
})
