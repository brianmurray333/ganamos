import { describe, it, expect } from 'vitest'
import { isAssignedJob, listOpenJobPosts, petJobText, JOBS_SHOWN, PET_JOB_CARD_CHARS } from '@/lib/device-jobs'
import { createFakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const KID = 'kid-1'
const post = (id: string, extra: Record<string, unknown> = {}) => ({
  id, title: id, reward: 100, created_at: `2026-12-${String(10 + Number(id.replace(/\D/g, '')) % 20).padStart(2, '0')}T00:00:00Z`,
  fixed: false, claimed: false, under_review: false, deleted_at: null, group_id: null, assigned_to: null, ...extra,
})

describe('listOpenJobPosts (the jobs list and the menu count)', () => {
  it('counts group jobs plus jobs assigned to the kid, open only, without duplicates', async () => {
    const db = createFakeSupabase({
      posts: [
        post('p1', { group_id: 'g1' }),
        post('p2', { assigned_to: KID }),
        post('p3', { group_id: 'g1', assigned_to: KID }),  // in both: counted once
        post('p4', { group_id: 'g1', fixed: true }),
        post('p5', { group_id: 'g1', under_review: true }),
        post('p6', { group_id: 'g2' }),  // not the kid's group
      ],
      groups: [],
    }).install()
    const posts = await listOpenJobPosts(db.adminClient as any, KID, ['g1'])
    expect(posts.map((p) => p.id).sort()).toEqual(['p1', 'p2', 'p3'])
  })

  it(`shows at most ${JOBS_SHOWN}`, async () => {
    const db = createFakeSupabase({ posts: Array.from({ length: 15 }, (_, i) => post(`p${i}`, { assigned_to: KID })), groups: [] }).install()
    expect(await listOpenJobPosts(db.adminClient as any, KID, [])).toHaveLength(JOBS_SHOWN)
  })
})

describe('petJobText (what the pet shows for a job)', () => {
  const description = 'Clean the kids bathroom including spraying down countertops, sinks and taking down laundry'

  it('is the whole description, not the title cut at 50 characters', () => {
    expect(petJobText({ title: description.slice(0, 50), description }, PET_JOB_CARD_CHARS)).toBe(description)
  })

  it('keeps a title of its own, and puts line breaks on one line', () => {
    expect(petJobText({ title: 'Pothole', description: 'Big hole on Main St' }, 140)).toBe('Pothole')
    expect(petJobText({ title: null, description: 'Rake\n\nthe leaves' }, 140)).toBe('Rake the leaves')
  })

  it('cuts one past the limit after a whole word', () => {
    const text = petJobText({ title: null, description }, 60)
    expect(text).toBe('Clean the kids bathroom including spraying down..')
    for (let max = 5; max < 95; max++) expect(petJobText({ title: null, description }, max).length).toBeLessThanOrEqual(max)
    expect(petJobText({ title: null, description: 'x'.repeat(200) }, 140)).toHaveLength(140)
  })
})

describe('listOpenJobPosts: jobs sent to several people (post_assignees)', () => {
  /** Answers each posts query by what it filters on, and records the queries */
  function stubClient(answers: { group?: any[]; assigned?: any[]; sent?: any[] }) {
    const queries: Array<{ select: string; filters: any[] }> = []
    const client = {
      from: (table: string) => {
        expect(table).toBe('posts')
        const q = { select: '', filters: [] as any[] }
        const b: any = {
          select: (s: string) => ((q.select = s), b),
          then: (res: any, rej: any) => {
            queries.push(q)
            const by = (m: string, col: string) => q.filters.some((f) => f[0] === m && f[1] === col)
            const data = by('eq', 'post_assignees.user_id')
              ? answers.sent
              : by('eq', 'assigned_to')
              ? answers.assigned
              : answers.group
            return Promise.resolve({ data: data ?? [], error: null }).then(res, rej)
          },
        }
        for (const m of ['eq', 'in', 'is', 'order', 'limit']) b[m] = (...a: any[]) => (q.filters.push([m, ...a]), b)
        return b
      },
    }
    return { client, queries }
  }

  it('lists a job sent to the kid and others once, inner-joined on the kid, without the join column', async () => {
    const shared = { ...post('p7'), post_assignees: [{ user_id: KID }] }
    const { client, queries } = stubClient({
      group: [post('p1', { group_id: 'g1' })],
      assigned: [post('p7', { assigned_to: KID })], // legacy column: same job
      sent: [shared, { ...post('p8'), post_assignees: [{ user_id: KID }] }],
    })
    const posts = await listOpenJobPosts(client as any, KID, ['g1'])
    expect(posts.map((p) => p.id).sort()).toEqual(['p1', 'p7', 'p8'])
    expect(posts.every((p) => !('post_assignees' in p))).toBe(true)

    const sentQuery = queries.find((q) => q.filters.some((f) => f[1] === 'post_assignees.user_id'))!
    expect(sentQuery.select).toContain('post_assignees!inner(user_id)')
    expect(sentQuery.filters).toContainEqual(['eq', 'post_assignees.user_id', KID])
    // Open jobs only, like the other lists
    expect(sentQuery.filters).toEqual(
      expect.arrayContaining([['eq', 'fixed', false], ['eq', 'claimed', false], ['eq', 'under_review', false], ['is', 'deleted_at', null]]),
    )
  })

  it('a people job shows as "Assigned to you", a group job by its group', () => {
    expect(isAssignedJob({ group_id: null, assigned_to: null })).toBe(true)
    expect(isAssignedJob({ group_id: 'g1', assigned_to: KID })).toBe(false)
  })
})
