import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * Admin Referrals section (app/actions/admin-actions.ts): admin-only on the
 * server; Release pays a held reward once (the payment itself, its re-check
 * and its row locks are in admin_resolve_referral_reward, covered by
 * tests/integration/referral-admin.test.ts; here a stand-in with the same
 * outcomes that keeps the check and the write together, like the locked
 * transaction does); Decline pays nothing. Cancelling a paid order (the
 * refund path) emails the admin once, saying whether it was a referral order.
 */

vi.hoisted(() => {
  process.env.ADMIN_EMAIL = 'admin@example.com'
})

vi.mock('next/headers', () => ({
  cookies: vi.fn(() => ({ get: vi.fn(), getAll: vi.fn(() => []), set: vi.fn() })),
  headers: vi.fn(() => new Map()),
}))
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn(async () => ({ success: true, messageId: 'm-1' })) }))

import {
  getAdminReferrals,
  releaseReferralReward,
  declineReferralReward,
  updateOrderStatus,
} from '@/app/actions/admin-actions'
import { sendEmail } from '@/lib/email'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const KID = '11111111-1111-4111-8111-111111111111'
const HELD = 'aaaaaaaa-0000-4000-8000-000000000001'
const PAID = 'aaaaaaaa-0000-4000-8000-000000000002'
const SKIPPED = 'aaaaaaaa-0000-4000-8000-000000000003'

let fake: FakeSupabase
let rpcCalls: Array<{ args: any; role: string }>

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString()

beforeEach(() => {
  vi.mocked(sendEmail).mockReset()
  vi.mocked(sendEmail).mockResolvedValue({ success: true, messageId: 'm-1' } as any)
  fake = createFakeSupabase({
    profiles: [{ id: KID, name: 'Robin Smith', username: 'robin', email: 'child-1@ganamos.app', status: 'active', balance: 0, pet_coins: 0 }],
    pet_orders: [
      { id: 'o-held', order_number: 'SP-HELD', full_name: 'Pat Friend', email: 'pat@example.com', total_price_sats: 122000, payment_status: 'paid', order_status: 'confirmed', referrer_id: KID },
      { id: 'o-paid', order_number: 'SP-PAID', full_name: 'Sam Friend', email: 'sam@example.com', total_price_sats: 122000, amount_paid_sats: 122000, payment_status: 'paid', paid_at: hoursAgo(5), order_status: 'confirmed', referrer_id: KID },
      { id: 'o-skip', order_number: 'SP-SKIP', full_name: 'Robin Parent', email: 'parent@example.com', total_price_sats: 122000, payment_status: 'paid', order_status: 'confirmed', referrer_id: KID },
      { id: 'o-plain', order_number: 'SP-PLAIN', full_name: 'Lee Buyer', email: 'lee@example.com', total_price_sats: 132000, amount_paid_sats: 132000, payment_status: 'paid', paid_at: hoursAgo(3), order_status: 'confirmed', referrer_id: null },
      { id: 'o-unpaid', order_number: 'SP-UNPAID', full_name: 'Una Paid', email: 'una@example.com', total_price_sats: 132000, payment_status: 'pending', order_status: 'pending', referrer_id: null },
    ],
    referral_rewards: [
      { id: HELD, order_id: 'o-held', referrer_id: KID, status: 'held', reason: 'daily_cap', amount_sats: 0, referral_number: null, created_at: hoursAgo(30) },
      { id: PAID, order_id: 'o-paid', referrer_id: KID, status: 'rewarded', reason: null, amount_sats: 10000, referral_number: 1, created_at: hoursAgo(2) },
      { id: SKIPPED, order_id: 'o-skip', referrer_id: KID, status: 'skipped', reason: 'family', amount_sats: 0, referral_number: null, created_at: hoursAgo(1) },
    ],
    transactions: [],
  }).install()
  fake.user = { id: 'admin-user', email: 'admin@example.com' }

  // Stand-in for admin_resolve_referral_reward: no awaits between the check
  // and the write, like the row-locked transaction
  rpcCalls = []
  fake.rpcHandlers.admin_resolve_referral_reward = (args: any, role) => {
    rpcCalls.push({ args, role })
    if (role !== 'admin') return { data: null, error: { message: 'permission denied', code: '42501' } }
    const r = fake.row('referral_rewards', args.p_reward_id)
    if (!r) return { data: { ok: false, reason: 'not_found' }, error: null }
    if (r.status !== 'held') {
      const repeat = (args.p_action === 'release' && r.status === 'rewarded' && r.resolved_at) || (args.p_action === 'decline' && r.status === 'declined')
      return { data: repeat ? { ok: true, repeat: true, status: r.status } : { ok: false, reason: 'not_held', status: r.status }, error: null }
    }
    if (args.p_action === 'decline') {
      Object.assign(r, { status: 'declined', resolved_at: new Date().toISOString(), resolved_by: args.p_admin })
      return { data: { ok: true, status: 'declined' }, error: null }
    }
    // The automatic payout's rules, applied under the lock (stand-in: a flag on the order)
    const order = fake.row('pet_orders', r.order_id)!
    if (order.ineligible) {
      Object.assign(r, { status: 'skipped', reason: order.ineligible, resolved_at: new Date().toISOString(), resolved_by: args.p_admin })
      return { data: { ok: false, reason: 'ineligible', skip_reason: order.ineligible, status: 'skipped' }, error: null }
    }
    const kid = fake.row('profiles', r.referrer_id)!
    kid.balance += 10000
    kid.pet_coins += 10000
    fake.tables.transactions.push({ id: `tx-${fake.tables.transactions.length + 1}`, user_id: kid.id, amount: 10000, memo: 'Referral reward' })
    Object.assign(r, { status: 'rewarded', amount_sats: 10000, referral_number: 2, resolved_at: new Date().toISOString(), resolved_by: args.p_admin })
    return { data: { ok: true, status: 'rewarded', referral_number: 2 }, error: null }
  }
})

const kidMoney = () => {
  const k = fake.row('profiles', KID)!
  return { balance: k.balance, pet_coins: k.pet_coins }
}

describe('admin Referrals: access', () => {
  it('requires the admin for every action, server-side, before touching the database', async () => {
    for (const user of [null, { id: 'someone', email: 'someone@example.com' }, { id: 'no-email' }]) {
      fake.user = user as any
      expect(await getAdminReferrals()).toEqual({ success: false, error: 'Unauthorized' })
      expect(await releaseReferralReward(HELD)).toEqual({ success: false, error: 'Unauthorized' })
      expect(await declineReferralReward(HELD)).toEqual({ success: false, error: 'Unauthorized' })
    }
    expect(rpcCalls).toEqual([])
    expect(fake.row('referral_rewards', HELD)!.status).toBe('held')
    expect(kidMoney()).toEqual({ balance: 0, pet_coins: 0 })
  })
})

describe('admin Referrals: release and decline', () => {
  it('release pays a held reward once, through the database function with the service role', async () => {
    const result = await releaseReferralReward(HELD)
    expect(result).toEqual({ success: true, status: 'rewarded', repeat: false })
    expect(rpcCalls).toEqual([{ role: 'admin', args: { p_reward_id: HELD, p_action: 'release', p_admin: 'admin@example.com' } }])
    expect(kidMoney()).toEqual({ balance: 10000, pet_coins: 10000 })
    expect(fake.rows('transactions')).toHaveLength(1)
  })

  it("a double release (or two admins at once) doesn't pay twice", async () => {
    const [a, b] = await Promise.all([releaseReferralReward(HELD), releaseReferralReward(HELD)])
    expect([a.repeat, b.repeat].sort()).toEqual([false, true])
    const again = await releaseReferralReward(HELD)
    expect(again).toEqual({ success: true, status: 'rewarded', repeat: true })
    expect(kidMoney()).toEqual({ balance: 10000, pet_coins: 10000 })
    expect(fake.rows('transactions')).toHaveLength(1)
  })

  it('decline pays nothing; a declined reward cannot then be released', async () => {
    expect(await declineReferralReward(HELD)).toEqual({ success: true, status: 'declined', repeat: false })
    expect(fake.row('referral_rewards', HELD)).toMatchObject({ status: 'declined', resolved_by: 'admin@example.com' })
    const release = await releaseReferralReward(HELD)
    expect(release.success).toBe(false)
    expect(release.error).toMatch(/isn't held/)
    expect(kidMoney()).toEqual({ balance: 0, pet_coins: 0 })
  })

  it("an ineligible legacy hold (e.g. a family purchase) is refused with the reason, marked no reward, and pays nothing", async () => {
    fake.row('pet_orders', 'o-held')!.ineligible = 'family'
    const result = await releaseReferralReward(HELD)
    expect(result.success).toBe(false)
    expect(result.error).toBe("Not eligible: the buyer is in the referrer's family. Marked as no reward; nothing was paid.")
    expect(fake.row('referral_rewards', HELD)).toMatchObject({ status: 'skipped', reason: 'family' })
    expect((await releaseReferralReward(HELD)).error).toMatch(/isn't held/)
    expect(kidMoney()).toEqual({ balance: 0, pet_coins: 0 })
    expect(fake.rows('transactions')).toHaveLength(0)
  })

  it('a legacy hold with no recorded payment cannot be released', async () => {
    fake.row('pet_orders', 'o-held')!.ineligible = 'amount_unknown'
    const result = await releaseReferralReward(HELD)
    expect(result.error).toBe('Not eligible: the order has no recorded payment. Marked as no reward; nothing was paid.')
    expect(fake.row('referral_rewards', HELD)).toMatchObject({ status: 'skipped', reason: 'amount_unknown' })
    expect(kidMoney()).toEqual({ balance: 0, pet_coins: 0 })
    expect(fake.rows('transactions')).toHaveLength(0)
  })

  it("a reward that isn't held can't be released or declined", async () => {
    for (const id of [PAID, SKIPPED]) {
      const r = await releaseReferralReward(id)
      expect(r.success).toBe(false)
      expect(r.error).toMatch(/isn't held/)
      expect((await declineReferralReward(id)).success).toBe(false)
    }
    expect(fake.row('referral_rewards', PAID)!.status).toBe('rewarded')
    expect(fake.row('referral_rewards', SKIPPED)!.status).toBe('skipped')
    expect(kidMoney()).toEqual({ balance: 0, pet_coins: 0 })
  })

  it('rejects a malformed id without calling the database', async () => {
    for (const id of ['', 'not-a-uuid', `${HELD}' OR 1=1`, 42 as any]) {
      expect((await releaseReferralReward(id)).success).toBe(false)
    }
    expect(rpcCalls).toEqual([])
  })
})

describe('admin Referrals: the list', () => {
  it('summarizes, puts held rewards first, then newest, and flags refunded referral orders and busy days', async () => {
    // 21 more paid referrals in one day for the kid: over the threshold.
    // Days are New York calendar days: anchor at today's New York noon (or
    // yesterday's, if that's still ahead) so the 21 minutes never straddle
    // midnight there, whatever time the suite runs.
    const nyNoonUtcHour = new Date().toLocaleString('en-US', { timeZone: 'America/New_York', timeZoneName: 'short' }).includes('EDT') ? 16 : 17
    let now = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate(), nyNoonUtcHour)
    if (now > Date.now()) now -= 24 * 60 * 60 * 1000
    for (let i = 0; i < 21; i++) {
      fake.tables.pet_orders.push({ id: `o-busy-${i}`, order_number: `SP-B${i}`, payment_status: 'paid', order_status: i === 0 ? 'cancelled' : 'confirmed', referrer_id: KID })
      fake.tables.referral_rewards.push({ id: `r-busy-${i}`, order_id: `o-busy-${i}`, referrer_id: KID, status: 'rewarded', amount_sats: 10000, referral_number: i + 2, created_at: new Date(now - 60_000 * (i + 1)).toISOString() })
    }
    const result = await getAdminReferrals()
    expect(result.success).toBe(true)
    const data = result.data!
    expect(data.summary).toEqual({ paid: 22, held: 1, totalSatsPaid: 220000, refundedReferralOrders: 1, daysOverThreshold: expect.any(Number) })
    expect(data.summary.daysOverThreshold).toBeGreaterThanOrEqual(1)
    expect(data.rows[0]).toMatchObject({ id: HELD, status: 'held', referrer: { name: 'Robin Smith', username: 'robin' }, order: { orderNumber: 'SP-HELD', buyerName: 'Pat Friend' } })
    const rest = data.rows.slice(1).map((r) => r.createdAt)
    expect(rest).toEqual([...rest].sort().reverse())
    expect(data.rows.find((r) => r.id === 'r-busy-0')!.order.refunded).toBe(true)
    expect(data.rows.find((r) => r.id === PAID)!.order.refunded).toBe(false)
    expect(data.days.some((d) => d.overThreshold && d.count > 20 && d.username === 'robin')).toBe(true)
  })
})

describe('refund emails (cancelling a paid order)', () => {
  it('a referral order: says who referred it and that the reward stays paid; sent once', async () => {
    expect(await updateOrderStatus('o-paid', 'cancelled')).toEqual({ success: true })
    expect(sendEmail).toHaveBeenCalledTimes(1)
    const [to, subject, html] = vi.mocked(sendEmail).mock.calls[0]
    expect(to).toBe('admin@example.com')
    expect(subject).toBe('Refund: SP-PAID - 122,000 sats (referral order)')
    expect(html).toContain('Sam Friend')
    expect(html).toContain('sam@example.com')
    expect(html).toContain('Robin Smith (@robin)')
    expect(html).toContain('The referral reward stays paid')
    expect(html).toContain('/admin/referrals')
    // Nothing clawed back
    expect(fake.row('referral_rewards', PAID)!.status).toBe('rewarded')

    // Cancelled again (or retried): no second email
    expect(await updateOrderStatus('o-paid', 'cancelled')).toEqual({ success: true })
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })

  it('a non-referral order: one email, marked not a referral order', async () => {
    await updateOrderStatus('o-plain', 'cancelled')
    await updateOrderStatus('o-plain', 'cancelled')
    expect(sendEmail).toHaveBeenCalledTimes(1)
    const [, subject, html] = vi.mocked(sendEmail).mock.calls[0]
    expect(subject).toBe('Refund: SP-PLAIN - 132,000 sats')
    expect(html).toContain('Lee Buyer')
    expect(html).not.toContain('stays paid')
    expect(html).toContain('/admin/orders')
  })

  it('no email for cancelling an unpaid order, or for other status changes', async () => {
    await updateOrderStatus('o-unpaid', 'cancelled')
    await updateOrderStatus('o-plain', 'shipped')
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('a failed send is retried on the next cancel, then sent once', async () => {
    vi.mocked(sendEmail).mockResolvedValueOnce({ success: false, error: 'down' } as any)
    await updateOrderStatus('o-plain', 'cancelled')
    expect(fake.row('pet_orders', 'o-plain')!.refund_alerted_at).toBeNull()
    await updateOrderStatus('o-plain', 'cancelled')
    await updateOrderStatus('o-plain', 'cancelled')
    expect(sendEmail).toHaveBeenCalledTimes(2)
    expect(fake.row('pet_orders', 'o-plain')!.refund_alerted_at).toBeTruthy()
  })
})
