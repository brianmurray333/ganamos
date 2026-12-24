/**
 * The weekly family digest: the week window, each kid's stats, new high
 * scores, the top earner(s), and the email's HTML.
 */
import { describe, it, expect } from 'vitest'
import {
  computeFamilyWeek,
  detectHighScores,
  digestWeek,
  familyTimeZone,
  satsToUsd,
  topEarners,
  zonedMidnight,
  type DigestJobInput,
} from '@/lib/weekly-digest'
import {
  renderWeeklyDigestEmail,
  shortSats,
  weekLabel,
  weeklyDigestPreheader,
  weeklyDigestSubject,
} from '@/lib/weekly-digest-email'

// Monday Dec 21 2026, 9am UTC: the digest covers Mon Dec 14 - Sun Dec 20
const MONDAY_9AM = new Date('2026-12-21T09:00:00Z')
const WEEK = digestWeek(MONDAY_9AM)
const BTC = 47_000

const KIDS = [
  { id: 'kid-a', name: 'Ava Example', petType: 'cat', petName: 'Whiskers' },
  { id: 'kid-l', name: 'Leo', petType: 'dog', petName: 'Rex' },
  { id: 'kid-m', name: 'Mia', petType: 'rabbit', petName: 'Hop' },
]
const job = (fixed_by: string, title: string, reward: number, fixed_at = '2026-12-16T15:00:00Z'): DigestJobInput => ({
  fixed_by,
  title,
  reward,
  fixed_at,
})

describe('the week', () => {
  it('runs Monday to Sunday (UTC by default) and is due Monday from 8am', () => {
    expect(WEEK).toMatchObject({ timeZone: 'UTC', weekStart: '2026-12-14', weekEnd: '2026-12-20', due: true })
    expect(WEEK.start.toISOString()).toBe('2026-12-14T00:00:00.000Z')
    expect(WEEK.end.toISOString()).toBe('2026-12-21T00:00:00.000Z')
    expect(digestWeek(new Date('2026-12-21T07:59:00Z')).due).toBe(false)
    expect(digestWeek(new Date('2026-12-22T12:00:00Z'))).toMatchObject({ weekStart: '2026-12-14', due: true }) // catch-up
    expect(digestWeek(new Date('2026-12-24T12:00:00Z')).due).toBe(false) // Thursday
    expect(digestWeek(new Date('2026-12-27T23:00:00Z'))).toMatchObject({ weekStart: '2026-12-14', due: false }) // Sunday
  })

  it("uses the family's time zone, and UTC for unknown ones", () => {
    expect(familyTimeZone('America/New_York')).toBe('America/New_York')
    expect(familyTimeZone('Not/AZone')).toBe('UTC')
    expect(familyTimeZone(null)).toBe('UTC')
    // 9am UTC Monday is 4am in New York: not due yet; the week ends at NY midnight
    const ny = digestWeek(MONDAY_9AM, 'America/New_York')
    expect(ny).toMatchObject({ weekStart: '2026-12-14', due: false })
    expect(ny.start.toISOString()).toBe('2026-12-14T05:00:00.000Z')
    expect(ny.end.toISOString()).toBe('2026-12-21T05:00:00.000Z')
    expect(digestWeek(new Date('2026-12-21T13:00:00Z'), 'America/New_York').due).toBe(true)
    // Sunday evening UTC is already Monday morning in Auckland
    expect(digestWeek(new Date('2026-12-20T20:00:00Z'), 'Pacific/Auckland')).toMatchObject({ weekStart: '2026-12-14', due: true })
  })

  it('finds local midnight across a daylight saving change', () => {
    // US DST starts Sunday Mar 8 2026: the Monday after is UTC-4
    expect(zonedMidnight('2026-03-09', 'America/New_York').toISOString()).toBe('2026-03-09T04:00:00.000Z')
    expect(zonedMidnight('2026-03-02', 'America/New_York').toISOString()).toBe('2026-03-02T05:00:00.000Z')
  })
})

describe('stats', () => {
  it('counts the jobs each kid completed in the week, their sats and dollars', () => {
    const stats = computeFamilyWeek({
      week: WEEK,
      kids: KIDS,
      jobs: [
        job('kid-a', 'Rake the leaves', 10_000),
        job('kid-a', 'Take out the trash', 3000, '2026-12-14T00:00:00Z'), // first instant of the week counts
        job('kid-a', 'Too early', 9999, '2026-12-13T23:59:59Z'),
        job('kid-a', 'Too late', 9999, '2026-12-21T00:00:00Z'),
        job('kid-l', 'Feed the dog', 5000),
      ],
      btcPrice: BTC,
    })
    const ava = stats.kids.find((k) => k.id === 'kid-a')!
    expect(ava).toMatchObject({ name: 'Ava', jobCount: 2, sats: 13_000, usd: 6.11, petKind: 'cat' })
    expect(ava.jobs.map((j) => [j.title, j.sats, j.usd])).toEqual([
      ['Rake the leaves', 10_000, 4.7],
      ['Take out the trash', 3000, 1.41],
    ])
    expect(stats).toMatchObject({ totalJobs: 3, totalSats: 18_000, totalUsd: 8.46 })
    expect(stats.kids.find((k) => k.id === 'kid-m')).toMatchObject({ jobCount: 0, sats: 0, petKind: 'bunny' })
  })

  it('converts sats to dollars at the given BTC price, or not at all without one', () => {
    expect(satsToUsd(5000, 47_000)).toBe(2.35)
    expect(satsToUsd(100_000_000, 100_000)).toBe(100_000)
    expect(satsToUsd(5000, null)).toBeNull()
    const stats = computeFamilyWeek({ week: WEEK, kids: KIDS, jobs: [job('kid-a', 'x', 5000)], btcPrice: null })
    expect(stats.totalUsd).toBeNull()
    expect(stats.kids[0].usd).toBeNull()
  })

  it('lists kids by sats, most first, and never lists a parent as an earner', () => {
    const stats = computeFamilyWeek({
      week: WEEK,
      kids: KIDS,
      jobs: [job('kid-m', 'a', 2000), job('kid-l', 'b', 8000), job('parent-1', 'parent job', 50_000)],
      btcPrice: BTC,
    })
    expect(stats.kids.map((k) => k.id)).toEqual(['kid-l', 'kid-m', 'kid-a'])
    expect(stats.totalSats).toBe(10_000)
    expect(stats.topEarnerIds).toEqual(['kid-l'])
  })
})

describe('high scores', () => {
  it('flags a best this week that beats every earlier score in that game', () => {
    const prior = new Map([
      ['kid-a:flappy', 40],
      ['kid-l:pickleball', 31],
      ['kid-m:satcatcher', -Infinity], // played before, any score beats it
    ])
    const hs = detectHighScores(
      [
        { user_id: 'kid-a', game: 'flappy', score: 42 },
        { user_id: 'kid-a', game: 'flappy', score: 12 },
        { user_id: 'kid-l', game: 'pickleball', score: 31 }, // only ties the old best
        { user_id: 'kid-m', game: 'satcatcher', score: 5 },
        { user_id: 'kid-m', game: 'pong', score: 9 }, // first time playing: not a "new" high
      ],
      prior
    )
    expect(hs.get('kid-a')).toEqual([{ game: 'flappy', gameName: 'Flappy Pet', score: 42 }])
    expect(hs.get('kid-l')).toBeUndefined()
    expect(hs.get('kid-m')).toEqual([{ game: 'satcatcher', gameName: 'Sat Catcher', score: 5 }])
  })
})

describe('top earner', () => {
  it('is whoever earned the most', () => {
    expect(topEarners([{ id: 'a', sats: 5 }, { id: 'b', sats: 9 }])).toEqual(['b'])
  })
  it('gives every tied kid the award', () => {
    expect(topEarners([{ id: 'a', sats: 9 }, { id: 'b', sats: 9 }, { id: 'c', sats: 1 }])).toEqual(['a', 'b'])
  })
  it('gives no award when nobody earned', () => {
    expect(topEarners([{ id: 'a', sats: 0 }, { id: 'b', sats: 0 }])).toEqual([])
    expect(topEarners([])).toEqual([])
    const stats = computeFamilyWeek({ week: WEEK, kids: KIDS, jobs: [], btcPrice: BTC })
    expect(stats.topEarnerIds).toEqual([])
    expect(stats.kids.every((k) => !k.topEarner)).toBe(true)
  })
})

describe('the email', () => {
  const stats = computeFamilyWeek({
    week: WEEK,
    kids: KIDS,
    jobs: [
      job('kid-a', 'Rake the leaves', 10_000),
      job('kid-a', 'Unload the <dishwasher>', 5000),
      job('kid-l', 'Wash the car', 10_000),
    ],
    highScores: new Map([['kid-a', [{ game: 'flappy', gameName: 'Flappy Pet', score: 42 }]]]),
    btcPrice: BTC,
  })
  const html = renderWeeklyDigestEmail(stats, { unsubscribeUrl: 'https://www.ganamos.earth/api/email/weekly-digest/unsubscribe?t=tok_abcdefghijklmnop' })

  it('has the subject and preheader of the approved design', () => {
    expect(weeklyDigestSubject(stats)).toBe("Your family's week: 3 jobs, 25k sats")
    expect(weeklyDigestPreheader(stats)).toBe("Ava earned the most and got a feather for their pet's cap.")
    expect(html).toContain("Ava earned the most and got a feather for their pet&#39;s cap.")
  })

  it('shows totals, the award, each kid with jobs, dollars and high scores', () => {
    for (const s of [
      "Your family's week",
      'Dec 14 – 20',
      '>3</div>',
      '25k',
      '$11.75',
      'Top earner',
      "A feather in Ava's cap",
      '/email/digest/feather-award-cat.gif',
      '/email/digest/feather-icon.png',
      'New high score</strong> &middot; Flappy Pet, 42',
      'Rake the leaves',
      '10k sats',
      '$4.70',
      '2 jobs',
      'Unload the &lt;dishwasher&gt;',
      '/email/digest/pet-dog.png',
      'No jobs this week.',
      'Post one for Mia &rarr;',
      'Open Ganamos',
      'Turn it off',
      'unsubscribe?t=tok_abcdefghijklmnop',
    ]) {
      expect(html).toContain(s)
    }
    expect(html).not.toContain('<dishwasher>')
    // Kids in sats order: Ava (15k) before Leo (10k) before Mia (0)
    expect(html.indexOf('>Ava')).toBeLessThan(html.indexOf('>Leo'))
    expect(html.indexOf('>Leo')).toBeLessThan(html.indexOf('>Mia'))
  })

  it('carries no ids or emails', () => {
    for (const k of KIDS) expect(html).not.toContain(k.id)
    expect(html).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
    expect(html).not.toMatch(/@ganamos\.app/)
  })

  it('names every tied kid', () => {
    const tie = computeFamilyWeek({ week: WEEK, kids: KIDS, jobs: [job('kid-a', 'x', 5000), job('kid-l', 'y', 5000)], btcPrice: BTC })
    expect(weeklyDigestPreheader(tie)).toBe("Ava and Leo tied for the most and each got a feather for their pet's cap.")
    const out = renderWeeklyDigestEmail(tie, { unsubscribeUrl: 'https://x.test/u' })
    expect(out).toContain("A feather in Ava's cap")
    expect(out).toContain("A feather in Leo's cap")
  })

  it('has no award box when nobody earned', () => {
    const none = computeFamilyWeek({ week: WEEK, kids: KIDS, jobs: [], btcPrice: BTC })
    const out = renderWeeklyDigestEmail(none, { unsubscribeUrl: 'https://x.test/u' })
    expect(out).not.toContain('Top earner')
    expect(weeklyDigestSubject(none)).toBe("Your family's week: 0 jobs, 0 sats")
    expect(weeklyDigestPreheader(none)).toBe("Here's what your family did this week.")
  })

  it('formats short sats and week labels', () => {
    expect([800, 1000, 1500, 48_000, 120_000, 1_250_000].map(shortSats)).toEqual(['800', '1k', '1.5k', '48k', '120k', '1.25M'])
    expect(weekLabel('2026-11-30', '2026-12-06')).toBe('Nov 30 – Dec 6')
  })
})
