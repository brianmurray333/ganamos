import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * Admin "Mark shipped" and "Resend shipping email" for Satoshi Pet orders,
 * against the in-memory Supabase fake with Resend mocked. The shipping email
 * goes out once per order (shipped_email_sent_at claim); a failed send
 * releases the claim.
 */

const h = vi.hoisted(() => {
  process.env.ADMIN_EMAIL = 'admin@example.com'
  return { send: null as any }
})

vi.mock('next/headers', () => ({
  cookies: vi.fn(() => ({ get: vi.fn(), getAll: vi.fn(() => []), set: vi.fn() })),
  headers: vi.fn(() => new Map()),
}))

vi.mock('resend', () => {
  h.send = vi.fn(async () => ({ data: { id: 'email-1' }, error: null }))
  return { Resend: vi.fn().mockImplementation(() => ({ emails: { send: h.send } })) }
})

import { markOrderShipped, resendShippedEmail } from '@/app/actions/admin-actions'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

let fake: FakeSupabase

const order = (id: string, extra: Record<string, any> = {}) => ({
  id,
  order_number: `SP-${id.toUpperCase().slice(0, 6).padEnd(6, 'X')}`,
  email: `${id}@example.com`,
  full_name: 'Sam Buyer',
  access_token: 'a'.repeat(64),
  payment_status: 'paid',
  order_status: 'confirmed',
  shipped_at: null,
  tracking_number: null,
  tracking_carrier: null,
  shipped_email_sent_at: null,
  shipped_email_sending_at: null,
  ...extra,
})

beforeEach(() => {
  process.env.RESEND_API_KEY = 'test-resend'
  fake = createFakeSupabase({
    pet_orders: [
      order('paid'),
      order('unpaid', { payment_status: 'pending', order_status: 'pending' }),
      order('cancelled', { order_status: 'cancelled' }),
      order('shipped', { order_status: 'shipped', shipped_at: '2026-12-20T10:00:00.000Z', tracking_number: '9400111', tracking_carrier: 'USPS', shipped_email_sent_at: '2026-12-20T10:00:01.000Z' }),
    ],
  }).install()
  fake.user = { id: 'admin-user', email: 'admin@example.com' }
  h.send.mockReset()
  h.send.mockImplementation(async () => ({ data: { id: 'email-1' }, error: null }))
})

describe('markOrderShipped (admin)', () => {
  it('requires the admin', async () => {
    fake.user = { id: 'someone', email: 'someone@example.com' }
    expect(await markOrderShipped('paid', '9400 1000', 'USPS')).toEqual({ success: false, error: 'Unauthorized' })
    expect(await resendShippedEmail('shipped')).toEqual({ success: false, error: 'Unauthorized' })
    expect(fake.row('pet_orders', 'paid')!.order_status).toBe('confirmed')
    expect(h.send).not.toHaveBeenCalled()
  })

  it('marks a paid order shipped with tracking and emails the buyer once', async () => {
    const result = await markOrderShipped('paid', ' 9400 1000 0000 ', undefined)
    expect(result).toMatchObject({ success: true, emailSent: true })
    const row = fake.row('pet_orders', 'paid')!
    expect(row).toMatchObject({ order_status: 'shipped', tracking_number: '940010000000', tracking_carrier: 'USPS' })
    expect(row.shipped_at).toBeTruthy()
    expect(row.shipped_email_sent_at).toBeTruthy()
    expect(h.send).toHaveBeenCalledTimes(1)
    const msg = h.send.mock.calls[0][0]
    expect(msg.to).toBe('paid@example.com')
    expect(msg.subject).toBe('Your Satoshi Pet is on its way! 🐾')
    expect(msg.html).toContain('https://tools.usps.com/go/TrackConfirmAction?tLabels=940010000000')
  })

  it('works without a tracking number', async () => {
    const result = await markOrderShipped('paid', '', 'USPS')
    expect(result).toMatchObject({ success: true, emailSent: true })
    expect(fake.row('pet_orders', 'paid')).toMatchObject({ order_status: 'shipped', tracking_number: null, tracking_carrier: null })
    expect(h.send.mock.calls[0][0].html).not.toContain('tools.usps.com')
  })

  it('a retry or second click does not send again (and keeps the first shipped_at)', async () => {
    await markOrderShipped('paid', '1Z999', 'UPS')
    const first = { ...fake.row('pet_orders', 'paid')! }
    const again = await markOrderShipped('paid', '1Z999AA', 'UPS')
    expect(again).toMatchObject({ success: true, emailSent: false })
    expect(h.send).toHaveBeenCalledTimes(1)
    const row = fake.row('pet_orders', 'paid')!
    expect(row.tracking_number).toBe('1Z999AA') // tracking can still be corrected
    expect(row.shipped_at).toBe(first.shipped_at)
    expect(row.shipped_email_sent_at).toBe(first.shipped_email_sent_at)
  })

  it('a concurrent double-click sends one email', async () => {
    h.send.mockImplementation(async () => {
      await new Promise(r => setTimeout(r, 20))
      return { data: { id: 'email-1' }, error: null }
    })
    const [a, b] = await Promise.all([markOrderShipped('paid', '', 'USPS'), markOrderShipped('paid', '', 'USPS')])
    expect([a, b].filter(r => r.success && r.emailSent)).toHaveLength(1)
    const other = [a, b].find(r => !(r.success && r.emailSent))!
    expect(other.success).toBe(false)
    if (!other.success) expect(other.error).toMatch(/already being sent/)
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(fake.row('pet_orders', 'paid')).toMatchObject({ order_status: 'shipped', shipped_email_sending_at: null })
    expect(fake.row('pet_orders', 'paid')!.shipped_email_sent_at).toBeTruthy()
  })

  it('a failed send releases the claim and reports the error; the next try sends', async () => {
    h.send.mockImplementationOnce(async () => ({ data: null, error: { message: 'rate limited', name: 'rate_limit_exceeded' } }))
    const failed = await markOrderShipped('paid', '9400', 'USPS')
    expect(failed.success).toBe(false)
    if (!failed.success) expect(failed.error).toMatch(/shipping email failed \(rate limited\)/)
    expect(fake.row('pet_orders', 'paid')).toMatchObject({ order_status: 'shipped', shipped_email_sent_at: null })

    const retry = await markOrderShipped('paid', '9400', 'USPS')
    expect(retry).toMatchObject({ success: true, emailSent: true })
    expect(h.send).toHaveBeenCalledTimes(2)
    expect(fake.row('pet_orders', 'paid')!.shipped_email_sent_at).toBeTruthy()
  })

  it('a thrown send error and a missing API key also release the claim', async () => {
    h.send.mockImplementationOnce(async () => { throw new Error('network down') })
    expect((await markOrderShipped('paid', '', 'USPS')).success).toBe(false)
    expect(fake.row('pet_orders', 'paid')!.shipped_email_sent_at).toBeNull()

    delete process.env.RESEND_API_KEY
    const noKey = await markOrderShipped('paid', '', 'USPS')
    expect(noKey.success).toBe(false)
    expect(fake.row('pet_orders', 'paid')!.shipped_email_sent_at).toBeNull()
  })

  it('refuses unpaid and cancelled orders, bad tracking numbers and unknown carriers', async () => {
    expect((await markOrderShipped('unpaid', '', 'USPS')).success).toBe(false)
    expect(fake.row('pet_orders', 'unpaid')!.order_status).toBe('pending')
    expect((await markOrderShipped('cancelled', '', 'USPS')).success).toBe(false)
    expect(fake.row('pet_orders', 'cancelled')!.order_status).toBe('cancelled')
    expect((await markOrderShipped('paid', '<script>', 'USPS')).success).toBe(false)
    expect((await markOrderShipped('paid', '9400', 'Pigeon')).success).toBe(false)
    expect((await markOrderShipped('missing', '', 'USPS')).success).toBe(false)
    expect(fake.row('pet_orders', 'paid')!.order_status).toBe('confirmed')
    expect(h.send).not.toHaveBeenCalled()
  })
})

describe('resendShippedEmail (admin)', () => {
  it('sends again on purpose and moves shipped_email_sent_at', async () => {
    const result = await resendShippedEmail('shipped')
    expect(result).toMatchObject({ success: true, emailSent: true })
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(h.send.mock.calls[0][0].html).toContain('tLabels=9400111')
    expect(fake.row('pet_orders', 'shipped')!.shipped_email_sent_at).not.toBe('2026-12-20T10:00:01.000Z')

    expect((await resendShippedEmail('shipped')).success).toBe(true)
    expect(h.send).toHaveBeenCalledTimes(2)
  })

  it('two overlapping resends send exactly one email', async () => {
    h.send.mockImplementation(async () => {
      await new Promise(r => setTimeout(r, 20))
      return { data: { id: 'email-1' }, error: null }
    })
    const [a, b] = await Promise.all([resendShippedEmail('shipped'), resendShippedEmail('shipped')])
    expect(h.send).toHaveBeenCalledTimes(1)
    expect([a, b].filter(r => r.success)).toHaveLength(1)
    const refused = [a, b].find(r => !r.success)!
    if (!refused.success) expect(refused.error).toMatch(/already being sent/)
    const row = fake.row('pet_orders', 'shipped')!
    expect(row.shipped_email_sending_at).toBeNull()
    expect(row.shipped_email_sent_at).not.toBe('2026-12-20T10:00:01.000Z')
  })

  it('a resend while the first send is in flight is refused', async () => {
    let release!: () => void
    h.send.mockImplementationOnce(() => new Promise(r => { release = () => r({ data: { id: 'e' }, error: null }) }))
    const first = markOrderShipped('paid', '9400', 'USPS')
    await vi.waitFor(() => expect(h.send).toHaveBeenCalledTimes(1))
    const resend = await resendShippedEmail('paid')
    expect(resend.success).toBe(false)
    if (!resend.success) expect(resend.error).toMatch(/already being sent/)
    release()
    expect(await first).toMatchObject({ success: true, emailSent: true })
    expect(h.send).toHaveBeenCalledTimes(1)
  })

  it('a stale in-flight marker (crashed request) does not block a resend', async () => {
    fake.row('pet_orders', 'shipped')!.shipped_email_sending_at = new Date(Date.now() - 5 * 60 * 1000).toISOString()
    expect(await resendShippedEmail('shipped')).toMatchObject({ success: true, emailSent: true })
    expect(fake.row('pet_orders', 'shipped')!.shipped_email_sending_at).toBeNull()
  })

  it('a failed resend puts the previous sent time back', async () => {
    h.send.mockImplementationOnce(async () => ({ data: null, error: { message: 'bad address', name: 'validation_error' } }))
    const result = await resendShippedEmail('shipped')
    expect(result.success).toBe(false)
    expect(fake.row('pet_orders', 'shipped')).toMatchObject({ shipped_email_sent_at: '2026-12-20T10:00:01.000Z', shipped_email_sending_at: null })
  })

  it('only for shipped orders', async () => {
    expect((await resendShippedEmail('paid')).success).toBe(false)
    expect(h.send).not.toHaveBeenCalled()
  })
})
