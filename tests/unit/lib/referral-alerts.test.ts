import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * Notify, don't block: every referral reward is paid, and the admin is
 * emailed when a referrer passes REFERRAL_DAILY_CAP rewards in 24 hours (at
 * most once per referrer per day, retries included) or when a reward is paid
 * without a recorded amount. The database function is a stand-in that pays
 * (its rules are covered by tests/integration/referrals.test.ts).
 */

vi.hoisted(() => {
  process.env.ADMIN_EMAIL = 'admin@example.com'
})
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn(async () => ({ success: true, messageId: 'm-1' })) }))

import { payReferralReward } from '@/lib/referrals'
import { maybeSendReferralDailyAlert, adminDay } from '@/lib/referral-admin'
import { sendEmail } from '@/lib/email'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'
import { REFERRAL_DAILY_CAP } from '@/lib/pet-order-constants'

const KID = '11111111-1111-4111-8111-111111111111'
let fake: FakeSupabase
let db: any
let n = 0

beforeEach(() => {
  vi.mocked(sendEmail).mockReset()
  vi.mocked(sendEmail).mockResolvedValue({ success: true, messageId: 'm-1' } as any)
  fake = createFakeSupabase({
    profiles: [{ id: KID, name: 'Robin Smith', username: 'robin', email: 'child-1@ganamos.app', status: 'active', balance: 0 }],
    referral_rewards: [],
    referral_alerts: [],
  })
  db = fake.adminClient
  // Stand-in: pays every new order (nothing is held), one decision per order
  fake.rpcHandlers.pet_order_referral_reward = (args: any) => {
    const existing = fake.rows('referral_rewards', (r) => r.order_id === args.p_order_id)[0]
    if (existing) return { data: { ok: true, repeat: true, status: existing.status }, error: null }
    const number = fake.rows('referral_rewards', (r) => r.referrer_id === KID).length + 1
    fake.tables.referral_rewards.push({
      id: `rr-${++n}`, order_id: args.p_order_id, referrer_id: KID, status: 'rewarded', amount_sats: 10000,
      referral_number: number, created_at: new Date().toISOString(),
    })
    return { data: { ok: true, status: 'rewarded', amount: 10000, referral_number: number, today: number, amount_unknown: args.p_order_id.endsWith('-nopay') }, error: null }
  }
})

const pay = (id: string) => payReferralReward(db, { id, order_number: `SP-${id}`, referrer_id: KID })

const alertEmails = () => vi.mocked(sendEmail).mock.calls.filter(([, subject]) => String(subject).startsWith('Referral alert'))

describe('referral daily alert', () => {
  it('pays past the threshold and emails the admin once that day, retries included', async () => {
    for (let i = 1; i <= REFERRAL_DAILY_CAP; i++) {
      expect(await pay(`o${i}`)).toMatchObject({ status: 'rewarded' })
    }
    expect(sendEmail).not.toHaveBeenCalled()

    expect(await pay('o21')).toMatchObject({ status: 'rewarded', referral_number: 21 })
    expect(alertEmails()).toHaveLength(1)
    const [to, subject, html] = alertEmails()[0]
    expect(to).toBe('admin@example.com')
    expect(subject).toBe('Referral alert: @robin has 21 referrals in 24 hours')
    expect(html).toContain('Robin Smith (@robin)')
    expect(html).toContain('/admin/referrals')
    expect(html).toContain('paid as normal')

    // More rewards, and retries of the same order: no second alert today
    await pay('o21')
    await pay('o22')
    await pay('o23')
    expect(alertEmails()).toHaveLength(1)
    expect(fake.rows('referral_alerts')).toEqual([expect.objectContaining({ referrer_id: KID, alert_day: adminDay(new Date()), reward_count: 21 })])
    // Every reward was paid
    expect(fake.rows('referral_rewards', (r) => r.status === 'rewarded')).toHaveLength(23)
  })

  it('concurrent payouts past the threshold send one alert', async () => {
    for (let i = 1; i <= REFERRAL_DAILY_CAP; i++) await pay(`o${i}`)
    await Promise.all([pay('c1'), pay('c2'), pay('c3')])
    expect(alertEmails()).toHaveLength(1)
  })

  it("rewards older than 24 hours don't count", async () => {
    for (let i = 1; i <= REFERRAL_DAILY_CAP + 5; i++) {
      fake.tables.referral_rewards.push({ id: `old-${i}`, order_id: `old-${i}`, referrer_id: KID, status: 'rewarded', created_at: new Date(Date.now() - 25 * 3600_000).toISOString() })
    }
    await pay('fresh')
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('a failed send releases the claim, so the next reward sends it', async () => {
    for (let i = 1; i <= REFERRAL_DAILY_CAP; i++) await pay(`o${i}`)
    vi.mocked(sendEmail).mockResolvedValueOnce({ success: false, error: 'down' } as any)
    await pay('o21')
    expect(fake.rows('referral_alerts')).toEqual([])
    await pay('o22')
    await pay('o23')
    expect(alertEmails()).toHaveLength(2) // the failed one, then the one that went out
    expect(fake.rows('referral_alerts')).toHaveLength(1)
  })

  it('never throws (a database error just skips the alert)', async () => {
    fake.failOp = (op) => (op.table === 'referral_rewards' && op.op === 'select' ? { message: 'db down' } : null)
    expect(await maybeSendReferralDailyAlert(db, KID)).toBe('failed')
  })
})

describe('reward paid without a recorded amount', () => {
  it('emails the admin once, on the deciding call only', async () => {
    await pay('o-nopay')
    await pay('o-nopay')
    const calls = vi.mocked(sendEmail).mock.calls.filter(([, s]) => String(s).includes('without a recorded amount'))
    expect(calls).toHaveLength(1)
    expect(calls[0][2]).toContain('SP-o-nopay')
  })
})
