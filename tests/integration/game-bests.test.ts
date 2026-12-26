/**
 * Per-pet bests (migration 20261226010000_game_pet_bests): the
 * game_pet_bests table kept by triggers, the device_game_bests function, and
 * the `bests` block in GET /api/device/config and POST /api/device/game-score.
 *
 * Uses the pong board, which the seed leaves empty, and clears it before each
 * test so the ladders are exact.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET as CONFIG } from '@/app/api/device/config/route'
import { POST as SCORE } from '@/app/api/device/game-score/route'
import { seedUser, seedDevice } from './helpers/test-isolation'
import { getAnonClient, getServiceClient } from './helpers/db-client'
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
  const rows = await sql(
    `INSERT INTO flappy_bird_game (device_id, user_id, score, game, created_at)
     VALUES ($1::uuid, $2::uuid, $3::int, $4, COALESCE($5::timestamptz, now()))
     RETURNING id`,
    [deviceId, userId, value, GAME, createdAt ?? null],
  )
  return rows[0].id as string
}

/** A pet with its owner */
async function pet(name: string) {
  const { id: userId } = await seedUser()
  const { id: deviceId } = await seedDevice(userId, { status: 'paired', petName: name })
  return { userId, deviceId }
}

/** A pet with one best score */
async function petWith(name: string, value: number, createdAt?: string) {
  const p = await pet(name)
  await score(p.deviceId, p.userId, value, createdAt)
  return p
}

async function bests(deviceId: string, game: string | null = GAME) {
  const { data, error } = await getServiceClient().rpc('device_game_bests' as any, { p_device: deviceId, p_game: game })
  expect(error).toBeNull()
  return data as Record<string, any>
}

async function stored(deviceId: string) {
  return sql(`SELECT score, achieved_at FROM game_pet_bests WHERE game = $1 AND pet_key = $2::uuid`, [GAME, deviceId])
}

beforeEach(async () => {
  await sql(`DELETE FROM flappy_bird_game WHERE game = $1`, [GAME])
})

describe('game_pet_bests triggers', () => {
  it('keeps one row per pet with its best score', async () => {
    const p = await pet('Ace')
    await score(p.deviceId, p.userId, 5)
    await score(p.deviceId, p.userId, 9)
    await score(p.deviceId, p.userId, 3)
    const rows = await stored(p.deviceId)
    expect(rows).toHaveLength(1)
    expect(rows[0].score).toBe(9)
  })

  it('keeps the earlier of two equal bests', async () => {
    const p = await pet('Ace')
    await score(p.deviceId, p.userId, 7, '2026-01-02T00:00:00Z')
    await score(p.deviceId, p.userId, 7, '2026-01-01T00:00:00Z')
    await score(p.deviceId, p.userId, 7, '2026-01-03T00:00:00Z')
    expect(new Date((await stored(p.deviceId))[0].achieved_at).toISOString()).toBe('2026-01-01T00:00:00.000Z')
  })

  it('falls back to the next best when the best score is deleted, and drops the pet with none left', async () => {
    const p = await pet('Ace')
    const low = await score(p.deviceId, p.userId, 4)
    const high = await score(p.deviceId, p.userId, 11)
    await sql(`DELETE FROM flappy_bird_game WHERE id = $1::uuid`, [high])
    expect((await stored(p.deviceId))[0].score).toBe(4)
    await sql(`DELETE FROM flappy_bird_game WHERE id = $1::uuid`, [low])
    expect(await stored(p.deviceId)).toHaveLength(0)
  })

  it('follows a changed score', async () => {
    const p = await pet('Ace')
    const id = await score(p.deviceId, p.userId, 10)
    await score(p.deviceId, p.userId, 6)
    await sql(`UPDATE flappy_bird_game SET score = 2 WHERE id = $1::uuid`, [id])
    expect((await stored(p.deviceId))[0].score).toBe(6)
  })

  it('moves a best when a score moves to another pet or game', async () => {
    const a = await pet('From')
    const b = await petWith('To', 2)
    await score(a.deviceId, a.userId, 3)
    const id = await score(a.deviceId, a.userId, 12)
    await sql(`UPDATE flappy_bird_game SET pet_ref = $2::uuid WHERE id = $1::uuid`, [id, b.deviceId])
    expect((await stored(a.deviceId))[0].score).toBe(3)
    expect((await stored(b.deviceId))[0].score).toBe(12)
    await sql(`UPDATE flappy_bird_game SET game = 'satcatcher' WHERE id = $1::uuid`, [id])
    expect((await stored(b.deviceId))[0].score).toBe(2)
    const moved = await sql(`SELECT score FROM game_pet_bests WHERE game = 'satcatcher' AND pet_key = $1::uuid`, [b.deviceId])
    expect(moved[0].score).toBe(12)
    await sql(`DELETE FROM flappy_bird_game WHERE id = $1::uuid`, [id])
  })

  it('keeps a removed pet on the board under its pet_ref', async () => {
    const p = await petWith('Gone', 8)
    await sql(`DELETE FROM devices WHERE id = $1::uuid`, [p.deviceId])
    const rows = await stored(p.deviceId)
    expect(rows).toHaveLength(1)
    expect(rows[0].score).toBe(8)
    const me = await pet('Me')
    expect((await bests(me.deviceId))[GAME].ladder).toEqual([{ score: 8, name: 'Gone' }])
  })

  describe('concurrent writes to one pet (two connections)', () => {
    // Two transactions on separate connections: a delete that refreshes the
    // pet's best and an insert of a new best. Whichever runs first, the new
    // best must survive both commits.
    async function race(first: 'delete' | 'insert') {
      const p = await pet('Racer')
      await score(p.deviceId, p.userId, 4)
      const top = await score(p.deviceId, p.userId, 9)
      const a = await getPool().connect()
      const b = await getPool().connect()
      const del = `DELETE FROM flappy_bird_game WHERE id = $1::uuid`
      const ins = `INSERT INTO flappy_bird_game (device_id, user_id, score, game) VALUES ($1::uuid, $2::uuid, 20, '${GAME}')`
      try {
        await a.query('BEGIN')
        await b.query('BEGIN')
        let second: Promise<unknown>
        if (first === 'delete') {
          await a.query(del, [top])
          second = b.query(ins, [p.deviceId, p.userId])
        } else {
          await b.query(ins, [p.deviceId, p.userId])
          second = a.query(del, [top])
        }
        // Let the second statement reach the lock, then commit the first
        await new Promise((r) => setTimeout(r, 300))
        await (first === 'delete' ? a : b).query('COMMIT')
        await second
        await (first === 'delete' ? b : a).query('COMMIT')
      } catch (e) {
        await a.query('ROLLBACK').catch(() => {})
        await b.query('ROLLBACK').catch(() => {})
        throw e
      } finally {
        a.release()
        b.release()
      }
      expect((await stored(p.deviceId))[0].score).toBe(20)
    }

    it('delete first, then a new best', () => race('delete'))
    it('new best first, then a delete', () => race('insert'))
  })

  it('backfill query is idempotent (rebuilds the same rows)', async () => {
    const a = await petWith('Ace', 5)
    await score(a.deviceId, a.userId, 9)
    const before = await sql(`SELECT game, pet_key, score, achieved_at FROM game_pet_bests WHERE game = $1 ORDER BY pet_key`, [GAME])
    for (let i = 0; i < 2; i++) {
      await sql(`
        INSERT INTO game_pet_bests (game, pet_key, score, achieved_at, pet_name)
        SELECT DISTINCT ON (s.game, COALESCE(s.pet_ref, s.id))
               s.game, COALESCE(s.pet_ref, s.id), s.score, s.created_at, s.pet_name
          FROM flappy_bird_game s
         ORDER BY s.game, COALESCE(s.pet_ref, s.id), s.score DESC, s.created_at ASC
        ON CONFLICT (game, pet_key) DO UPDATE
          SET score = EXCLUDED.score, achieved_at = EXCLUDED.achieved_at, pet_name = EXCLUDED.pet_name`)
    }
    const after = await sql(`SELECT game, pet_key, score, achieved_at FROM game_pet_bests WHERE game = $1 ORDER BY pet_key`, [GAME])
    expect(after).toEqual(before)
  })
})

describe('device_game_bests', () => {
  it('gives pb, rank and the next pets above, closest first', async () => {
    await petWith('Top', 30)
    await petWith('Third', 18)
    await petWith('Second', 25)
    await petWith('Fourth', 14)
    const me = await petWith('Me', 10)
    // A second, lower score doesn't count; the pet's best does
    await score(me.deviceId, me.userId, 3)
    expect((await bests(me.deviceId))[GAME]).toEqual({
      pb: 10,
      rank: 5,
      ladder: [
        { score: 14, name: 'Fourth' },
        { score: 18, name: 'Third' },
        { score: 25, name: 'Second' },
      ],
    })
  })

  it('counts one entry per pet: many scores from one pet are one rung', async () => {
    const big = await petWith('Big', 20)
    for (const s of [12, 13, 14, 15]) await score(big.deviceId, big.userId, s)
    const me = await petWith('Me', 11)
    expect((await bests(me.deviceId))[GAME]).toEqual({ pb: 11, rank: 2, ladder: [{ score: 20, name: 'Big' }] })
  })

  it('adds the top-5 cutoff when it is beyond the next three', async () => {
    for (const [n, s] of [['A', 50], ['B', 40], ['C', 30], ['D', 20], ['E', 15], ['F', 12], ['G', 11], ['H', 10]] as const) {
      await petWith(n, s)
    }
    const me = await petWith('Me', 5)
    expect((await bests(me.deviceId))[GAME]).toEqual({
      pb: 5,
      rank: 9,
      ladder: [
        { score: 10, name: 'H' },
        { score: 11, name: 'G' },
        { score: 12, name: 'F' },
        { score: 15, name: 'E' },
      ],
    })
  })

  it('lists a tied score once, under the pet the board shows first', async () => {
    await petWith('Early', 12, '2026-01-01T00:00:00Z')
    await petWith('Late', 12, '2026-02-01T00:00:00Z')
    await petWith('Higher', 15)
    const me = await petWith('Me', 9)
    const b = (await bests(me.deviceId))[GAME]
    expect(b.rank).toBe(4)
    expect(b.ladder).toEqual([
      { score: 12, name: 'Early' },
      { score: 15, name: 'Higher' },
    ])
  })

  it('a pet at the top has rank 1 and an empty ladder; a pet tied at the top too', async () => {
    const top = await petWith('Top', 40)
    const tied = await petWith('Tied', 40)
    await petWith('Low', 5)
    expect((await bests(top.deviceId))[GAME]).toEqual({ pb: 40, rank: 1, ladder: [] })
    expect((await bests(tied.deviceId))[GAME]).toEqual({ pb: 40, rank: 1, ladder: [] })
  })

  it('without a best: pb and rank null, ladder the lowest of the top 5', async () => {
    for (const [n, s] of [['A', 50], ['B', 40], ['C', 30], ['D', 20], ['E', 15], ['F', 2]] as const) {
      await petWith(n, s)
    }
    const me = await pet('New')
    expect((await bests(me.deviceId))[GAME]).toEqual({
      pb: null,
      rank: null,
      ladder: [
        { score: 15, name: 'E' },
        { score: 20, name: 'D' },
        { score: 30, name: 'C' },
      ],
    })
  })

  it('a score of 0 is not a best and not a rung', async () => {
    await petWith('Zero', 0)
    const me = await petWith('Me', 0)
    expect((await bests(me.deviceId))[GAME]).toEqual({ pb: null, rank: null, ladder: [] })
  })

  it('an empty board for the asked game', async () => {
    const me = await pet('Me')
    expect(await bests(me.deviceId)).toEqual({ [GAME]: { pb: null, rank: null, ladder: [] } })
  })

  it('without a game: every game with a board, this pet\'s pb in each', async () => {
    const me = await petWith('Me', 7)
    const all = await bests(me.deviceId, null)
    expect(all[GAME]).toEqual({ pb: 7, rank: 1, ladder: [] })
    // The seed's Flappy board is there too, without a best for this pet
    expect(all.flappy.pb).toBeNull()
    expect(all.flappy.ladder.length).toBeGreaterThan(0)
  })

  it('shows other pets only by name and score', async () => {
    await petWith('Other', 22)
    const me = await petWith('Me', 3)
    const entry = (await bests(me.deviceId))[GAME]
    expect(Object.keys(entry).sort()).toEqual(['ladder', 'pb', 'rank'])
    for (const rung of entry.ladder) expect(Object.keys(rung).sort()).toEqual(['name', 'score'])
    expect(JSON.stringify(entry)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/)
  })

  it('is server-only: the browser keys can neither call it nor read the table', async () => {
    const me = await petWith('Me', 3)
    const anon = getAnonClient()
    const { error: rpcError } = await anon.rpc('device_game_bests' as any, { p_device: me.deviceId, p_game: GAME })
    expect(rpcError).not.toBeNull()
    const { data: rows } = await anon.from('game_pet_bests' as any).select('*')
    expect(rows ?? []).toEqual([])
  })
})

describe('bests in the device endpoints', () => {
  it('GET /api/device/config includes bests for the pet', async () => {
    await petWith('Rival', 12)
    const me = await petWith('Me', 8)
    const res = await CONFIG(new NextRequest(`http://localhost:3000/api/device/config?deviceId=${me.deviceId}`))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.config.bests[GAME]).toEqual({ pb: 8, rank: 2, ladder: [{ score: 12, name: 'Rival' }] })
  })

  it('GET /api/device/config without a known paired pet gives no bests', async () => {
    const none = await CONFIG(new NextRequest('http://localhost:3000/api/device/config'))
    expect(none.status).toBe(400)
    expect(JSON.stringify(await none.json())).not.toContain('bests')

    const unknown = await CONFIG(new NextRequest(`http://localhost:3000/api/device/config?deviceId=${crypto.randomUUID()}`))
    expect(unknown.status).toBe(404)
    expect(JSON.stringify(await unknown.json())).not.toContain('bests')

    const { id: userId } = await seedUser()
    const { id: unpaired } = await seedDevice(userId, { status: 'disconnected' })
    const res = await CONFIG(new NextRequest(`http://localhost:3000/api/device/config?deviceId=${unpaired}`))
    expect(res.status).not.toBe(200)
    expect(JSON.stringify(await res.json())).not.toContain('bests')
  })

  it('POST /api/device/game-score returns that game\'s bests after the new score', async () => {
    await petWith('Rival', 12)
    await petWith('Far', 20)
    const me = await petWith('Me', 4)
    const res = await SCORE(new NextRequest(`http://localhost:3000/api/device/game-score?deviceId=${me.deviceId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ score: 15, game: GAME }),
    }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.isPersonalBest).toBe(true)
    expect(body.bests).toEqual({ pb: 15, rank: 2, ladder: [{ score: 20, name: 'Far' }] })
  })

  it('POST /api/device/game-score for an unknown pet gives no bests', async () => {
    const res = await SCORE(new NextRequest(`http://localhost:3000/api/device/game-score?deviceId=${crypto.randomUUID()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ score: 15, game: GAME }),
    }))
    expect(res.status).toBe(404)
    expect(JSON.stringify(await res.json())).not.toContain('bests')
  })
})
