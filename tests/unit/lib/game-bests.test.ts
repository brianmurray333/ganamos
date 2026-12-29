import { describe, it, expect, vi } from 'vitest'
import { gameBestsForDevice, toGameBests } from '@/lib/game-bests'

describe('toGameBests', () => {
  it('keeps the known games, integers and the documented keys only', () => {
    expect(
      toGameBests({
        flappy: { pb: 12, rank: 4, ladder: [{ score: 15, name: 'Bolt', extra: 'x' }], other: 1 },
        pong: { pb: null, rank: null, ladder: [] },
        chess: { pb: 1, rank: 1, ladder: [] },
      }),
    ).toEqual({
      flappy: { pb: 12, rank: 4, ladder: [{ score: 15, name: 'Bolt' }] },
      pong: { pb: null, rank: null, ladder: [] },
    })
  })

  it('caps the ladder at 4 and drops bad rungs', () => {
    const ladder = [1, 2, 'x', 3, 4, 5].map((s) => ({ score: s, name: 'P' }))
    expect(toGameBests({ satfighter: { pb: 0.9, rank: '2', ladder } }).satfighter).toEqual({
      pb: 0,
      rank: 2,
      ladder: [1, 2, 3, 4].map((s) => ({ score: s, name: 'P' })),
    })
  })

  it('gives nothing for an empty or odd answer', () => {
    expect(toGameBests(null)).toEqual({})
    expect(toGameBests('nope')).toEqual({})
  })
})

describe('gameBestsForDevice', () => {
  it('makes one call, for all games or the one asked', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { pong: { pb: 3, rank: 1, ladder: [] } }, error: null })
    expect(await gameBestsForDevice({ rpc }, 'dev-1', 'pong')).toEqual({ pong: { pb: 3, rank: 1, ladder: [] } })
    await gameBestsForDevice({ rpc }, 'dev-1')
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(rpc).toHaveBeenNthCalledWith(1, 'device_game_bests', { p_device: 'dev-1', p_game: 'pong' })
    expect(rpc).toHaveBeenNthCalledWith(2, 'device_game_bests', { p_device: 'dev-1', p_game: null })
  })

  it('throws on a database error', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: 'boom' } })
    await expect(gameBestsForDevice({ rpc }, 'dev-1')).rejects.toThrow('boom')
  })
})

/** A Supabase stand-in: game_pet_bests rows per game, devices by id */
function fakeDb(
  boards: Record<string, { pet_key: string; score: number; pet_name: string | null; achieved_at: string }[]>,
  devices: Record<string, string | null>,
  fail?: 'board' | 'devices',
) {
  const calls: { table: string; filters: any[] }[] = []
  const from = vi.fn((table: string) => {
    const filters: any[] = []
    calls.push({ table, filters })
    const q: any = {
      select: () => q,
      eq: (c: string, v: any) => (filters.push(['eq', c, v]), q),
      gt: (c: string, v: any) => (filters.push(['gt', c, v]), q),
      order: (c: string, o: any) => (filters.push(['order', c, o.ascending]), q),
      limit: (n: number) => {
        filters.push(['limit', n])
        if (fail === 'board') return Promise.resolve({ data: null, error: { message: 'down' } })
        const game = filters.find((f) => f[0] === 'eq')[2]
        const rows = (boards[game] ?? [])
          .filter((r) => r.score > 0)
          .sort((a, b) => b.score - a.score || a.achieved_at.localeCompare(b.achieved_at) || a.pet_key.localeCompare(b.pet_key))
        return Promise.resolve({ data: rows.slice(0, n), error: null })
      },
      in: (_c: string, ids: string[]) => {
        filters.push(['in', ids])
        if (fail === 'devices') return Promise.resolve({ data: null, error: { message: 'down' } })
        return Promise.resolve({
          data: ids.filter((id) => id in devices).map((id) => ({ id, pet_name: devices[id] })),
          error: null,
        })
      },
    }
    return q
  })
  return { from, calls }
}

describe('topScoresByGame / withTop', () => {
  const boards = {
    flappy: [
      { pet_key: 'p2', score: 33, pet_name: 'Old name', achieved_at: '2026-12-02' },
      { pet_key: 'p1', score: 33, pet_name: 'Bolt', achieved_at: '2026-12-01' }, // earlier tie wins
      { pet_key: 'me', score: 12, pet_name: 'Me', achieved_at: '2026-12-03' },
    ],
    pickleball: [{ pet_key: 'gone', score: 18, pet_name: 'Ghost', achieved_at: '2026-12-01' }],
    satcatcher: [{ pet_key: 'p3', score: 0, pet_name: 'Zero', achieved_at: '2026-12-01' }],
    pong: [{ pet_key: 'p4', score: 9, pet_name: 'Pongo', achieved_at: '2026-12-01' }],
  }
  const devices = { p1: 'Satoshi', p2: 'Luna', me: 'Me' }
  const rpcData = {
    flappy: { pb: 12, rank: 3, ladder: [{ score: 33, name: 'Satoshi' }] },
    pickleball: { pb: null, rank: null, ladder: [{ score: 18, name: 'Ghost' }] },
    satcatcher: { pb: null, rank: null, ladder: [] },
    pong: { pb: null, rank: null, ladder: [] },
  }

  it('picks the #1 like the leaderboard: highest, earliest, current pet name, else the saved name', async () => {
    const { topScoresByGame } = await import('@/lib/game-bests')
    const db = fakeDb(boards, devices)
    expect(await topScoresByGame({ rpc: vi.fn(), ...db }, ['flappy', 'pickleball', 'satcatcher'])).toEqual({
      flappy: { score: 33, name: 'Satoshi' },
      pickleball: { score: 18, name: 'Ghost' },
      satcatcher: null,
    })
    // one indexed row per game, then one name lookup
    expect(db.calls.filter((c) => c.table === 'game_pet_bests')).toHaveLength(3)
    expect(db.calls.filter((c) => c.table === 'devices')).toHaveLength(1)
    expect(db.calls[0].filters).toEqual([
      ['eq', 'game', 'flappy'],
      ['gt', 'score', 0],
      ['order', 'score', false],
      ['order', 'achieved_at', true],
      ['order', 'pet_key', true],
      ['limit', 1],
    ])
  })

  it('adds top to every released game, with or without a best of its own', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: rpcData, error: null })
    const db = fakeDb(boards, devices)
    const bests = await gameBestsForDevice({ rpc, ...db }, 'me', undefined, { withTop: true })
    expect(bests.flappy?.top).toEqual({ score: 33, name: 'Satoshi' })
    expect(bests.pickleball).toEqual({ pb: null, rank: null, ladder: [{ score: 18, name: 'Ghost' }], top: { score: 18, name: 'Ghost' } })
    expect(bests.satcatcher?.top).toBeNull() // nobody has a score
    expect(bests.pong).not.toHaveProperty('top') // not released: like the website, no top
  })

  it('leaves top out (bests still sent) when the lookup fails', async () => {
    for (const fail of ['board', 'devices'] as const) {
      const rpc = vi.fn().mockResolvedValue({ data: rpcData, error: null })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const bests = await gameBestsForDevice({ rpc, ...fakeDb(boards, devices, fail) }, 'me', undefined, { withTop: true })
      expect(bests.flappy).toEqual(rpcData.flappy)
      expect(bests.flappy).not.toHaveProperty('top')
      warn.mockRestore()
    }
  })

  it('does no top lookup without withTop (the pet sheet)', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: rpcData, error: null })
    const db = fakeDb(boards, devices)
    const bests = await gameBestsForDevice({ rpc, ...db }, 'me')
    expect(db.from).not.toHaveBeenCalled()
    expect(bests.flappy).not.toHaveProperty('top')
  })
})
