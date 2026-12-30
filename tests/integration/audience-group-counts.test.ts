/**
 * Integration: get_audience_group_counts (20261230000000_audience_group_counts),
 * the exact member counts in the new-job "Who can see this?" sheet.
 *
 * Counts only approved members, and answers only for groups the caller or an
 * active connected child of the caller is approved in; nothing for anyone
 * else's groups, nothing signed out, and anon can't call it.
 * supabase/checks/audience_group_counts.sql checks the same in one rolled-back
 * transaction (runnable against prod).
 */
import { describe, it, expect } from 'vitest'
import { getAnonClient, getAuthenticatedClient, seedUser, seedConnectedAccount, queryDB, queryOne } from './helpers'
import { getPool } from '../setup-db'

// The status guard keeps a profile's status unless the change carries the
// service role's claims (see coin-rules.test.ts)
async function markDeleted(id: string) {
  const client = await getPool().connect()
  try {
    await client.query('BEGIN')
    await client.query(`SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
    await client.query(`UPDATE profiles SET status = 'deleted', deleted_at = NOW() WHERE id = $1`, [id])
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
  expect((await queryOne<{ status: string }>('SELECT status FROM profiles WHERE id = $1', [id]))?.status).toBe('deleted')
}

async function seedGroup(createdBy: string, members: Array<[string, 'approved' | 'pending']>) {
  const code = crypto.randomUUID().replace(/-/g, '')
  const row = await queryOne<{ id: string }>(
    `INSERT INTO groups (name, created_by, invite_code, group_code) VALUES ('Audience test', $1, $2, $3) RETURNING id`,
    [createdBy, `inv${code.slice(0, 12)}`, `AUD${code.slice(0, 8).toUpperCase()}`]
  )
  for (const [userId, status] of [[createdBy, 'approved'] as const, ...members]) {
    await queryDB(
      `INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, $3, $4)`,
      [row!.id, userId, userId === createdBy ? 'admin' : 'member', status]
    )
  }
  return row!.id
}

const counts = async (userId: string, ids: string[]) => {
  const { data, error } = await getAuthenticatedClient(userId).rpc('get_audience_group_counts' as any, { p_group_ids: ids })
  expect(error).toBeNull()
  return Object.fromEntries(((data as any[]) || []).map((r) => [r.group_id, Number(r.member_count)]))
}

describe('get_audience_group_counts', () => {
  it('a member gets the exact approved count; outsiders get nothing', async () => {
    const owner = await seedUser()
    const member = await seedUser()
    const pending = await seedUser()
    const outsider = await seedUser()
    const group = await seedGroup(owner.id, [
      [member.id, 'approved'],
      [pending.id, 'pending'],
    ])

    expect(await counts(member.id, [group])).toEqual({ [group]: 2 })
    expect(await counts(pending.id, [group])).toEqual({})
    expect(await counts(outsider.id, [group])).toEqual({})
  })

  it('a parent gets counts for an active child\'s groups, not a deleted child\'s', async () => {
    const parent = await seedUser()
    const kid = await seedUser()
    const goneKid = await seedUser()
    const owner = await seedUser()
    await seedConnectedAccount(parent.id, kid.id)
    await seedConnectedAccount(parent.id, goneKid.id)
    const kidGroup = await seedGroup(owner.id, [[kid.id, 'approved']])
    const goneGroup = await seedGroup(owner.id, [[goneKid.id, 'approved']])
    await markDeleted(goneKid.id)

    expect(await counts(parent.id, [kidGroup, goneGroup])).toEqual({ [kidGroup]: 2 })
  })

  it('looks at no more than 100 ids, and nothing signed out', async () => {
    const owner = await seedUser()
    const group = await seedGroup(owner.id, [])
    const filler = Array.from({ length: 100 }, () => crypto.randomUUID())
    expect(await counts(owner.id, [...filler, group])).toEqual({})
    expect(await counts(owner.id, [group, group])).toEqual({ [group]: 1 })

    const { data, error } = await getAnonClient().rpc('get_audience_group_counts' as any, { p_group_ids: [group] })
    expect(data ?? []).toHaveLength(0)
    expect(error).toBeTruthy()
  })
})
