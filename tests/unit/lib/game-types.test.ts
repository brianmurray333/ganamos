import { describe, it, expect, afterEach } from 'vitest'
import { GAME_RELEASED, GAME_TYPES, ORIGINAL_GAMES, isGameReleased, parseGameType, releasedNewGames } from '@/lib/game-types'

describe('parseGameType', () => {
  it('treats a missing game as Flappy (older firmware)', () => {
    expect(parseGameType(undefined)).toBe('flappy')
    expect(parseGameType(null)).toBe('flappy')
    expect(parseGameType('')).toBe('flappy')
  })

  it('accepts each pet game', () => {
    expect(parseGameType('flappy')).toBe('flappy')
    expect(parseGameType('pickleball')).toBe('pickleball')
    expect(parseGameType('satcatcher')).toBe('satcatcher')
  })

  it('accepts the new games, released or not (pets on new firmware can post scores)', () => {
    expect(GAME_RELEASED.pong).toBe(false)
    expect(parseGameType('pong')).toBe('pong')
    expect(parseGameType('satfighter')).toBe('satfighter')
  })

  it('rejects unknown or non-string values', () => {
    expect(parseGameType('tetris')).toBeNull()
    expect(parseGameType('FLAPPY')).toBeNull()
    expect(parseGameType('sat_fighter')).toBeNull()
    expect(parseGameType(3)).toBeNull()
    expect(parseGameType({})).toBeNull()
  })
})

describe('the release switch', () => {
  const saved = { ...GAME_RELEASED }
  afterEach(() => Object.assign(GAME_RELEASED, saved))

  it('ships with Sat Fighter released and Pong not yet', () => {
    expect(saved).toEqual({ pong: false, satfighter: true })
  })

  it('with both off, neither is released', () => {
    Object.assign(GAME_RELEASED, { pong: false, satfighter: false })
    expect(isGameReleased('pong')).toBe(false)
    expect(isGameReleased('satfighter')).toBe(false)
    expect(releasedNewGames()).toEqual([])
  })

  it('always releases the original games', () => {
    for (const g of ORIGINAL_GAMES) expect(isGameReleased(g)).toBe(true)
  })

  it('has a switch for every game but the original three', () => {
    expect(Object.keys(GAME_RELEASED).sort()).toEqual(GAME_TYPES.filter((g) => !(ORIGINAL_GAMES as readonly string[]).includes(g)).sort())
  })

  it('releases a game when its switch is flipped', () => {
    GAME_RELEASED.satfighter = true
    expect(isGameReleased('satfighter')).toBe(true)
    expect(isGameReleased('pong')).toBe(false)
    expect(releasedNewGames()).toEqual(['satfighter'])
    GAME_RELEASED.pong = true
    expect(releasedNewGames()).toEqual(['pong', 'satfighter'])
  })
})
