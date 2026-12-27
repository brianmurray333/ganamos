import { describe, it, expect, vi } from 'vitest'
import { summarizePetOrderRevenue } from '@/lib/pet-order-money'
import {
  ORDER_STATUSES,
  REFUND_POLL_INTERVAL_MS,
  REFUND_POLL_TIMEOUT_MS,
  orderActionMenu,
  paymentStatusLabel,
  pollUntil,
  refundRecorded,
} from '@/lib/pet-order-admin-menu'

const card = (extra: Record<string, any> = {}) => ({
  payment_method: 'card',
  payment_status: 'paid',
  order_status: 'confirmed',
  amount_paid_usd_cents: 5600,
  tax_usd_cents: 0,
  refunded_usd_cents: null,
  stripe_payment_intent_id: 'pi_123',
  dispute_status: null,
  shipped_email_sent_at: null,
  ...extra,
})
const ln = (extra: Record<string, any> = {}) => ({
  payment_method: 'lightning',
  payment_status: 'paid',
  order_status: 'confirmed',
  total_price_sats: 50_000,
  ...extra,
})

describe('orderActionMenu', () => {
  it('a paid unshipped card order: Mark shipped, Change status, Refund; no email', () => {
    const m = orderActionMenu(card())
    expect(m.disabled).toBe(false)
    expect(m.ship).toEqual({ label: 'Mark shipped', disabled: false })
    expect(m.statusesDisabled).toBe(false)
    expect(m.email).toBeNull()
    expect(m.refund).toEqual({ disabled: false })
  })

  it('a paid Lightning order: Mark shipped, no Refund', () => {
    const m = orderActionMenu(ln())
    expect(m.ship?.label).toBe('Mark shipped')
    expect(m.refund).toBeNull()
  })

  it('a shipped order: Edit tracking and the shipping email (send or resend)', () => {
    expect(orderActionMenu(card({ order_status: 'shipped' }))).toMatchObject({
      ship: { label: 'Edit tracking' },
      email: { label: 'Send shipping email' },
    })
    expect(orderActionMenu(card({ order_status: 'shipped', shipped_email_sent_at: '2026-12-20T00:00:00Z' })).email?.label)
      .toBe('Resend shipping email')
  })

  it('delivered or cancelled: no ship item', () => {
    expect(orderActionMenu(card({ order_status: 'delivered' })).ship).toBeNull()
    expect(orderActionMenu(card({ order_status: 'cancelled' })).ship).toBeNull()
  })

  it('an unpaid order: no ship item, shipped/delivered disabled in Change status, no Refund', () => {
    const m = orderActionMenu(card({ payment_status: 'pending', order_status: 'pending', amount_paid_usd_cents: null }))
    expect(m.ship).toBeNull()
    expect(m.refund).toBeNull()
    const disabled = m.statuses.filter(s => s.disabled).map(s => s.value)
    expect(disabled.sort()).toEqual(['delivered', 'pending', 'shipped'])
  })

  it('Change status lists every status, with the current one marked and disabled', () => {
    const m = orderActionMenu(card({ order_status: 'processing' }))
    expect(m.statuses.map(s => s.value)).toEqual([...ORDER_STATUSES])
    expect(m.statuses.find(s => s.current)).toEqual({ value: 'processing', current: true, disabled: true })
    expect(m.statuses.filter(s => s.disabled)).toHaveLength(1)
  })

  it('a fully refunded or disputed card order: no Refund', () => {
    expect(orderActionMenu(card({ refunded_usd_cents: 5600, order_status: 'cancelled' })).refund).toBeNull()
    expect(orderActionMenu(card({ dispute_status: 'needs_response' })).refund).toBeNull()
  })

  it('while a refund is pending: ship and Change status disabled, Refund hidden', () => {
    const m = orderActionMenu(card(), { refundPending: true })
    expect(m.ship).toEqual({ label: 'Mark shipped', disabled: true })
    expect(m.statusesDisabled).toBe(true)
    expect(m.refund).toBeNull()
  })

  it('while an action on the order is running: the whole menu is disabled', () => {
    expect(orderActionMenu(card(), { busy: true }).disabled).toBe(true)
  })
})

describe('a card order whose bank payment is clearing (processing)', () => {
  const clearing = card({ payment_status: 'processing', order_status: 'pending', amount_paid_usd_cents: null })

  it('shows "Payment clearing (bank)", offers no Mark shipped or Refund, and keeps shipped/delivered disabled', () => {
    expect(paymentStatusLabel('processing')).toBe('Payment clearing (bank)')
    expect(paymentStatusLabel('paid')).toBe('Paid')
    expect(paymentStatusLabel('pending')).toBe('Unpaid')
    const m = orderActionMenu(clearing)
    expect(m.ship).toBeNull()
    expect(m.refund).toBeNull()
    expect(m.statuses.find(s => s.value === 'shipped')!.disabled).toBe(true)
    expect(m.statuses.find(s => s.value === 'delivered')!.disabled).toBe(true)
  })

  it('is left out of paid orders and revenue until it is paid', () => {
    expect(summarizePetOrderRevenue([clearing as any])).toEqual({ paidOrders: 0, sats: 0, cardUsdCents: 0 })
    expect(summarizePetOrderRevenue([card() as any]).paidOrders).toBe(1)
  })
})

describe('refundRecorded', () => {
  it('true once more is refunded than before', () => {
    expect(refundRecorded({ refunded_usd_cents: 5600 }, 0)).toBe(true)
    expect(refundRecorded({ refunded_usd_cents: 5600 }, 1000)).toBe(true)
    expect(refundRecorded({ refunded_usd_cents: 1000 }, 1000)).toBe(false)
    expect(refundRecorded({ refunded_usd_cents: null }, 0)).toBe(false)
    expect(refundRecorded(undefined, 0)).toBe(false)
  })
})

describe('pollUntil', () => {
  /** A fake clock: sleep advances it */
  const clock = () => {
    let t = 0
    return { now: () => t, sleep: vi.fn(async (ms: number) => { t += ms }) }
  }

  it('polls every interval until the check passes', async () => {
    const c = clock()
    const check = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    expect(await pollUntil(check, { intervalMs: REFUND_POLL_INTERVAL_MS, timeoutMs: REFUND_POLL_TIMEOUT_MS, ...c })).toBe(true)
    expect(check).toHaveBeenCalledTimes(3)
    expect(c.sleep).toHaveBeenCalledWith(2000)
  })

  it('gives up after the timeout (2 s for 30 s: 15 checks)', async () => {
    const c = clock()
    const check = vi.fn(async () => false)
    expect(await pollUntil(check, { intervalMs: 2000, timeoutMs: 30_000, ...c })).toBe(false)
    expect(check).toHaveBeenCalledTimes(15)
  })

  it('treats a failing check as not yet', async () => {
    const c = clock()
    const check = vi.fn().mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(true)
    expect(await pollUntil(check, { intervalMs: 2000, timeoutMs: 30_000, ...c })).toBe(true)
  })

  it('stops when cancelled (page unmounted)', async () => {
    const c = clock()
    const check = vi.fn(async () => false)
    let cancelled = false
    c.sleep.mockImplementation(async () => { cancelled = true })
    expect(await pollUntil(check, { intervalMs: 2000, timeoutMs: 30_000, isCancelled: () => cancelled, ...c })).toBe(false)
    expect(check).not.toHaveBeenCalled()
  })
})
