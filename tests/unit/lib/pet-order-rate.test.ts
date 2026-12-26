import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/email', () => ({ sendEmail: vi.fn(async () => ({ success: true, messageId: 'm-1' })) }))

import { sendEmail } from '@/lib/email'
import { orderBtcUsdRate, maybeSendPriceJumpAlert, resetPriceJumpAlertGuard, PRICE_JUMP_ALERT_INTERVAL_MS } from '@/lib/pet-order-rate'
import { createFakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const NOW = Date.parse('2026-12-25T12:00:00Z')
const MIN = 60_000
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const series = (newest: number, earlier: number[]) => [
  { id: 'n', currency: 'USD', price: String(newest), created_at: at(5 * MIN) },
  ...earlier.map((p, i) => ({ id: `e${i}`, currency: 'USD', price: String(p), created_at: at(5 * MIN + (i + 1) * 30 * MIN) })),
]
const db = (rows: any[]) => createFakeSupabase({ bitcoin_prices: rows }).adminClient
const EARLIER = [49_800, 50_000, 50_200, 49_900]
const flush = () => new Promise((r) => setTimeout(r, 0))

describe('orderBtcUsdRate: the order rate with the admin alert', () => {
  beforeEach(() => {
    vi.mocked(sendEmail).mockClear()
    vi.mocked(sendEmail).mockImplementation(async () => ({ success: true, messageId: 'm-1' }) as any)
    resetPriceJumpAlertGuard()
    process.env.ADMIN_EMAIL = 'admin@example.test'
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('a normal reading: the rate, no email', async () => {
    expect(await orderBtcUsdRate(db(series(50_100, EARLIER)), NOW)).toBe(50_100)
    await flush()
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('a jump: null, and the admin is emailed', async () => {
    expect(await orderBtcUsdRate(db(series(56_000, EARLIER)), NOW)).toBeNull()
    await flush()
    expect(sendEmail).toHaveBeenCalledTimes(1)
    const [to, subject] = vi.mocked(sendEmail).mock.calls[0]
    expect(to).toBe('admin@example.test')
    expect(subject).toContain('Bitcoin price alert')
  })

  it('a refusal that is not a jump (only one reading): no email', async () => {
    expect(await orderBtcUsdRate(db(series(50_000, [])), NOW)).toBeNull()
    await flush()
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('does not wait for the email', async () => {
    let release: () => void = () => {}
    vi.mocked(sendEmail).mockImplementation(() => new Promise((r) => { release = () => r({ success: true } as any) }))
    expect(await orderBtcUsdRate(db(series(56_000, EARLIER)), NOW)).toBeNull()
    release()
  })

  it('the alert is rate-limited to one an hour', async () => {
    for (let i = 0; i < 3; i++) expect(await orderBtcUsdRate(db(series(56_000, EARLIER)), NOW + i * MIN)).toBeNull()
    await flush()
    expect(sendEmail).toHaveBeenCalledTimes(1)
    const jump = { ok: false as const, reason: 'jump' as const, newest: 56_000, reference: 50_000, earlierCount: 4 }
    expect(await maybeSendPriceJumpAlert(jump, NOW + 30 * MIN)).toBe('rate_limited')
    expect(await maybeSendPriceJumpAlert(jump, NOW + PRICE_JUMP_ALERT_INTERVAL_MS)).toBe('sent')
    expect(sendEmail).toHaveBeenCalledTimes(2)
  })

  it('a failed send releases the guard, so the next refusal can try again', async () => {
    const jump = { ok: false as const, reason: 'jump' as const, newest: 56_000, reference: 50_000, earlierCount: 4 }
    vi.mocked(sendEmail).mockImplementationOnce(async () => ({ success: false, error: 'down' }) as any)
    expect(await maybeSendPriceJumpAlert(jump, NOW)).toBe('failed')
    expect(await maybeSendPriceJumpAlert(jump, NOW + MIN)).toBe('sent')
  })
})
