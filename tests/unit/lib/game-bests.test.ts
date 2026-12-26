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
