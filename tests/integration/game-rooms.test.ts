/**
 * Game rooms with bets, against a real database: NextRequest -> route -> SQL.
 * Every test checks where the sats are, not just the response.
 */
import { describe, it, expect } from 'vitest'
import { NextRequest } from 'next/server'
import { randomBytes } from 'crypto'
import { GET as listGET, POST as createPOST } from '@/app/api/game/rooms/route'
import { GET as stateGET, POST as roomPOST } from '@/app/api/game/rooms/[roomId]/route'
import { GET as configGET } from '@/app/api/device/config/route'
import { hashGameSecret } from '@/lib/game-rooms'
import { seedUser, seedDevice, seedConnectedAccount, queryDB, queryOne } from './helpers/test-isolation'

type Player = { userId: string; deviceId: string; secret: string; petName: string }

const MAC = (n: number) => `AA:BB:CC:DD:EE:${n.toString(16).padStart(2, '0').toUpperCase()}`

async function seedPlayer(opts: { balance?: number; petName?: string } = {}): Promise<Player> {
  const user = await seedUser({ balance: opts.balance ?? 1000 })
  const petName = opts.petName ?? `Pet${user.id.slice(0, 4)}`
  const device = await seedDevice(user.id, { petName })
  const secret = randomBytes(32).toString('hex')
  await queryDB(`UPDATE devices SET game_secret_hash = $1 WHERE id = $2`, [hashGameSecret(secret), device.id])
  return { userId: user.id, deviceId: device.id, secret, petName }
}

/** Two users who can see each other's rooms: parent and child. */
async function family(n: number, balance = 1000): Promise<Player[]> {
  const players: Player[] = []
  for (let i = 0; i < n; i++) players.push(await seedPlayer({ balance, petName: `Pet${i}` }))
  for (let i = 1; i < n; i++) await seedConnectedAccount(players[0].userId, players[i].userId)
  return players
}

function headers(p: Player, secret = p.secret) {
  return { 'Content-Type': 'application/json', 'X-Device-Id': p.deviceId, 'X-Device-Secret': secret }
}

async function create(p: Player, game: string, bet: number, extra: Record<string, unknown> = {}) {
  const res = await createPOST(new NextRequest('http://localhost/api/game/rooms', {
    method: 'POST', headers: headers(p), body: JSON.stringify({ game, bet, mac: MAC(1), ...extra }),
  }))
  return { status: res.status, body: await res.json() }
}

async function act(p: Player, roomId: string, action: string, extra: Record<string, unknown> = {}) {
  const res = await roomPOST(
    new NextRequest(`http://localhost/api/game/rooms/${roomId}`, {
      method: 'POST', headers: headers(p), body: JSON.stringify({ action, mac: MAC(2), ...extra }),
    }),
    { params: Promise.resolve({ roomId }) }
  )
  return { status: res.status, body: await res.json() }
}

async function state(p: Player, roomId: string) {
  const res = await stateGET(new NextRequest(`http://localhost/api/game/rooms/${roomId}`, { headers: headers(p) }), {
    params: Promise.resolve({ roomId }),
  })
  return { status: res.status, body: await res.json() }
}

async function list(p: Player, game?: string) {
  const res = await listGET(new NextRequest(`http://localhost/api/game/rooms${game ? `?game=${game}` : ''}`, { headers: headers(p) }))
  return { status: res.status, body: await res.json() }
}

async function balance(userId: string): Promise<number> {
  const row = await queryOne<{ balance: number }>(`SELECT balance FROM profiles WHERE id = $1`, [userId])
  return row.balance
}

async function totalBalance(players: Player[]): Promise<number> {
  let t = 0
  for (const p of players) t += await balance(p.userId)
  return t
}

/** Pretend time has passed for a room. */
async function age(roomId: string, column: string, interval: string) {
  await queryDB(`UPDATE game_rooms SET ${column} = now() - interval '${interval}' WHERE id = $1`, [roomId])
}

describe('game rooms: authentication', () => {
  it('refuses a missing or wrong secret, and the device id alone', async () => {
    const [a] = await family(1)
    const noSecret = await createPOST(new NextRequest('http://localhost/api/game/rooms', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Id': a.deviceId }, body: JSON.stringify({ game: 'flappy', bet: 10 }),
    }))
    expect(noSecret.status).toBe(401)
    const wrong = await createPOST(new NextRequest('http://localhost/api/game/rooms', {
      method: 'POST', headers: headers(a, randomBytes(32).toString('hex')), body: JSON.stringify({ game: 'flappy', bet: 10 }),
    }))
    expect(wrong.status).toBe(401)
    expect(await balance(a.userId)).toBe(1000)
  })

  it('only a pet its owner just linked can set a secret; anyone else holding the id cannot', async () => {
    const user = await seedUser()
    const device = await seedDevice(user.id, { pairingCode: 'ABC234' })
    const fetchConfig = async (h: Record<string, string>) => {
      const res = await configGET(new NextRequest('http://localhost/api/device/config', { headers: h }))
      return (await res.json()).config
    }
    const mine = randomBytes(32).toString('hex')
    const thief = randomBytes(32).toString('hex')

    // Old firmware doesn't claim: nothing stored. Having used its id, the
    // pet's code no longer works alone, but stays good for linking with it
    expect((await fetchConfig({ 'X-Device-Id': device.id })).gameSecretAccepted).toBeUndefined()
    expect((await queryOne<{ pairing_code: string }>(`SELECT pairing_code FROM devices WHERE id = $1`, [device.id])).pairing_code).toMatch(/^LINK-/)
    // The device id alone can't set the first secret
    expect((await fetchConfig({ 'X-Device-Id': device.id, 'X-Game-Secret-Claim': thief })).gameSecretAccepted).toBe(false)
    // Nor can a wrong pairing code
    expect((await fetchConfig({ 'X-Device-Id': device.id, 'X-Pairing-Code': 'ZZZ999', 'X-Game-Secret-Claim': thief })).gameSecretAccepted).toBe(false)

    // The pet with the code its owner just entered can
    expect((await fetchConfig({ 'X-Device-Id': device.id, 'X-Pairing-Code': 'ABC234', 'X-Game-Secret-Claim': mine })).gameSecretAccepted).toBe(true)
    const row = await queryOne<{ game_secret_hash: string; pairing_code: string }>(`SELECT game_secret_hash, pairing_code FROM devices WHERE id = $1`, [device.id])
    expect(row.game_secret_hash).toBe(hashGameSecret(mine))
    // ...and the code is used up
    expect(row.pairing_code).toMatch(/^USED-/)

    // A retry of the same claim (lost response) is fine, even with the old code
    expect((await fetchConfig({ 'X-Device-Id': device.id, 'X-Pairing-Code': 'ABC234', 'X-Game-Secret-Claim': mine })).gameSecretAccepted).toBe(true)
    // A different secret is refused, even with the old code
    expect((await fetchConfig({ 'X-Device-Id': device.id, 'X-Pairing-Code': 'ABC234', 'X-Game-Secret-Claim': thief })).gameSecretAccepted).toBe(false)
    expect((await queryOne<{ game_secret_hash: string }>(`SELECT game_secret_hash FROM devices WHERE id = $1`, [device.id])).game_secret_hash).toBe(hashGameSecret(mine))
    // The config response never carries a secret
    expect(JSON.stringify(await fetchConfig({ 'X-Device-Id': device.id }))).not.toContain(mine)

    // The owner linking the pet again (a new code from the app) replaces it
    const fresh = randomBytes(32).toString('hex')
    await queryDB(`UPDATE devices SET pairing_code = 'NEW567' WHERE id = $1`, [device.id])
    expect((await fetchConfig({ 'X-Device-Id': device.id, 'X-Pairing-Code': 'NEW567', 'X-Game-Secret-Claim': fresh })).gameSecretAccepted).toBe(true)
    expect((await queryOne<{ game_secret_hash: string }>(`SELECT game_secret_hash FROM devices WHERE id = $1`, [device.id])).game_secret_hash).toBe(hashGameSecret(fresh))
  })
})

describe('game rooms: who can join', () => {
  it('family and shared groups see a room; strangers do not, and cannot join by id', async () => {
    const [host, kid] = await family(2)
    const stranger = await seedPlayer()
    const groupie = await seedPlayer()
    const groupId = crypto.randomUUID()
    await queryDB(`INSERT INTO groups (id, name, created_by, group_code, invite_code) VALUES ($1, 'G', $2, $3, $4)`, [groupId, host.userId, groupId.slice(0, 8), groupId.slice(-8)])
    await queryDB(
      `INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'admin', 'approved'), ($1, $3, 'member', 'approved')`,
      [groupId, host.userId, groupie.userId]
    )

    const room = (await create(host, 'flappy', 10)).body.room
    expect((await list(kid, 'flappy')).body.rooms.map((r: any) => r.roomId)).toContain(room.roomId)
    expect((await list(groupie)).body.rooms.map((r: any) => r.roomId)).toContain(room.roomId)
    expect((await list(stranger)).body.rooms.map((r: any) => r.roomId)).not.toContain(room.roomId)

    const sneak = await act(stranger, room.roomId, 'join')
    expect(sneak.status).toBe(404)
    expect(await balance(stranger.userId)).toBe(1000)
    expect((await state(stranger, room.roomId)).status).toBe(404)
  })

  it('room state never exposes device or account ids', async () => {
    const [host, kid] = await family(2)
    const room = (await create(host, 'pickleball', 10)).body.room
    const joined = await act(kid, room.roomId, 'join')
    const text = JSON.stringify(joined.body) + JSON.stringify((await state(host, room.roomId)).body)
    for (const id of [host.deviceId, kid.deviceId, host.userId, kid.userId]) expect(text).not.toContain(id)
    // Pickleball members do get MAC addresses for the radio link
    expect(joined.body.room.players.every((p: any) => typeof p.mac === 'string')).toBe(true)
  })
})

describe('game rooms: holding and returning bets', () => {
  it('holds the bet on create and join, returns it on leave', async () => {
    const [host, kid] = await family(2)
    const { status, body } = await create(host, 'flappy', 100)
    expect(status).toBe(200)
    expect(await balance(host.userId)).toBe(900)
    const roomId = body.room.roomId

    const joined = await act(kid, roomId, 'join')
    expect(joined.body.room.pot).toBe(200)
    expect(await balance(kid.userId)).toBe(900)

    const left = await act(kid, roomId, 'leave')
    expect(left.body.room.returned).toBe(100)
    expect(await balance(kid.userId)).toBe(1000)

    // Ledger: held then returned, both completed
    const rows = await queryDB<{ amount: number; status: string }>(
      `SELECT amount, status FROM transactions WHERE user_id = $1 ORDER BY created_at`, [kid.userId])
    expect(rows.map((r) => r.amount)).toEqual([-100, 100])
    expect(rows.every((r) => r.status === 'completed')).toBe(true)
  })

  it('refuses a bet the player cannot cover, including sats held by a pending withdrawal', async () => {
    const [host, kid] = await family(2, 120)
    await queryDB(
      `INSERT INTO transactions (user_id, type, amount, status, memo) VALUES ($1, 'withdrawal', 50, 'pending', 'test')`, [kid.userId])
    const room = (await create(host, 'flappy', 100)).body.room
    const res = await act(kid, room.roomId, 'join')
    expect(res.status).toBe(402)
    expect(await balance(kid.userId)).toBe(120)
    expect((await state(host, room.roomId)).body.room.players).toHaveLength(1)

    const poor = await create(kid, 'satcatcher', 500)
    expect(poor.status).toBe(402)
    expect((await queryDB(`SELECT 1 FROM game_rooms WHERE host_device_id = $1`, [kid.deviceId])).length).toBe(0)
  })

  it('host leaving closes the room and returns every bet', async () => {
    const players = await family(3)
    const room = (await create(players[0], 'satcatcher', 50)).body.room
    await act(players[1], room.roomId, 'join')
    await act(players[2], room.roomId, 'join')
    expect(await totalBalance(players)).toBe(2850)
    await act(players[0], room.roomId, 'leave')
    expect(await totalBalance(players)).toBe(3000)
    const r = await queryOne<{ status: string; void_reason: string }>(`SELECT status, void_reason FROM game_rooms WHERE id = $1`, [room.roomId])
    expect(r).toEqual({ status: 'void', void_reason: 'host_left' })
  })

  it('an open room that nobody starts expires and returns every bet', async () => {
    const [host, kid] = await family(2)
    const room = (await create(host, 'flappy', 10)).body.room
    await act(kid, room.roomId, 'join')
    await age(room.roomId, 'expires_at', '1 second')
    const s = await state(kid, room.roomId)
    expect(s.body.room.status).toBe('void')
    expect(s.body.room.voidReason).toBe('expired')
    expect(await balance(host.userId)).toBe(1000)
    expect(await balance(kid.userId)).toBe(1000)
  })

  it('removing a pet in a live room returns every bet', async () => {
    const players = await family(3)
    const room = (await create(players[0], 'flappy', 100)).body.room
    await act(players[1], room.roomId, 'join')
    await act(players[2], room.roomId, 'join')
    expect(await totalBalance(players)).toBe(2700)
    await queryDB(`DELETE FROM devices WHERE id = $1`, [players[0].deviceId]) // host unpaired
    expect(await totalBalance(players)).toBe(3000)
    // A player (not the host) being removed mid-game also returns every bet
    const r2 = (await create(players[1], 'satcatcher', 50)).body.room
    await act(players[2], r2.roomId, 'join')
    await act(players[1], r2.roomId, 'start')
    await queryDB(`DELETE FROM devices WHERE id = $1`, [players[2].deviceId])
    expect(await totalBalance(players)).toBe(3000)
    expect((await queryOne<{ status: string }>(`SELECT status FROM game_rooms WHERE id = $1`, [r2.roomId])).status).toBe('void')
  })

  it('a Pickleball join without a radio address is refused before any bet is held', async () => {
    const [host, kid] = await family(2)
    const room = (await create(host, 'pickleball', 100)).body.room
    const res = await roomPOST(
      new NextRequest(`http://localhost/api/game/rooms/${room.roomId}`, {
        method: 'POST', headers: headers(kid), body: JSON.stringify({ action: 'join' }),
      }),
      { params: Promise.resolve({ roomId: room.roomId }) }
    )
    expect(res.status).toBe(400)
    expect(await balance(kid.userId)).toBe(1000)
  })

  it('a pet can be in one live room at a time', async () => {
    const [host, kid] = await family(2)
    const a = (await create(host, 'flappy', 10)).body.room
    expect((await create(host, 'satcatcher', 10)).status).toBe(409)
    const b = (await create(kid, 'satcatcher', 10)).body.room
    expect((await act(kid, a.roomId, 'join')).status).toBe(409)
    expect(await balance(kid.userId)).toBe(990)
    expect(b.roomId).toBeTruthy()
  })

  it('two joins racing for the last of a balance: only one is held', async () => {
    const parent = await seedPlayer()
    const kid = await seedPlayer({ balance: 100 })
    const other = await seedPlayer()
    await seedConnectedAccount(parent.userId, kid.userId)
    await seedConnectedAccount(parent.userId, other.userId)
    const r1 = (await create(parent, 'flappy', 100)).body.room
    const r2 = (await create(other, 'flappy', 100)).body.room
    const results = await Promise.all([act(kid, r1.roomId, 'join'), act(kid, r2.roomId, 'join')])
    expect(results.filter((r) => r.status === 200)).toHaveLength(1)
    expect(await balance(kid.userId)).toBe(0)
  })
})

describe('game rooms: Flappy Pet / Sat Catcher turns', () => {
  async function playTurn(p: Player, roomId: string, score: number, seconds = 60) {
    const begun = await act(p, roomId, 'turn_begin')
    expect(begun.status).toBe(200)
    // Make the run long enough for the score
    await queryDB(
      `UPDATE game_room_players SET turn_started_at = now() - ($1 || ' seconds')::interval WHERE room_id = $2 AND device_id = $3`,
      [String(seconds), roomId, p.deviceId])
    return act(p, roomId, 'turn_submit', { score })
  }

  it('players take turns in join order; the high score takes the whole pot', async () => {
    const players = await family(3)
    const room = (await create(players[0], 'flappy', 100)).body.room
    await act(players[1], room.roomId, 'join')
    await act(players[2], room.roomId, 'join')

    expect((await act(players[1], room.roomId, 'start')).status).toBe(403) // only the host
    const started = await act(players[0], room.roomId, 'start')
    expect(started.body.room.status).toBe('playing')
    expect(started.body.room.seed).toBeGreaterThan(0)
    expect(started.body.room.yourTurn).toBe(true)

    // Out of turn
    expect((await act(players[2], room.roomId, 'turn_begin')).status).toBe(409)
    // Can't leave with your bet once it started
    expect((await act(players[2], room.roomId, 'leave')).status).toBe(409)

    await playTurn(players[0], room.roomId, 9)
    expect((await state(players[1], room.roomId)).body.room.yourTurn).toBe(true)
    await playTurn(players[1], room.roomId, 14)
    const last = await playTurn(players[2], room.roomId, 3)
    expect(last.body.room.status).toBe('finished')

    expect(await balance(players[1].userId)).toBe(1200)
    expect(await balance(players[0].userId)).toBe(900)
    expect(await balance(players[2].userId)).toBe(900)
    expect(await totalBalance(players)).toBe(3000)
    const s = await state(players[1], room.roomId)
    expect(s.body.room.yourPayout).toBe(300)
    // Bets move sats only; pet coins are untouched
    const coins = await queryDB<{ pet_coins: number }>(`SELECT pet_coins FROM profiles WHERE id = ANY($1)`, [players.map((p) => p.userId)])
    expect(coins.every((c) => c.pet_coins === 1000)).toBe(true)
  })

  it('a tie splits the pot; the odd sat goes to whoever posted the score first', async () => {
    const players = await family(3)
    const room = (await create(players[0], 'satcatcher', 50)).body.room
    await act(players[1], room.roomId, 'join')
    await act(players[2], room.roomId, 'join')
    await act(players[0], room.roomId, 'start')
    await playTurn(players[0], room.roomId, 20)
    await playTurn(players[1], room.roomId, 20)
    await playTurn(players[2], room.roomId, 5)
    // Pot 150 between two: 75 each
    expect(await balance(players[0].userId)).toBe(1025)
    expect(await balance(players[1].userId)).toBe(1025)
    expect(await totalBalance(players)).toBe(3000)
  })

  it('rejects a score too high for the time played', async () => {
    const [host, kid] = await family(2)
    const room = (await create(host, 'flappy', 10)).body.room
    await act(kid, room.roomId, 'join')
    await act(host, room.roomId, 'start')
    await act(host, room.roomId, 'turn_begin')
    const res = await act(host, room.roomId, 'turn_submit', { score: 500 })
    expect(res.status).toBe(422)
    expect((await state(host, room.roomId)).body.room.yourTurn).toBe(true)
  })

  it('a missed turn counts as 0 and play moves on', async () => {
    const [host, kid] = await family(2)
    const room = (await create(host, 'flappy', 10)).body.room
    await act(kid, room.roomId, 'join')
    await act(host, room.roomId, 'start')
    await age(room.roomId, 'turn_deadline', '1 second') // host never pressed play
    const s = await state(kid, room.roomId)
    expect(s.body.room.yourTurn).toBe(true)
    await playTurn(kid, room.roomId, 1)
    expect(await balance(kid.userId)).toBe(1010)
    expect(await balance(host.userId)).toBe(990)
  })

  it('a free room moves no sats', async () => {
    const [host, kid] = await family(2)
    const room = (await create(host, 'flappy', 0)).body.room
    await act(kid, room.roomId, 'join')
    await act(host, room.roomId, 'start')
    await playTurn(host, room.roomId, 4)
    await playTurn(kid, room.roomId, 2)
    expect(await balance(host.userId)).toBe(1000)
    expect(await balance(kid.userId)).toBe(1000)
    expect((await queryDB(`SELECT 1 FROM transactions WHERE user_id = ANY($1)`, [[host.userId, kid.userId]])).length).toBe(0)
  })
})

describe('game rooms: Pickleball results', () => {
  async function startPickleball(n: number, bet = 100) {
    const players = await family(n)
    const room = (await create(players[0], 'pickleball', bet)).body.room
    for (const p of players.slice(1)) await act(p, room.roomId, 'join')
    await act(players[0], room.roomId, 'start')
    return { players, roomId: room.roomId as string }
  }

  it('pays the winning side when every pet reports the same result', async () => {
    const { players, roomId } = await startPickleball(2)
    const first = await act(players[1], roomId, 'report', { winner: 'right', left: 3, right: 6 })
    expect(first.body.room.status).toBe('playing') // waiting for the other pet
    const second = await act(players[0], roomId, 'report', { winner: 'right', left: 3, right: 6 })
    expect(second.body.room.status).toBe('finished')
    expect(await balance(players[1].userId)).toBe(1100) // seat 1 plays right
    expect(await balance(players[0].userId)).toBe(900)
  })

  it('doubles: the winning pair splits the pot', async () => {
    const { players, roomId } = await startPickleball(4)
    for (const p of players) await act(p, roomId, 'report', { winner: 'left', left: 6, right: 2 })
    // Seats 0 and 3 play left
    expect(await balance(players[0].userId)).toBe(1100)
    expect(await balance(players[3].userId)).toBe(1100)
    expect(await balance(players[1].userId)).toBe(900)
    expect(await balance(players[2].userId)).toBe(900)
  })

  it('a host claiming a win the other pet disputes returns every bet', async () => {
    const { players, roomId } = await startPickleball(2)
    await act(players[0], roomId, 'report', { winner: 'left', left: 6, right: 0 })
    const res = await act(players[1], roomId, 'report', { winner: 'right', left: 2, right: 6 })
    expect(res.body.room.status).toBe('void')
    expect(res.body.room.voidReason).toBe('results_disagree')
    expect(await totalBalance(players)).toBe(2000)
    expect(await balance(players[0].userId)).toBe(1000)
  })

  it('a pet that never reports: the game returns every bet', async () => {
    const { players, roomId } = await startPickleball(2)
    await act(players[0], roomId, 'report', { winner: 'left', left: 6, right: 4 })
    await age(roomId, 'first_report_at', '3 minutes')
    const s = await state(players[0], roomId)
    expect(s.body.room.status).toBe('void')
    expect(s.body.room.voidReason).toBe('unfinished')
    expect(await balance(players[0].userId)).toBe(1000)
    expect(await balance(players[1].userId)).toBe(1000)
  })

  it('a pet whose match did not finish abandons it: every bet goes back at once', async () => {
    const { players, roomId } = await startPickleball(3)
    const res = await act(players[2], roomId, 'abandon')
    expect(res.body.room.status).toBe('void')
    expect(await totalBalance(players)).toBe(3000)
  })

  it('rejects an impossible result', async () => {
    const { players, roomId } = await startPickleball(2)
    expect((await act(players[0], roomId, 'report', { winner: 'left', left: 2, right: 6 })).status).toBe(400)
  })
})

describe('game rooms: nearby play (the code from the host pet\'s radio invite)', () => {
  async function nearbyList(p: Player, roomId: string, code: string, game = 'flappy') {
    const res = await listGET(new NextRequest(`http://localhost/api/game/rooms?game=${game}`, {
      headers: { ...headers(p), 'X-Nearby-Room': roomId, 'X-Nearby-Code': code },
    }))
    return { status: res.status, body: await res.json() }
  }
  const wrongCode = () => randomBytes(12).toString('hex')

  it('only the host gets the code, once; only its hash is stored', async () => {
    const [host, kid] = await family(2)
    const created = await create(host, 'flappy', 0)
    const { roomId, nearbyCode } = created.body.room
    expect(nearbyCode).toMatch(/^[0-9a-f]{24}$/)
    const row = await queryOne<{ nearby_code_hash: string }>(`SELECT nearby_code_hash FROM game_rooms WHERE id = $1`, [roomId])
    expect(row.nearby_code_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(row.nearby_code_hash).not.toContain(nearbyCode)
    // Never again: not in the room state, the list or a join
    const joined = await act(kid, roomId, 'join')
    const seen = JSON.stringify((await state(host, roomId)).body) + JSON.stringify((await list(kid)).body) +
      JSON.stringify(joined.body) + JSON.stringify((await state(kid, roomId)).body)
    expect(seen).not.toContain(nearbyCode)
    expect(seen).not.toContain(row.nearby_code_hash)
  })

  it('a pet in another family with the code sees and joins the room; without it, nothing', async () => {
    const [host] = await family(1)
    const neighbour = await seedPlayer()
    const { roomId, nearbyCode } = (await create(host, 'flappy', 0)).body.room

    expect((await list(neighbour, 'flappy')).body.rooms.map((r: any) => r.roomId)).not.toContain(roomId)
    expect((await nearbyList(neighbour, roomId, wrongCode())).body.rooms.map((r: any) => r.roomId)).not.toContain(roomId)
    expect((await act(neighbour, roomId, 'join')).status).toBe(404)
    expect((await act(neighbour, roomId, 'join', { nearbyCode: wrongCode() })).status).toBe(404)

    const listed = (await nearbyList(neighbour, roomId, nearbyCode)).body.rooms
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ roomId, nearby: true, hostPetName: host.petName })
    const joined = await act(neighbour, roomId, 'join', { nearbyCode })
    expect(joined.status).toBe(200)
    expect(joined.body.room.youAreIn).toBe(true)
    // Once in, it's a member like any other (state, start, play)
    expect((await state(neighbour, roomId)).body.room.players).toHaveLength(2)
    expect((await act(host, roomId, 'start')).body.room.status).toBe('playing')
  })

  it('the room proven nearby is listed even when 10+ newer family rooms are open', async () => {
    const [host] = await family(1)
    const nearby = (await create(host, 'flappy', 0)).body.room
    // The neighbour's own family opens 11 rooms after it: more than the list's 10
    const [neighbour, ...kin] = await family(12)
    for (const k of kin) expect((await create(k, 'flappy', 0)).status).toBe(200)
    const ids = (await nearbyList(neighbour, nearby.roomId, nearby.nearbyCode)).body.rooms.map((r: any) => r.roomId)
    expect(ids).toHaveLength(10)
    expect(ids).toContain(nearby.roomId)
  })

  it('the code opens only its own room, and other families still never see the rest', async () => {
    const [host] = await family(1)
    const neighbour = await seedPlayer()
    const a = (await create(host, 'flappy', 0)).body.room
    const otherHost = await seedPlayer()
    const b = (await create(otherHost, 'flappy', 0)).body.room
    // A's code doesn't open B
    expect((await nearbyList(neighbour, b.roomId, a.nearbyCode)).body.rooms).toHaveLength(0)
    expect((await act(neighbour, b.roomId, 'join', { nearbyCode: a.nearbyCode })).status).toBe(404)
    expect((await nearbyList(neighbour, a.roomId, a.nearbyCode)).body.rooms.map((r: any) => r.roomId)).toEqual([a.roomId])
  })

  it('a nearby bet room holds, pays and returns bets exactly like a family room', async () => {
    const [host] = await family(1)
    const neighbour = await seedPlayer()
    const { roomId, nearbyCode } = (await create(host, 'pickleball', 100)).body.room
    const listed = (await nearbyList(neighbour, roomId, nearbyCode, 'pickleball')).body.rooms[0]
    expect(listed).toMatchObject({ bet: 100, canAfford: true, nearby: true })
    const joined = await act(neighbour, roomId, 'join', { nearbyCode })
    expect(joined.body.room.pot).toBe(200)
    expect(await balance(neighbour.userId)).toBe(900)
    await act(host, roomId, 'start')
    // Results must still agree: a disputed result returns every bet
    await act(host, roomId, 'report', { winner: 'left', left: 6, right: 0 })
    const res = await act(neighbour, roomId, 'report', { winner: 'right', left: 1, right: 6 })
    expect(res.body.room.voidReason).toBe('results_disagree')
    expect(await balance(host.userId)).toBe(1000)
    expect(await balance(neighbour.userId)).toBe(1000)
  })

  it('a nearby pet must cover the bet like anyone else', async () => {
    const [host] = await family(1)
    const neighbour = await seedPlayer({ balance: 40 })
    const { roomId, nearbyCode } = (await create(host, 'flappy', 50)).body.room
    expect((await nearbyList(neighbour, roomId, nearbyCode)).body.rooms[0].canAfford).toBe(false)
    expect((await act(neighbour, roomId, 'join', { nearbyCode })).status).toBe(402)
    expect(await balance(neighbour.userId)).toBe(40)
  })

  it('the code dies with the room: not once it has started, ended or expired', async () => {
    const [host, kid] = await family(2)
    const neighbour = await seedPlayer()
    const started = (await create(host, 'flappy', 0)).body.room
    await act(kid, started.roomId, 'join')
    await act(host, started.roomId, 'start')
    expect((await act(neighbour, started.roomId, 'join', { nearbyCode: started.nearbyCode })).status).toBe(409)
    expect((await nearbyList(neighbour, started.roomId, started.nearbyCode)).body.rooms).toHaveLength(0)

    const host2 = await seedPlayer()
    const expiring = (await create(host2, 'flappy', 10)).body.room
    await age(expiring.roomId, 'expires_at', '1 second')
    expect((await nearbyList(neighbour, expiring.roomId, expiring.nearbyCode)).body.rooms).toHaveLength(0)
    expect((await act(neighbour, expiring.roomId, 'join', { nearbyCode: expiring.nearbyCode })).status).toBe(409)
    expect(await balance(neighbour.userId)).toBe(1000)
    expect(await balance(host2.userId)).toBe(1000)
  })

  it('after 20 wrong codes a room takes no nearby code at all, even the right one', async () => {
    const [host] = await family(1)
    const guessers = [await seedPlayer(), await seedPlayer()]
    const neighbour = await seedPlayer()
    const { roomId, nearbyCode } = (await create(host, 'flappy', 0)).body.room
    for (let i = 0; i < 10; i++) {
      expect((await act(guessers[0], roomId, 'join', { nearbyCode: wrongCode() })).status).toBe(404)
      await nearbyList(guessers[1], roomId, wrongCode())
    }
    const row = await queryOne<{ nearby_misses: number }>(`SELECT nearby_misses FROM game_rooms WHERE id = $1`, [roomId])
    expect(row.nearby_misses).toBe(20)
    expect((await nearbyList(neighbour, roomId, nearbyCode)).body.rooms).toHaveLength(0)
    expect((await act(neighbour, roomId, 'join', { nearbyCode })).status).toBe(404)
  })

  it('family play is unchanged: family needs no code, and a code changes nothing for them', async () => {
    const [host, kid] = await family(2)
    const { roomId } = (await create(host, 'flappy', 10)).body.room
    const listed = (await list(kid, 'flappy')).body.rooms.find((r: any) => r.roomId === roomId)
    expect(listed.nearby).toBe(false)
    expect((await act(kid, roomId, 'join', { nearbyCode: wrongCode() })).status).toBe(200)
  })
})
