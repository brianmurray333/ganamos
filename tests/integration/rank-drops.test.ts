/**
 * "Beat your score" notices (migration 20261226020000_game_rank_drops): the
 * rows the insert trigger on flappy_bird_game writes for pets a new best
 * passes, and `rankDrop` / X-RankDrop-Seen in GET /api/device/config.
 *
 * Uses the pong board, which the seed leaves empty, and clears it (and its
 * notices) before each test.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET as CONFIG } from '@/app/api/device/config/route'
import { POST as SCORE } from '@/app/api/device/game-score/route'
import { seedUser, seedDevice } from './helpers/test-isolation'
import { getAnonClient, getAuthenticatedClient, getServiceClient } from './helpers/db-client'
import { getPool } from '../setup-db'

const GAME = 'pong'

async function sql(text: string, params: unknown[] = []) {
  const client = await getPool().connect()
  try {
    return (await client.query(text, params)).rows
  } finally {
    client.release()
  }
}

async function score(deviceId: string, userId: string, value: number, createdAt?: string) {
  await sql(
    `INSERT INTO flappy_bird_game (device_id, user_id, score, game, created_at)
     VALUES ($1::uuid, $2::uuid, $3::int, $4, COALESCE($5::timestamptz, now()))`,
    [deviceId, userId, value, GAME, createdAt ?? null],
  )
}

type Pet = { userId: string; deviceId: string; name: string }

async function pet(name: string): Promise<Pet> {
  const { id: userId } = await seedUser()
  const { id: deviceId } = await seedDevice(userId, { status: 'paired', petName: name })
  return { userId, deviceId, name }
}

async function petWith(name: string, value: number, createdAt?: string) {
  const p = await pet(name)
  await score(p.deviceId, p.userId, value, createdAt)
  return p
}

/** Forget the notices the test's own setup caused (each new pet's first score passes the pets below it) */
async function clearDrops() {
  await sql(`DELETE FROM game_rank_drops WHERE game = $1`, [GAME])
}

async function drops(p: Pet) {
  return sql(
    `SELECT rival_name, rival_score, new_rank, passed_count, first_at, updated_at, seen_at
       FROM game_rank_drops WHERE pet_key = $1::uuid AND game = $2`,
    [p.deviceId, GAME],
  )
}

async function drop(p: Pet) {
  const rows = await drops(p)
  expect(rows).toHaveLength(1)
  return rows[0]
}

async function config(p: Pet, headers: Record<string, string> = {}) {
  const res = await CONFIG(new NextRequest(`http://localhost:3000/api/device/config?deviceId=${p.deviceId}`, { headers }))
  expect(res.status).toBe(200)
  return (await res.json()).config
}

async function rank(p: Pet) {
  const { data } = await getServiceClient().rpc('device_game_bests' as any, { p_device: p.deviceId, p_game: GAME })
  return (data as any)[GAME].rank
}

beforeEach(async () => {
  await sql(`DELETE FROM flappy_bird_game WHERE game = $1`, [GAME])
  await sql(`DELETE FROM game_rank_drops WHERE game = $1`, [GAME])
})

describe('recording drops', () => {
  it('one pass: the passed pet gets a row with the rival, its score and its new rank', async () => {
    await petWith('Top', 30)
    const passed = await petWith('Mid', 12)
    const rival = await petWith('Player A', 4)
    await score(rival.deviceId, rival.userId, 15)
    const row = await drop(passed)
    expect(row).toMatchObject({ rival_name: 'Player A', rival_score: 15, new_rank: 3, passed_count: 1, seen_at: null })
    // new_rank matches the rank the pet's own check-in reports
    expect(await rank(passed)).toBe(3)
    // updated_at has millisecond precision, so the pet's echo matches it exactly
    const [{ us }] = await sql(
      `SELECT (extract(microseconds FROM updated_at)::int % 1000) AS us FROM game_rank_drops WHERE pet_key = $1::uuid`,
      [passed.deviceId],
    )
    expect(us).toBe(0)
  })

  it('a pet with no best yet passes the pets below its first score', async () => {
    const low = await petWith('Low', 3)
    const rival = await pet('Player A')
    await score(rival.deviceId, rival.userId, 9)
    expect(await drop(low)).toMatchObject({ rival_name: 'Player A', rival_score: 9, new_rank: 2, passed_count: 1 })
  })

  it('a new best that passes several pets tells each of them once', async () => {
    const a = await petWith('A', 10)
    const b = await petWith('B', 8)
    const c = await petWith('C', 2)
    const rival = await petWith('Player A', 5)
    await clearDrops()
    await score(rival.deviceId, rival.userId, 11)
    expect(await drop(a)).toMatchObject({ new_rank: 2, passed_count: 1 })
    expect(await drop(b)).toMatchObject({ new_rank: 3, passed_count: 1 })
    // Already below the rival's old best: not passed
    expect(await drops(c)).toHaveLength(0)
  })

  it('two passes merge into one unseen row (n = 2), with the latest rival', async () => {
    const passed = await petWith('Mid', 12)
    const first = await petWith('Player A', 4)
    const second = await petWith('Player B', 6)
    await score(first.deviceId, first.userId, 13)
    const one = await drop(passed)
    await score(second.deviceId, second.userId, 20)
    const two = await drop(passed)
    expect(two).toMatchObject({ rival_name: 'Player B', rival_score: 20, new_rank: 3, passed_count: 2, seen_at: null })
    expect(two.first_at).toEqual(one.first_at)
    expect(new Date(two.updated_at).getTime()).toBeGreaterThanOrEqual(new Date(one.updated_at).getTime())
  })

  it('a score that does not raise the best does nothing', async () => {
    const other = await petWith('Other', 8)
    const me = await petWith('Player A', 10)
    await clearDrops()
    await score(me.deviceId, me.userId, 7)
    await score(me.deviceId, me.userId, 10)
    await score(me.deviceId, me.userId, 10, '2020-01-01T00:00:00Z') // an earlier tie: same best
    expect(await drops(other)).toHaveLength(0)
    expect(await sql(`SELECT 1 FROM game_rank_drops WHERE game = $1`, [GAME])).toHaveLength(0)
  })

  it('changed or deleted scores (admin cleanup) never notify', async () => {
    const other = await petWith('Other', 8)
    const me = await petWith('Player A', 3)
    const [{ id }] = await sql(`SELECT id FROM flappy_bird_game WHERE pet_ref = $1::uuid`, [me.deviceId])
    await sql(`UPDATE flappy_bird_game SET score = 50 WHERE id = $1::uuid`, [id])
    expect(await drops(other)).toHaveLength(0)
  })

  it('the scorer gets nothing', async () => {
    await petWith('Other', 8)
    const me = await petWith('Player A', 3)
    await score(me.deviceId, me.userId, 9)
    await score(me.deviceId, me.userId, 20)
    expect(await drops(me)).toHaveLength(0)
  })

  it('only pets ranked 10 or better before the score (ties at 10th included)', async () => {
    const pets: Record<number, Pet[]> = {}
    for (const s of [20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 11, 10]) {
      ;(pets[s] ||= []).push(await petWith(`P${s}`, s))
    }
    const rival = await petWith('Player A', 5)
    await clearDrops()
    // Ranks before: 20..12 are 1..9, both 11s are 10, 10 is 12
    await score(rival.deviceId, rival.userId, 15)
    for (const s of [14, 13, 12]) expect(await drop(pets[s][0])).toMatchObject({ new_rank: 21 - s + 1 })
    for (const p of pets[11]) expect(await drop(p)).toMatchObject({ new_rank: 11 })
    expect(await drops(pets[10][0])).toHaveLength(0)
    // Tied with the new best: keeps its rank, not told
    expect(await drops(pets[15][0])).toHaveLength(0)
    for (const s of [20, 19, 18, 17, 16]) expect(await drops(pets[s][0])).toHaveLength(0)
  })

  it('a pet whose best is 0 gets nothing', async () => {
    const zero = await petWith('Zero', 0)
    const rival = await pet('Player A')
    await score(rival.deviceId, rival.userId, 3)
    expect(await drops(zero)).toHaveLength(0)
  })

  it('ties follow the rank number: every pet tied with the old best is told, one tied with the new best is not', async () => {
    const rival = await petWith('Player A', 5, '2026-06-01T00:00:00Z')
    const earlier = await petWith('Earlier', 5, '2026-05-01T00:00:00Z')
    const later = await petWith('Later', 5, '2026-07-01T00:00:00Z')
    const atNew = await petWith('AtNew', 9, '2026-05-01T00:00:00Z')
    await clearDrops()
    // Before: all three 5s share rank 2 (only AtNew is higher)
    for (const p of [earlier, later]) expect(await rank(p)).toBe(2)
    expect(await rank(atNew)).toBe(1)
    await score(rival.deviceId, rival.userId, 9)
    // Whoever reached 5 first, the rank number drops to 3, and the notice says so
    for (const p of [earlier, later]) {
      const after = await rank(p)
      expect(after).toBe(3)
      expect(await drop(p)).toMatchObject({ rival_name: 'Player A', rival_score: 9, new_rank: after })
    }
    // Tied with the new best: still rank 1, not told
    expect(await rank(atNew)).toBe(1)
    expect(await drops(atNew)).toHaveLength(0)
  })

  it('a pet no longer on the device list (removed) gets no row', async () => {
    const gone = await petWith('Gone', 6)
    await sql(`DELETE FROM devices WHERE id = $1::uuid`, [gone.deviceId])
    const rival = await pet('Player A')
    await score(rival.deviceId, rival.userId, 9)
    expect(await drops(gone)).toHaveLength(0)
  })

  it('rate limit: no new notice within 24 h of one being seen, then a fresh one', async () => {
    const passed = await petWith('Mid', 12)
    const a = await petWith('Player A', 4)
    const b = await petWith('Player B', 3)
    const c = await petWith('Player C', 2)
    await score(a.deviceId, a.userId, 13)
    await sql(`UPDATE game_rank_drops SET seen_at = now() - interval '23 hours' WHERE pet_key = $1::uuid`, [passed.deviceId])
    const seen = await drop(passed)
    await score(b.deviceId, b.userId, 14)
    // Dropped: the seen row is unchanged
    expect(await drop(passed)).toEqual(seen)

    await sql(`UPDATE game_rank_drops SET seen_at = now() - interval '25 hours' WHERE pet_key = $1::uuid`, [passed.deviceId])
    await score(c.deviceId, c.userId, 15)
    expect(await drop(passed)).toMatchObject({ rival_name: 'Player C', rival_score: 15, new_rank: 4, passed_count: 1, seen_at: null })
  })

  it('an unseen notice older than 3 days starts over instead of merging', async () => {
    const passed = await petWith('Mid', 12)
    const a = await petWith('Player A', 4)
    const b = await petWith('Player B', 3)
    await score(a.deviceId, a.userId, 13)
    await sql(
      `UPDATE game_rank_drops SET first_at = now() - interval '5 days', updated_at = now() - interval '4 days' WHERE pet_key = $1::uuid`,
      [passed.deviceId],
    )
    await score(b.deviceId, b.userId, 14)
    const row = await drop(passed)
    expect(row).toMatchObject({ rival_name: 'Player B', passed_count: 1, seen_at: null })
    expect(Date.now() - new Date(row.first_at).getTime()).toBeLessThan(60_000)
  })

  it('two scorers passing the same pets at once: no deadlock, both counted', async () => {
    const p1 = await petWith('P1', 10)
    const p2 = await petWith('P2', 11)
    const r1 = await petWith('Player A', 2)
    const r2 = await petWith('Player B', 1)
    await clearDrops()
    const a = await getPool().connect()
    const b = await getPool().connect()
    const ins = `INSERT INTO flappy_bird_game (device_id, user_id, score, game) VALUES ($1::uuid, $2::uuid, $3::int, '${GAME}')`
    try {
      await a.query('BEGIN')
      await b.query('BEGIN')
      await a.query(ins, [r1.deviceId, r1.userId, 20])
      // Waits on the rows a has written, in the same (pet_key) order
      const second = b.query(ins, [r2.deviceId, r2.userId, 30])
      await new Promise((r) => setTimeout(r, 300))
      await a.query('COMMIT')
      await second
      await b.query('COMMIT')
    } catch (e) {
      await a.query('ROLLBACK').catch(() => {})
      await b.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      a.release()
      b.release()
    }
    for (const p of [p1, p2]) expect(await drop(p)).toMatchObject({ rival_name: 'Player B', rival_score: 30, passed_count: 2 })
  })

  it('POST /api/device/game-score records the drop with the pet\'s name', async () => {
    const passed = await petWith('Mid', 12)
    const rival = await petWith('Player A', 4)
    const res = await SCORE(new NextRequest(`http://localhost:3000/api/device/game-score?deviceId=${rival.deviceId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ score: 15, game: GAME }),
    }))
    expect(res.status).toBe(200)
    expect(await drop(passed)).toMatchObject({ rival_name: 'Player A', rival_score: 15, new_rank: 2 })
  })
})

describe('rankDrop in GET /api/device/config', () => {
  it('sends the notice to the passed pet only, until it acks; the ack marks it seen', async () => {
    const passed = await petWith('Mid', 12)
    const rival = await petWith('Player A', 4)
    await score(rival.deviceId, rival.userId, 15)

    const cfg = await config(passed)
    expect(cfg.rankDrop).toEqual({ game: GAME, name: 'Player A', score: 15, rank: 2, n: 1, at: expect.any(String) })
    expect(cfg.rankDrop.at).toBe(new Date((await drop(passed)).updated_at).toISOString())
    // Not acked: sent again
    expect((await config(passed)).rankDrop).toEqual(cfg.rankDrop)
    // The scorer never sees it
    expect((await config(rival)).rankDrop).toBeUndefined()

    const acked = await config(passed, { 'X-RankDrop-Seen': cfg.rankDrop.at })
    expect(acked.rankDrop).toBeUndefined()
    expect((await drop(passed)).seen_at).not.toBeNull()
    expect((await config(passed)).rankDrop).toBeUndefined()
  })

  it('an ack for an older time leaves a newer notice', async () => {
    const passed = await petWith('Mid', 12)
    const rival = await petWith('Player A', 4)
    await score(rival.deviceId, rival.userId, 15)
    const old = new Date(Date.now() - 3600_000).toISOString()
    expect((await config(passed, { 'X-RankDrop-Seen': old })).rankDrop).toBeTruthy()
    expect((await drop(passed)).seen_at).toBeNull()
  })

  it('a pet cannot ack (or see) another pet\'s notice', async () => {
    const passed = await petWith('Mid', 12)
    const bystander = await petWith('Bystander', 1)
    const rival = await petWith('Player A', 4)
    await score(rival.deviceId, rival.userId, 15)
    const at = (await config(passed)).rankDrop.at
    expect((await config(bystander, { 'X-RankDrop-Seen': at })).rankDrop).toBeUndefined()
    expect((await drop(passed)).seen_at).toBeNull()
  })

  it('stops sending an unseen notice after 3 days', async () => {
    const passed = await petWith('Mid', 12)
    const rival = await petWith('Player A', 4)
    await score(rival.deviceId, rival.userId, 15)
    await sql(`UPDATE game_rank_drops SET updated_at = now() - interval '3 days 1 minute' WHERE pet_key = $1::uuid`, [passed.deviceId])
    expect((await config(passed)).rankDrop).toBeUndefined()
    await sql(`UPDATE game_rank_drops SET updated_at = now() - interval '2 days 23 hours' WHERE pet_key = $1::uuid`, [passed.deviceId])
    expect((await config(passed)).rankDrop).toBeTruthy()
  })
})

describe('game_rank_drops is server-only', () => {
  it('the browser keys can neither read nor write it, nor call the recorder', async () => {
    const passed = await petWith('Mid', 12)
    const rival = await petWith('Player A', 4)
    await score(rival.deviceId, rival.userId, 15)
    for (const client of [getAnonClient(), getAuthenticatedClient(passed.userId)]) {
      const { data } = await client.from('game_rank_drops' as any).select('*')
      expect(data ?? []).toEqual([])
      const { error: writeError } = await client
        .from('game_rank_drops' as any)
        .update({ seen_at: new Date().toISOString() })
        .eq('pet_key', passed.deviceId)
      expect(writeError).not.toBeNull()
      const { error: rpcError } = await client.rpc('_game_rank_drops_record' as any, {
        p_game: GAME, p_scorer: rival.deviceId, p_old: 0, p_new: 99, p_rival_name: 'x',
      })
      expect(rpcError).not.toBeNull()
    }
    expect((await drop(passed)).seen_at).toBeNull()
    const privs = await sql(
      `SELECT grantee, privilege_type FROM information_schema.role_table_grants
        WHERE table_name = 'game_rank_drops' AND grantee IN ('anon', 'authenticated', 'PUBLIC')`,
    )
    expect(privs).toEqual([])
  })
})
