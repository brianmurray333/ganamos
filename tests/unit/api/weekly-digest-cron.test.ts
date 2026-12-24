/**
 * The weekly digest cron (app/api/cron/weekly-digest, lib/weekly-digest.ts):
 * who gets the email, who gets the feather, and that a rerun sends and awards
 * nothing twice. Uniqueness is modelled by the fake's upsert with
 * onConflict + ignoreDuplicates (ON CONFLICT DO NOTHING), like the primary
 * keys in supabase/migrations/20261224030000_weekly_digest_feather.sql.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

const sent: Array<{ to: string; subject: string; html: string }> = []
vi.mock('@/lib/email', () => ({
  sendEmail: vi.fn(async (to: string, subject: string, html: string) => {
    sent.push({ to, subject, html })
    return { success: true, messageId: `m${sent.length}` }
  }),
}))

import { GET } from '@/app/api/cron/weekly-digest/route'
import { GET as UNSUB_PAGE, POST as UNSUB } from '@/app/api/email/weekly-digest/unsubscribe/route'
import { runWeeklyDigest } from '@/lib/weekly-digest'
import { FEATHER_ITEM_ID } from '@/lib/feather'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const NOW = new Date('2026-12-20T21:00:00Z') // Sunday 1pm in Los Angeles; covers Dec 13 noon - Dec 20 noon
const FAMILY = 'fam-1'
let db: FakeSupabase

const profile = (id: string, name: string, email: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  email,
  status: 'active',
  deleted_at: null,
  ...extra,
})
const member = (user_id: string, role: string, status = 'approved') => ({ group_id: FAMILY, user_id, role, status })
const post = (id: string, fixed_by: string, title: string, reward: number, fixed_at = '2026-12-16T12:00:00Z') => ({
  id,
  fixed_by,
  title,
  reward,
  fixed: true,
  fixed_at,
  deleted_at: null,
})

function setup(extra: Partial<Record<string, any[]>> = {}) {
  sent.length = 0
  db = createFakeSupabase({
    groups: [{ id: FAMILY, name: 'The Examples', kind: 'family', timezone: null }],
    group_members: [
      member('parent-1', 'admin'),
      member('parent-2', 'admin'),
      member('kid-a', 'member'),
      member('kid-l', 'member'),
      member('kid-pending', 'member', 'pending'),
    ],
    profiles: [
      profile('parent-1', 'Pat Parent', 'pat@example.com'),
      profile('parent-2', 'Sam Parent', 'sam@example.com'),
      profile('kid-a', 'Ava', 'ava-123@ganamos.app'),
      profile('kid-l', 'Leo', 'leo-456@ganamos.app'),
      profile('kid-pending', 'Zed', 'zed@ganamos.app'),
    ],
    posts: [
      post('p1', 'kid-a', 'Rake the leaves', 10_000),
      post('p2', 'kid-a', 'Fold the laundry', 5000),
      post('p3', 'kid-l', 'Feed the dog', 3000),
      post('p4', 'parent-1', 'Fix the fence', 50_000), // a parent's job: never an earner
      post('p5', 'kid-pending', 'Not in the family yet', 90_000),
    ],
    flappy_bird_game: [
      { user_id: 'kid-a', game: 'flappy', score: 30, created_at: '2026-12-01T00:00:00Z' },
      { user_id: 'kid-a', game: 'flappy', score: 42, created_at: '2026-12-15T00:00:00Z' },
    ],
    devices: [{ id: 'd1', user_id: 'kid-a', status: 'paired', pet_type: 'cat', pet_name: 'Whiskers', created_at: '2026-12-01T00:00:00Z' }],
    bitcoin_prices: [{ price: '47000', currency: 'USD', created_at: '2026-12-21T08:30:00Z' }],
    weekly_digests: [],
    feather_awards: [],
    pet_shop_purchases: [],
    pet_outfits: [],
    email_preferences: [],
    ...extra,
  }).install()
  // weekly_digest_game_bests (SQL): per kid and game played in the window,
  // the best then and the best before it (null: never played before)
  db.rpcHandlers.weekly_digest_game_bests = (a: any) => {
    const scores = db.tables.flappy_bird_game || []
    const out: any[] = []
    for (const id of a.p_user_ids) {
      const mine = scores.filter((s: any) => s.user_id === id)
      for (const game of new Set(mine.map((s: any) => s.game || 'flappy'))) {
        const g = mine.filter((s: any) => (s.game || 'flappy') === game)
        const inWeek = g.filter((s: any) => s.created_at >= a.p_start && s.created_at < a.p_end)
        if (!inWeek.length) continue
        const before = g.filter((s: any) => s.created_at < a.p_start)
        out.push({
          user_id: id,
          game,
          week_best: Math.max(...inWeek.map((s: any) => s.score)),
          prior_best: before.length ? Math.max(...before.map((s: any) => s.score)) : null,
        })
      }
    }
    return { data: out, error: null }
  }
}

const run = (now = NOW) => runWeeklyDigest(db.adminClient as any, { now })

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('weekly digest cron', () => {
  it('needs the cron secret', async () => {
    setup()
    process.env.CRON_SECRET = 'cron-secret'
    const no = await GET(new NextRequest('http://localhost/api/cron/weekly-digest'))
    expect(no.status).toBe(401)
    const wrong = await GET(new NextRequest('http://localhost/api/cron/weekly-digest', { headers: { authorization: 'Bearer nope' } }))
    expect(wrong.status).toBe(401)
    expect(sent).toHaveLength(0)
    const ok = await GET(new NextRequest('http://localhost/api/cron/weekly-digest', { headers: { authorization: 'Bearer cron-secret' } }))
    expect(ok.status).toBe(200)
  })

  it('emails each parent once with the kids-only summary and awards the top earner', async () => {
    setup()
    const result = await run()
    expect(result).toMatchObject({ due: 1, sent: 1, emailsSent: 2, feathers: 1, errors: 0 })
    expect(sent.map((e) => e.to).sort()).toEqual(['pat@example.com', 'sam@example.com'])
    expect(sent[0].subject).toBe("Your family's week: 3 jobs, 18k sats")
    const html = sent[0].html
    expect(html).toContain("A feather in Ava's cap")
    expect(html).toContain('New high score</strong> &middot; Flappy Pet, 42')
    expect(html).not.toContain('Pat') // parents aren't listed
    expect(html).not.toContain('Fix the fence')
    expect(html).not.toContain('Zed') // pending members aren't in the family yet
    expect(html).not.toContain('kid-a')

    expect(db.rows('feather_awards')).toEqual([expect.objectContaining({ user_id: 'kid-a', week_ending: '2026-12-20', sats: 15_000 })])
    expect(db.rows('pet_shop_purchases')).toEqual([expect.objectContaining({ user_id: 'kid-a', item_id: FEATHER_ITEM_ID, price: 0 })])
    expect(db.rows('pet_outfits')).toEqual([expect.objectContaining({ user_id: 'kid-a', feather_on: true })])
    expect(db.rows('weekly_digests')).toEqual([
      expect.objectContaining({ family_id: FAMILY, week_ending: '2026-12-20', status: 'sent', emails_sent: 2, top_earner_ids: ['kid-a'] }),
    ])
  })

  it('is idempotent: a rerun sends no email and awards no second feather', async () => {
    setup()
    await run()
    const again = await run(new Date('2026-12-20T23:00:00Z')) // later that Sunday
    const monday = await run(new Date('2026-12-21T18:00:00Z')) // Monday catch-up window
    expect(again).toMatchObject({ due: 0, emailsSent: 0, feathers: 0 })
    expect(monday).toMatchObject({ due: 0, emailsSent: 0, feathers: 0 })
    expect(sent).toHaveLength(2)
    expect(db.rows('feather_awards')).toHaveLength(1)
    expect(db.rows('pet_shop_purchases')).toHaveLength(1)
    expect(db.rows('weekly_digests')).toHaveLength(1)
  })

  it('never sends twice when two runs race past the "already sent" check', async () => {
    setup()
    // Both runs read weekly_digests before either claims it
    db.latency = db.barrier((op) => op.table === 'weekly_digests' && op.op === 'select')
    await Promise.all([run(), run()])
    expect(sent).toHaveLength(2) // one email per parent, not two
    expect(db.rows('feather_awards')).toHaveLength(1)
    expect(db.rows('pet_shop_purchases')).toHaveLength(1)
  })

  it('keeps a kid’s choice to wear the feather off when they win again', async () => {
    setup({ pet_outfits: [{ user_id: 'kid-a', item_id: 'wizard', feather_on: false }] })
    await run()
    expect(db.rows('pet_outfits')).toEqual([expect.objectContaining({ user_id: 'kid-a', item_id: 'wizard', feather_on: false })])
  })

  it('does not email a parent who turned it off, and the link turns it off', async () => {
    setup({ email_preferences: [{ user_id: 'parent-2', weekly_digest: false, unsubscribe_token: 'tok-parent-2-aaaaaaaa' }] })
    await run()
    expect(sent.map((e) => e.to)).toEqual(['pat@example.com'])

    // Pat's email carries Pat's own token; following it turns the digest off
    const token = db.rows('email_preferences', (r) => r.user_id === 'parent-1')[0].unsubscribe_token
    expect(sent[0].html).toContain(`unsubscribe?t=${token}`)
    const url = `http://localhost/api/email/weekly-digest/unsubscribe?t=${token}`
    const page = await UNSUB_PAGE(new NextRequest(url))
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('Turn it off')
    expect(db.rows('email_preferences', (r) => r.user_id === 'parent-1')[0].weekly_digest).toBe(true) // GET changes nothing
    const res = await UNSUB(new NextRequest(url, { method: 'POST' }))
    expect(res.status).toBe(200)
    expect(db.rows('email_preferences', (r) => r.user_id === 'parent-1')[0].weekly_digest).toBe(false)

    // Next week nobody gets it, but the award still happens
    db.tables.posts.push(post('p9', 'kid-l', 'Wash the car', 4000, '2026-12-23T12:00:00Z'))
    const next = await run(new Date('2026-12-27T21:00:00Z'))
    expect(next).toMatchObject({ emailsSent: 0, feathers: 1, skipped: 1 })
    expect(sent).toHaveLength(1)
    expect(db.rows('weekly_digests', (r) => r.week_ending === '2026-12-27')[0].status).toBe('no_recipients')
  })

  it('a form post with on=1 turns it back on; unknown tokens do nothing', async () => {
    setup({ email_preferences: [{ user_id: 'parent-1', weekly_digest: false, unsubscribe_token: 'tok-parent-1-aaaaaaaa' }] })
    const form = new FormData()
    form.set('on', '1')
    const res = await UNSUB(new NextRequest('http://localhost/api/email/weekly-digest/unsubscribe?t=tok-parent-1-aaaaaaaa', { method: 'POST', body: form }))
    expect(res.status).toBe(200)
    expect(db.rows('email_preferences')[0].weekly_digest).toBe(true)
    const bad = await UNSUB(new NextRequest('http://localhost/api/email/weekly-digest/unsubscribe?t=not-a-real-token-xx', { method: 'POST' }))
    expect(bad.status).toBe(404)
  })

  it('sends only to approved admins with a real email', async () => {
    setup()
    db.tables.group_members.push(member('kid-admin', 'admin'), member('grandma', 'member'), member('left', 'admin', 'pending'))
    db.tables.profiles.push(
      profile('kid-admin', 'Odd', 'odd@ganamos.app'),
      profile('grandma', 'Gran', 'gran@example.com'),
      profile('left', 'Lee', 'lee@example.com')
    )
    await run()
    expect(sent.map((e) => e.to).sort()).toEqual(['pat@example.com', 'sam@example.com'])
  })

  it('gives every tied kid a feather, and nobody one when nobody earned', async () => {
    setup({ posts: [post('p1', 'kid-a', 'A', 5000), post('p2', 'kid-l', 'B', 5000)] })
    await run()
    expect(db.rows('feather_awards').map((r) => r.user_id).sort()).toEqual(['kid-a', 'kid-l'])

    setup({ posts: [] })
    const r = await run()
    expect(r.feathers).toBe(0)
    expect(db.rows('feather_awards')).toHaveLength(0)
    expect(sent).toHaveLength(2) // the digest still goes out
    expect(sent[0].html).toContain('Post one for Ava')
  })

  it('waits until Sunday noon in the family time zone (Los Angeles by default)', async () => {
    setup()
    expect((await run(new Date('2026-12-20T19:00:00Z'))).due).toBe(0) // 11am in Los Angeles
    expect(sent).toHaveLength(0)
    db.tables.groups[0].timezone = 'America/New_York'
    expect((await run(new Date('2026-12-20T17:30:00Z'))).emailsSent).toBe(2) // 12:30pm in New York
    expect(db.rows('weekly_digests')[0].week_ending).toBe('2026-12-20')
  })

  it('a run missed on Sunday catches up on Monday, once', async () => {
    setup()
    expect((await run(new Date('2026-12-21T17:00:00Z'))).emailsSent).toBe(2) // Monday 9am LA
    expect((await run(new Date('2026-12-22T07:00:00Z'))).emailsSent).toBe(0) // Monday 11pm LA
    expect(db.rows('feather_awards')).toEqual([expect.objectContaining({ week_ending: '2026-12-20' })])
    expect(sent).toHaveLength(2)
  })

  it('processes families past the first page', async () => {
    setup()
    const many = Array.from({ length: 1205 }, (_, i) => ({ id: `fam-x${String(i).padStart(4, '0')}`, name: 'x', kind: 'family', timezone: null }))
    db.tables.groups.unshift(...many) // FAMILY is past the first 1,000 rows
    const result = await run()
    expect(result.families).toBe(1206)
    expect(result.emailsSent).toBe(2)
    expect(db.ops((op) => op.table === 'groups').length).toBe(2)
  })
})
