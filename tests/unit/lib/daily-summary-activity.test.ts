/**
 * The redesigned admin daily summary: the books verdict (sign, colour,
 * thresholds), 24-hour windows and deltas, kid-name privacy, per-metric
 * failure isolation, and the rendered email.
 */
import { describe, it, expect, vi } from 'vitest'
import { FakeDb } from '@/tests/helpers/fake-supabase'

vi.mock('@/lib/email', () => ({ sendEmail: vi.fn() }))
vi.mock('@/lib/lightning', () => ({ lndRequest: vi.fn() }))

import {
  collectDailyActivity,
  delta,
  windowStat,
  userDisplayName,
  parseTs,
  compareVersions,
  DELTA_COLORS,
  type DailyActivity,
} from '@/lib/daily-summary-activity'
import { balanceVerdict, SURPLUS_ALERT_SATS, BALANCE_TOLERANCE_SATS, summaryPreheader, TONES, activityGroups, groupsHtml, isQuiet } from '@/lib/daily-summary-email'
import { generateEmailHTML, type DailySummaryData } from '@/lib/daily-summary'

const NOW = new Date('2026-12-27T12:00:00Z')
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString()

describe('balanceVerdict (difference = node − app)', () => {
  it('a small surplus is green: the node covers everyone', () => {
    const v = balanceVerdict(1618)
    expect(v.tone).toBe('green')
    expect(v.headline).toBe('✅ Books balanced: node holds +1,618 sats more than owed')
  })

  it('a shortfall (app owes more than the node holds) is red', () => {
    const v = balanceVerdict(-1234)
    expect(v.tone).toBe('red')
    expect(v.headline).toBe('⚠️ Shortfall: app owes 1,234 sats more than the node holds')
  })

  it('within the tolerance either way is in sync', () => {
    expect(balanceVerdict(0).headline).toBe('✅ Books balanced: in sync')
    expect(balanceVerdict(BALANCE_TOLERANCE_SATS).tone).toBe('green')
    expect(balanceVerdict(-BALANCE_TOLERANCE_SATS).tone).toBe('green')
    expect(balanceVerdict(-BALANCE_TOLERANCE_SATS).headline).toContain('in sync (node −100 sats)')
    expect(balanceVerdict(-BALANCE_TOLERANCE_SATS - 1).tone).toBe('red')
  })

  it('a surplus over the alert threshold is amber, not red', () => {
    expect(balanceVerdict(SURPLUS_ALERT_SATS).tone).toBe('green')
    const v = balanceVerdict(SURPLUS_ALERT_SATS + 1)
    expect(v.tone).toBe('amber')
    expect(v.headline).toContain('Large surplus')
  })

  it('an unreadable node is grey and never compared', () => {
    const v = balanceVerdict(null, { nodeError: 'LND <timeout>' })
    expect(v.tone).toBe('grey')
    expect(v.headline).toContain('Node unreachable')
    expect(v.headline).toBe('⚠️ Node unreachable: books not checked (LND &lt;timeout&gt;)')
  })
})

describe('windowStat and delta', () => {
  it('buckets the last 24h, the 24h before, and the 7-day daily average before that', () => {
    const rows = [1, 5, 23, 25, 47, 60, 100, 191, 200, -1].map((h) => ({ at: hoursAgo(h), v: 10 }))
    const s = windowStat(rows, NOW, (r) => r.at)
    expect(s.last24).toBe(3) // 1, 5, 23 (the future row is ignored)
    expect(s.prev24).toBe(2) // 25, 47
    expect(s.avg7).toBeCloseTo(5 / 7) // 25, 47, 60, 100, 191 (200h is older than 8 days)
    expect(windowStat(rows, NOW, (r) => r.at, (r) => r.v).last24).toBe(30)
  })

  it('reads timestamps without a zone as UTC', () => {
    expect(parseTs('2026-12-27 10:00:00')).toBe(Date.parse('2026-12-27T10:00:00Z'))
    expect(parseTs('2026-12-27T10:00:00+00:00')).toBe(Date.parse('2026-12-27T10:00:00Z'))
    expect(parseTs(null)).toBeNull()
  })

  it('arrows and colours: up green, down red, equal grey, neutral metrics grey', () => {
    expect(delta({ last24: 5, prev24: 2, avg7: 1 })).toEqual({ arrow: '▲', text: '▲ 3 vs prev 24h', short: '▲3', color: DELTA_COLORS.green })
    expect(delta({ last24: 1, prev24: 4, avg7: 1 })).toMatchObject({ arrow: '▼', color: DELTA_COLORS.red })
    expect(delta({ last24: 2, prev24: 2, avg7: 1 })).toMatchObject({ arrow: '–', text: 'same as prev 24h', short: 'same', color: DELTA_COLORS.grey })
    expect(delta({ last24: 9, prev24: 2, avg7: 1 }, 'neutral').color).toBe(DELTA_COLORS.grey)
    expect(delta({ last24: 9, prev24: 2, avg7: 1 }, 'up-bad').color).toBe(DELTA_COLORS.red)
  })

  it('compares firmware versions numerically', () => {
    expect(compareVersions('0.1.32', '0.1.9')).toBeGreaterThan(0)
    expect(compareVersions('0.1.9', '0.1.10')).toBeLessThan(0)
  })
})

describe('userDisplayName (kid privacy)', () => {
  it('shows a kid by username only, never the full name', () => {
    expect(userDisplayName({ name: 'Sam Example', username: 'samx', email: 'samx-1a2b@ganamos.app' })).toBe('@samx')
    expect(userDisplayName({ name: 'Sam Example', username: null, email: 'kid@ganamos.app' })).toBe('Kid account')
  })
  it('shows an adult by name', () => {
    expect(userDisplayName({ name: 'Alex Parent', username: 'alexp', email: 'alex@example.com' })).toBe('Alex Parent')
    expect(userDisplayName({ name: '', username: 'alexp', email: 'alex@example.com' })).toBe('@alexp')
    expect(userDisplayName({ name: null, username: null, email: 'alex@example.com' })).toBe('alex@example.com')
  })
})

function seed() {
  const db = new FakeDb({
    profiles: [
      { id: 'a1', name: 'Alex Parent', username: 'alexp', email: 'alex@example.com', status: 'active', created_at: hoursAgo(2) },
      { id: 'k1', name: 'Sam Example', username: 'samx', email: 'samx@ganamos.app', status: 'active', created_at: hoursAgo(3) },
      { id: 'k2', name: 'Riley Example', username: 'rileyx', email: 'rileyx@ganamos.app', status: 'active', created_at: hoursAgo(30) },
    ],
    groups: [
      { id: 'g1', name: 'The Example Family', kind: 'family', created_at: hoursAgo(4) },
      { id: 'g2', name: 'Block Club', kind: 'group', created_at: hoursAgo(5) },
    ],
    posts: [
      { id: 'p1', title: 'Feed the cat', reward: 500, group_id: 'g1', created_at: hoursAgo(1), deleted_at: null, fixed: false, under_review: true, submitted_fix_at: '2026-12-27 08:00:00' },
      { id: 'p2', title: 'Rake leaves', reward: 2000, group_id: null, created_at: hoursAgo(6), deleted_at: null, fixed: true, fixed_at: hoursAgo(2), under_review: false, submitted_fix_at: '2026-12-27 06:00:00' },
      { id: 'p3', title: 'Old job', reward: 100, group_id: null, created_at: hoursAgo(30), deleted_at: null, fixed: false, under_review: false, submitted_fix_at: null },
      { id: 'p4', title: 'Deleted', reward: 900, group_id: null, created_at: hoursAgo(2), deleted_at: hoursAgo(1), fixed: false, under_review: false, submitted_fix_at: null },
    ],
    transactions: [
      { type: 'deposit', amount: 10000, status: 'completed', memo: null, created_at: hoursAgo(3) },
      { type: 'withdrawal', amount: 4000, status: 'completed', memo: null, created_at: hoursAgo(5) },
      { type: 'internal', amount: -1000, status: 'completed', memo: 'Transfer to Sam', created_at: hoursAgo(7) },
      { type: 'internal', amount: 1000, status: 'completed', memo: 'Transfer from Alex', created_at: hoursAgo(7) },
      { type: 'internal', amount: 2000, status: 'completed', memo: 'Post reward for: Rake leaves', created_at: hoursAgo(2) },
      { type: 'withdrawal', amount: 7000, status: 'pending_approval', memo: null, created_at: hoursAgo(50) },
      { type: 'deposit', amount: 3000, status: 'pending', held_reason: 'balance_cap', memo: null, created_at: hoursAgo(9) },
    ],
    activities: [
      // a default-memo transfer and one with a custom memo both count, once, on the receiving side
      { type: 'internal', related_table: 'transactions', timestamp: hoursAgo(7), metadata: { amount: -1000, memo: 'Transfer to Sam', to_user_id: 'k1' } },
      { type: 'internal', related_table: 'transactions', timestamp: hoursAgo(7), metadata: { amount: 1000, memo: 'Transfer from Alex', from_user_id: 'a1' } },
      { type: 'internal', related_table: 'transactions', timestamp: hoursAgo(8), metadata: { amount: -500, memo: 'for ice cream', to_user_id: 'k1' } },
      { type: 'internal', related_table: 'transactions', timestamp: hoursAgo(8), metadata: { amount: 500, memo: 'for ice cream', from_user_id: 'a1' } },
      { type: 'internal', related_table: 'transactions', timestamp: hoursAgo(2), metadata: { amount: 2000, memo: 'Post reward for: Rake leaves' } },
      { type: 'deposit', related_table: 'transactions', timestamp: hoursAgo(3), metadata: { amount: 10000, from_user_id: 'x' } },
    ],
    inbound_chore_messages: [
      { status: 'posted', created_at: hoursAgo(3) },
      { status: 'drafted', created_at: hoursAgo(4) },
    ],
    pet_orders: [
      { id: 'o1', payment_method: 'card', amount_paid_usd_cents: 12900, paid_at: hoursAgo(5), payment_status: 'paid', order_status: 'pending', refunded_at: null, dispute_status: null },
      { id: 'o2', payment_method: 'lightning', amount_paid_sats: 150000, paid_at: hoursAgo(6), payment_status: 'paid', order_status: 'shipped', refunded_at: null, dispute_status: 'needs_response' },
      { id: 'o4', payment_method: 'card', amount_paid_usd_cents: 12900, refunded_usd_cents: 2000, paid_at: hoursAgo(30), payment_status: 'paid', order_status: 'processing', refunded_at: hoursAgo(20), dispute_status: null },
      { id: 'o5', payment_method: 'card', amount_paid_usd_cents: 12900, refunded_usd_cents: 12900, paid_at: hoursAgo(40), payment_status: 'paid', order_status: 'confirmed', refunded_at: hoursAgo(21), dispute_status: null },
      { id: 'o3', payment_method: 'card', amount_paid_usd_cents: 12900, paid_at: hoursAgo(80), payment_status: 'paid', order_status: 'cancelled', refunded_at: hoursAgo(10), dispute_status: 'won' },
    ],
    devices: [
      { status: 'paired', created_at: hoursAgo(2), last_seen_at: hoursAgo(1), firmware_version: '0.1.32' },
      { status: 'paired', created_at: hoursAgo(300), last_seen_at: hoursAgo(3), firmware_version: '0.1.24' },
      { status: 'paired', created_at: hoursAgo(300), last_seen_at: hoursAgo(90), firmware_version: null },
      { status: 'unpaired', created_at: hoursAgo(300), last_seen_at: null, firmware_version: '0.1.9' },
    ],
    firmware_releases: [{ version: '0.1.32', version_code: 132, rollout_percent: 100 }],
    flappy_bird_game: [{ created_at: hoursAgo(1) }, { created_at: hoursAgo(2) }, { created_at: hoursAgo(26) }],
    game_pet_bests: [{ achieved_at: hoursAgo(1) }],
    system_settings: [{ id: 'main', withdrawals_enabled: false, signups_enabled: true }],
    withdrawal_audit_logs: [{ action: 'failed', created_at: hoursAgo(4) }, { action: 'initiated', created_at: hoursAgo(4) }],
    referral_alerts: [],
    referral_rewards: [{ id: 'r1', status: 'held' }, { id: 'r2', status: 'rewarded' }],
  })
  db.rpcHandlers.get_active_users_last_24h = () => ({ data: [{ user_id: 'a1' }, { user_id: 'k1' }] })
  return db
}

describe('collectDailyActivity', () => {
  it('reads every metric from the database', async () => {
    const a = await collectDailyActivity(seed().client(), { now: NOW })
    expect(a.errors).toEqual([])
    expect(a.newUsers).toMatchObject({ adults: { last24: 1 }, kids: { last24: 1, prev24: 1 } })
    expect(a.newFamilies?.last24).toBe(1)
    expect(a.jobsPosted).toMatchObject({ count: { last24: 2 }, sats: { last24: 2500 } }) // deleted job left out
    expect(a.fixesSubmitted?.last24).toBe(2)
    expect(a.fixesApproved).toMatchObject({ count: { last24: 1 }, sats: { last24: 2000 } })
    expect(a.activeUsers).toBe(2)
    expect(a.deposits?.sats.last24).toBe(10000)
    expect(a.withdrawals?.sats.last24).toBe(4000)
    expect(a.transfers).toMatchObject({ count: { last24: 2 }, sats: { last24: 1500 } })
    expect(a.smsJobs).toMatchObject({ received: { last24: 2 }, posted: { last24: 1 } })
    expect(a.orders).toMatchObject({ paid: { last24: 2 }, card: 1, bitcoin: 1, usdCents: 12900, sats: 150000, refunds: 3 })
    expect(a.pets).toMatchObject({ newPairings: { last24: 1 }, paired: 3, seen24h: 2, latestFirmware: '0.1.32', onLatest: 1 })
    expect(a.pets?.versions.map((v) => v.version)).toEqual(['0.1.32', '0.1.24', 'unknown'])
    expect(a.games).toMatchObject({ plays: { last24: 2, prev24: 1 }, newBests: { last24: 1 } })
    expect(a.switches).toEqual({ withdrawalsEnabled: false, signupsEnabled: true })
    expect(a.security).toEqual({ failedWithdrawals: 1, queuedForApproval: 0, referralAlerts: 0 })
    const att = Object.fromEntries(a.attention.map((i) => [i.key, i]))
    expect(att.withdrawals).toMatchObject({ count: 1, detail: 'oldest waiting 2 days', href: 'https://www.ganamos.earth/admin/transactions' })
    expect(att['held-deposits'].count).toBe(1)
    // o1 and the partially refunded o4 still ship; the fully refunded o5 doesn't
    expect(att['to-ship']).toMatchObject({ count: 2, detail: 'oldest waiting 30 hours', href: 'https://www.ganamos.earth/admin/orders' })
    expect(att.disputes.count).toBe(1)
    expect(att.referrals.count).toBe(1)
    expect(att.reviews.count).toBe(1)
  })

  it('lists the newest users with kids by username only, and the newest jobs with their group', async () => {
    const a = await collectDailyActivity(seed().client(), { now: NOW })
    expect(a.newestUsers?.map((u) => u.display)).toEqual(['Alex Parent', '@samx', '@rileyx'])
    expect(JSON.stringify(a.newestUsers)).not.toContain('Sam Example')
    expect(a.newestJobs?.[0]).toMatchObject({ title: 'Feed the cat', reward: 500, group: 'The Example Family' })
    expect(a.newestJobs?.find((j) => j.title === 'Rake leaves')?.group).toBeNull()
    expect(a.newestJobs?.some((j) => j.title === 'Deleted')).toBe(false)
  })

  it('one failing query makes only its metric n/a', async () => {
    const db = seed()
    const client = db.client()
    const from = client.from
    client.from = (t: string) => {
      if (t !== 'pet_orders') return from(t)
      const broken: any = new Proxy({}, { get: (_o, k) => (k === 'then' ? (res: any) => res({ data: null, error: { message: 'boom' } }) : () => broken) })
      return broken
    }
    const a = await collectDailyActivity(client, { now: NOW })
    expect(a.orders).toBeNull()
    expect(a.attention.find((i) => i.key === 'to-ship')?.count).toBeNull()
    expect(a.newUsers?.adults.last24).toBe(1)
    expect(a.errors).toEqual(expect.arrayContaining(['pet orders', 'Paid pet orders waiting to ship', 'Open card disputes']))
  })
})

describe('generateEmailHTML with activity', () => {
  const breakdown = { userBalances: 700_000, openIssuesBalance: 65_230, unclaimedRewards: 0, donationsBalance: 0, paidOrdersBalance: 0, adjustments: 0, totalAppBalance: 765_230 }
  const base = (node: number, activity?: DailyActivity): DailySummaryData =>
    ({
      nodeBalance: { channel_balance: node, pending_balance: 0, onchain_balance: 0, total_balance: node },
      balanceBreakdown: breakdown,
      apiHealth: { voltage: { status: 'online', nodeBalance: node, discrepancy: 0 }, groq: { status: 'online' }, resend: { status: 'offline' } },
      activity,
    }) as any

  it("says why a service is offline, briefly and escaped", async () => {
    const activity = await collectDailyActivity(seed().client(), { now: NOW })
    const summary = base(765_230 + 1618, activity)
    summary.apiHealth.groq = { status: 'offline', error: '404 The model `x` does not exist <or you lack access>' } as any
    const html = generateEmailHTML(summary, NOW)
    expect(html).toContain('Groq (AI review) is offline')
    expect(html).toContain('404 The model `x` does not exist &lt;or you lack access&gt;')
    expect(html).not.toContain('<or you lack access>')
  })

  it('leads with the verdict, then the day, then attention, lists and treasury', async () => {
    const activity = await collectDailyActivity(seed().client(), { now: NOW })
    const html = generateEmailHTML(base(765_230 + 1618, activity), NOW)
    const order = ['Books balanced: node holds +1,618 sats more than owed', 'Withdrawals are OFF', 'Last 24 hours', 'Needs your attention', 'Newest users', 'Newest jobs', 'Treasury', 'Node balance']
    const at = order.map((s) => html.indexOf(s))
    expect(at.every((i) => i >= 0)).toBe(true)
    expect([...at].sort((x, y) => x - y)).toEqual(at)
    // the surplus is green, not red
    expect(html).toContain(`color:${TONES.green.text};">+1,618 sats`)
    expect(html).not.toContain(`color:${TONES.red.text};">+1,618 sats`)
    expect(html).toContain('new users (1 parent, 1 kid)')
    expect(html).toContain('2,500 sats offered')
    expect(html).toContain('(1 card, 1 bitcoin · $129.00 · 150,000 sats)')
    expect(html).toContain('<strong>1 of 3</strong> pets on 0.1.32 (latest)')
    expect(html).toContain('Resend (email) is offline')
    expect(html).toContain('1 withdrawal failed in the last 24h')
    expect(html).toContain('https://www.ganamos.earth/admin/orders')
    expect(html).toContain('@samx')
    expect(html).not.toContain('Sam Example')
    expect(html).toContain('The Example Family')
  })

  it('shows a shortfall in red and n/a for metrics that failed', async () => {
    const activity = await collectDailyActivity(seed().client(), { now: NOW })
    const html = generateEmailHTML(base(765_230 - 1234, { ...activity, orders: null, errors: ['pet orders'] }), NOW)
    expect(html).toContain('Shortfall: app owes 1,234 sats more than the node holds')
    expect(html).toContain(`color:${TONES.red.text};">−1,234 sats`)
    expect(html).toContain('<strong>n/a</strong> pet orders')
    expect(html).toContain("Couldn't read: pet orders")
  })

  it('says nothing is waiting when the attention list is clear, and leads the preheader with the verdict', async () => {
    const activity = await collectDailyActivity(seed().client(), { now: NOW })
    const calm = { ...activity, attention: activity.attention.map((i) => ({ ...i, count: 0 })), switches: { withdrawalsEnabled: true, signupsEnabled: true }, security: { failedWithdrawals: 0, queuedForApproval: 0, referralAlerts: 0 } }
    const html = generateEmailHTML(base(765_230, calm), NOW)
    expect(html).toContain('Nothing is waiting on you.')
    expect(summaryPreheader(balanceVerdict(0), calm)).toBe('✅ Books balanced: in sync · 2 new users · 2 jobs · 1 fix')
  })
})

describe('last 24 hours bullets', () => {
  const zero = { last24: 0, prev24: 0, avg7: 0 }
  const quietDay = (over: Partial<DailyActivity> = {}): DailyActivity => ({
    now: NOW.toISOString(),
    newUsers: { adults: zero, kids: zero }, newFamilies: zero, jobsPosted: { count: zero, sats: zero }, fixesSubmitted: zero,
    fixesApproved: { count: zero, sats: zero }, activeUsers: 0, deposits: { count: zero, sats: zero }, withdrawals: { count: zero, sats: zero },
    transfers: { count: zero, sats: zero }, smsJobs: { received: zero, posted: zero },
    orders: { paid: zero, card: 0, bitcoin: 0, usdCents: 0, sats: 0, refunds: 0 },
    pets: { newPairings: zero, paired: 0, seen24h: 0, latestFirmware: null, onLatest: 0, versions: [] },
    games: { plays: zero, newBests: zero }, switches: { withdrawalsEnabled: true, signupsEnabled: true },
    security: { failedWithdrawals: 0, queuedForApproval: 0, referralAlerts: 0 }, attention: [], newestUsers: [], newestJobs: [], errors: [],
    ...over,
  })

  it('hides bullets that are 0 today and 0 the day before, and says "Quiet day" for an empty group', () => {
    const html = groupsHtml(activityGroups(quietDay({ jobsPosted: { count: { last24: 0, prev24: 3, avg7: 1 }, sats: zero } })))
    expect(html.match(/Quiet day/g)).toHaveLength(3) // People, Money, Satoshi Pet
    expect(html).toContain('<strong style="color:#111827;">0</strong> jobs posted') // 0 today but 3 yesterday: still shown
    expect(html).toContain('▼3')
    expect(html).not.toContain('fixes submitted')
    expect(html).not.toContain('deposits')
  })

  it('keeps n/a metrics visible and never hides a non-windowed fact like pets online', () => {
    expect(isQuiet({ label: 'deposits', value: null })).toBe(false)
    expect(isQuiet({ label: 'of 3 pets online today', value: 0 })).toBe(false)
    expect(isQuiet({ label: 'active users', value: 0, hideWhenQuiet: true })).toBe(true)
  })

  it('renders the verdict as one line in the same row style as the kill-switch alert', async () => {
    const activity = await collectDailyActivity(seed().client(), { now: NOW })
    const html = generateEmailHTML({
      nodeBalance: { channel_balance: 1618, pending_balance: 0, onchain_balance: 0, total_balance: 1618 },
      balanceBreakdown: { userBalances: 0, openIssuesBalance: 0, unclaimedRewards: 0, donationsBalance: 0, paidOrdersBalance: 0, adjustments: 0, totalAppBalance: 0 },
      apiHealth: {},
      activity,
    } as any, NOW)
    const row = (text: string) => html.slice(html.lastIndexOf('<td style=', html.indexOf(text)), html.indexOf(text))
    const verdictRow = row('✅ Books balanced: node holds +1,618 sats more than owed</strong>')
    const switchRow = row('Withdrawals are OFF')
    const style = (r: string) => r.replace(/background:#[0-9a-f]+;border-left:5px solid #[0-9a-f]+;/, '')
    expect(style(verdictRow).split('">')[0]).toBe(style(switchRow).split('">')[0])
    expect(html).not.toContain('Everyone is covered')
  })
})
