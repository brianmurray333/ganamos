/**
 * Integration tests for GET /api/leaderboard against the real local database.
 *
 * History: this file used to be describe.skip'd. It seeded many devices for one user
 * (the schema now has UNIQUE(devices.user_id), one device per user), ran its own copy
 * of the leaderboard SQL instead of the route, tested a NULL pet_name (pet_name is now
 * NOT NULL), ended the shared pg pool in afterAll, and fetched http://localhost:3000
 * (needs a running dev server). It now seeds one user + device per score and calls the
 * route handler directly. Seeded rows are cleaned up by tests/setup-db.ts.
 */
import { describe, it, expect } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from '@/app/api/leaderboard/route'
import { queryDB } from '../setup-db'
import { seedUser, seedDevice } from './helpers/test-isolation'

// Seeded scores sit far above anything other tests insert, so they are the global top 20
const BASE = 1_000_000_000

async function seedPlayer(petName: string, score: number, createdAt?: Date) {
  const user = await seedUser({ name: `Leaderboard ${petName}` })
  const device = await seedDevice(user.id, { petName })
  await queryDB(
    `INSERT INTO flappy_bird_game (device_id, user_id, score, created_at)
     VALUES ($1::uuid, $2::uuid, $3::int, $4::timestamptz)`,
    [device.id, user.id, score, (createdAt ?? new Date()).toISOString()]
  )
  return { userId: user.id, deviceId: device.id }
}

async function getLeaderboard() {
  const response = await GET(new NextRequest('http://localhost:3000/api/leaderboard'))
  return { response, data: await response.json() }
}

describe('GET /api/leaderboard - Integration Tests', () => {
  it('returns the top scores ordered by score DESC with ranks and pet names', async () => {
    const scores = [5, 1, 4, 2, 3]
    for (const s of scores) await seedPlayer(`Pet-${s}`, BASE + s)

    const { response, data } = await getLeaderboard()

    expect(response.status).toBe(200)
    expect(data.success).toBe(true)
    expect(response.headers.get('Cache-Control')).toBe('public, s-maxage=30, stale-while-revalidate=30')

    const top = data.leaderboard.slice(0, 5)
    expect(top.map((e: any) => e.score)).toEqual([5, 4, 3, 2, 1].map(s => BASE + s))
    expect(top.map((e: any) => e.petName)).toEqual(['Pet-5', 'Pet-4', 'Pet-3', 'Pet-2', 'Pet-1'])
    expect(top.map((e: any) => e.rank)).toEqual([1, 2, 3, 4, 5])
    top.forEach((e: any) => expect(typeof e.createdAt).toBe('string'))
  })

  it('breaks ties by earliest created_at first', async () => {
    const t0 = Date.now() - 60_000
    await seedPlayer('Tied-Late', BASE + 50, new Date(t0 + 2000))
    await seedPlayer('Tied-Early', BASE + 50, new Date(t0))
    await seedPlayer('Tied-Middle', BASE + 50, new Date(t0 + 1000))

    const { data } = await getLeaderboard()

    expect(data.leaderboard.slice(0, 3).map((e: any) => e.petName)).toEqual([
      'Tied-Early',
      'Tied-Middle',
      'Tied-Late',
    ])
  })

  it('returns at most 20 entries while totalEntries counts every score', async () => {
    for (let i = 0; i < 25; i++) await seedPlayer(`Many-${i}`, BASE + i)

    const { data } = await getLeaderboard()
    const { rows } = await queryDB('SELECT COUNT(*)::int AS n FROM flappy_bird_game')

    expect(data.leaderboard).toHaveLength(20)
    expect(data.leaderboard[0].score).toBe(BASE + 24)
    expect(data.leaderboard[19].score).toBe(BASE + 5)
    expect(data.totalEntries).toBe(rows[0].n)
    expect(data.totalEntries).toBeGreaterThanOrEqual(25)
  })
})

describe('GET /api/leaderboard?game=&best=1 (satoshipet.com leaderboard)', () => {
  async function seedScores(petName: string, game: string, scores: number[]) {
    const user = await seedUser({ name: `LB ${petName}` })
    const device = await seedDevice(user.id, { petName })
    for (const score of scores) {
      await queryDB(
        `INSERT INTO flappy_bird_game (device_id, user_id, score, game) VALUES ($1::uuid, $2::uuid, $3::int, $4)`,
        [device.id, user.id, score, game]
      )
    }
  }
  const get = async (q: string) => {
    const res = await GET(new NextRequest(`http://localhost:3000/api/leaderboard${q}`))
    return { status: res.status, data: await res.json() }
  }

  it('returns only the asked game, with each pet once at its best score', async () => {
    await seedScores('Catcher-A', 'satcatcher', [BASE + 3, BASE + 9, BASE + 5])
    await seedScores('Catcher-B', 'satcatcher', [BASE + 7])
    await seedScores('Flapper', 'flappy', [BASE + 100])

    const { status, data } = await get('?game=satcatcher&best=1')
    expect(status).toBe(200)
    const top = data.leaderboard.slice(0, 2)
    expect(top.map((e: any) => [e.petName, e.score])).toEqual([['Catcher-A', BASE + 9], ['Catcher-B', BASE + 7]])
    expect(data.leaderboard.some((e: any) => e.petName === 'Flapper')).toBe(false)
    expect(data.leaderboard.filter((e: any) => e.petName === 'Catcher-A')).toHaveLength(1)
    expect(data.leaderboard.length).toBeLessThanOrEqual(10)
  })

  it('keeps Pong and Sat Fighter scores on their own boards', async () => {
    await seedScores('Ponger', 'pong', [BASE + 4, BASE + 6])
    await seedScores('Fighter', 'satfighter', [BASE + 2])

    const pong = await get('?game=pong&best=1')
    expect(pong.status).toBe(200)
    expect(pong.data.leaderboard[0]).toMatchObject({ petName: 'Ponger', score: BASE + 6 })
    expect(pong.data.leaderboard.some((e: any) => e.petName === 'Fighter')).toBe(false)

    const fight = await get('?game=satfighter&best=1')
    expect(fight.status).toBe(200)
    expect(fight.data.leaderboard[0]).toMatchObject({ petName: 'Fighter', score: BASE + 2 })
  })

  it('refuses an unknown game', async () => {
    expect((await get('?game=chess')).status).toBe(400)
  })
})

describe('GET /api/leaderboard?best=1 with one pet hogging the top', () => {
  it('still lists other pets when one pet has more than a page of top attempts', async () => {
    const hog = await seedUser({ name: 'LB Hog' })
    const hogDevice = await seedDevice(hog.id, { petName: 'Hog' })
    await queryDB(
      `INSERT INTO flappy_bird_game (device_id, user_id, score, game)
       SELECT $1::uuid, $2::uuid, $3::int + g, 'pickleball' FROM generate_series(1, 600) g`,
      [hogDevice.id, hog.id, BASE + 1000]
    )
    const other = await seedUser({ name: 'LB Other' })
    const otherDevice = await seedDevice(other.id, { petName: 'Other' })
    await queryDB(
      `INSERT INTO flappy_bird_game (device_id, user_id, score, game) VALUES ($1::uuid, $2::uuid, $3::int, 'pickleball')`,
      [otherDevice.id, other.id, BASE + 10]
    )
    const res = await GET(new NextRequest('http://localhost:3000/api/leaderboard?game=pickleball&best=1'))
    const names = (await res.json()).leaderboard.map((e: any) => e.petName)
    expect(names[0]).toBe('Hog')
    expect(names).toContain('Other')
    expect(names.filter((n: string) => n === 'Hog')).toHaveLength(1)
  })
})

describe('A removed pet keeps its scores', () => {
  it('stays on the board under the name and kind it had', async () => {
    const user = await seedUser({ name: 'LB Removed' })
    const device = await seedDevice(user.id, { petName: 'Gone-Owl', petType: 'owl' })
    await queryDB(
      `INSERT INTO flappy_bird_game (device_id, user_id, score, game) VALUES ($1::uuid, $2::uuid, $3::int, 'satcatcher')`,
      [device.id, user.id, BASE + 777]
    )
    // The trigger copied the pet's name and kind onto the score
    const { rows: before } = await queryDB('SELECT pet_name, pet_type FROM flappy_bird_game WHERE device_id = $1', [device.id])
    expect(before).toEqual([{ pet_name: 'Gone-Owl', pet_type: 'owl' }])

    await queryDB('DELETE FROM devices WHERE id = $1', [device.id])
    const { rows: after } = await queryDB('SELECT device_id, score FROM flappy_bird_game WHERE user_id = $1', [user.id])
    expect(after).toEqual([{ device_id: null, score: BASE + 777 }])

    const res = await GET(new NextRequest('http://localhost:3000/api/leaderboard?game=satcatcher&best=1'))
    const top = (await res.json()).leaderboard[0]
    expect(top).toMatchObject({ petName: 'Gone-Owl', petType: 'owl', score: BASE + 777 })
  })

  it('two removed pets stay two entries with best=1', async () => {
    for (const [name, score] of [['Gone-A', 901], ['Gone-B', 902]] as const) {
      const u = await seedUser({ name: `LB ${name}` })
      const d = await seedDevice(u.id, { petName: name })
      await queryDB(
        `INSERT INTO flappy_bird_game (device_id, user_id, score, game) VALUES ($1::uuid, $2::uuid, $3::int, 'satcatcher')`,
        [d.id, u.id, BASE + score]
      )
      await queryDB('DELETE FROM devices WHERE id = $1', [d.id])
    }
    const res = await GET(new NextRequest('http://localhost:3000/api/leaderboard?game=satcatcher&best=1'))
    const names = (await res.json()).leaderboard.map((e: any) => e.petName)
    expect(names).toEqual(expect.arrayContaining(['Gone-A', 'Gone-B']))
  })

  it('a removed pet with many attempts is still one entry with best=1', async () => {
    const u = await seedUser({ name: 'LB Gone-Many' })
    const d = await seedDevice(u.id, { petName: 'Gone-Many' })
    await queryDB(
      `INSERT INTO flappy_bird_game (device_id, user_id, score, game)
       SELECT $1::uuid, $2::uuid, $3::int + g, 'satcatcher' FROM generate_series(1, 12) g`,
      [d.id, u.id, BASE + 5000]
    )
    await queryDB('DELETE FROM devices WHERE id = $1', [d.id])
    const res = await GET(new NextRequest('http://localhost:3000/api/leaderboard?game=satcatcher&best=1'))
    const names = (await res.json()).leaderboard.map((e: any) => e.petName)
    expect(names.filter((n: string) => n === 'Gone-Many')).toHaveLength(1)
  })

  it('a score without a pet is refused', async () => {
    const u = await seedUser({ name: 'LB No-Pet' })
    await expect(
      queryDB(`INSERT INTO flappy_bird_game (device_id, user_id, score, game, pet_name) VALUES (NULL, $1::uuid, 99, 'flappy', 'Fake')`, [u.id])
    ).rejects.toThrow()
  })

  it('the public and signed-in roles cannot write scores', async () => {
    const { rows } = await queryDB(
      `SELECT has_table_privilege('anon', 'public.flappy_bird_game', 'INSERT') AS anon_ins,
              has_table_privilege('authenticated', 'public.flappy_bird_game', 'INSERT') AS auth_ins,
              has_table_privilege('anon', 'public.flappy_bird_game', 'SELECT') AS anon_sel`
    )
    expect(rows[0]).toEqual({ anon_ins: false, auth_ins: false, anon_sel: true })
  })

  it('a caller-supplied name is ignored: the pet\'s real name is stored', async () => {
    const u = await seedUser({ name: 'LB Spoof' })
    const d = await seedDevice(u.id, { petName: 'Real-Name', petType: 'cat' })
    await queryDB(
      `INSERT INTO flappy_bird_game (device_id, user_id, score, game, pet_name, pet_type) VALUES ($1::uuid, $2::uuid, 5, 'flappy', 'Fake', 'dragon')`,
      [d.id, u.id]
    )
    const { rows } = await queryDB('SELECT pet_name, pet_type FROM flappy_bird_game WHERE device_id = $1', [d.id])
    expect(rows).toEqual([{ pet_name: 'Real-Name', pet_type: 'cat' }])
  })
})
