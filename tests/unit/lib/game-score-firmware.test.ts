import { describe, expect, it } from 'vitest'
import { acceptsScoreFrom, SATFIGHTER_POINTS_MIN_FIRMWARE } from '@/lib/game-score-firmware'

describe('which firmware may post a score', () => {
  it('Sat Fighter needs 0.1.30 or later (points, not win streaks)', () => {
    expect(SATFIGHTER_POINTS_MIN_FIRMWARE).toBe(130)
    expect(acceptsScoreFrom('satfighter', '0.1.30')).toBe(true)
    expect(acceptsScoreFrom('satfighter', '0.1.32')).toBe(true)
    expect(acceptsScoreFrom('satfighter', '0.2.0')).toBe(true)
    expect(acceptsScoreFrom('satfighter', '0.1.29')).toBe(false)
    expect(acceptsScoreFrom('satfighter', '0.1.24')).toBe(false)
  })
  it('turns Sat Fighter away when the firmware is unknown or malformed', () => {
    expect(acceptsScoreFrom('satfighter', null)).toBe(false)
    expect(acceptsScoreFrom('satfighter', '')).toBe(false)
    expect(acceptsScoreFrom('satfighter', 'dev')).toBe(false)
  })
  it('leaves the other games alone, whatever the firmware', () => {
    for (const g of ['flappy', 'satcatcher', 'pickleball', 'pong'] as const) {
      expect(acceptsScoreFrom(g, null)).toBe(true)
      expect(acceptsScoreFrom(g, '0.1.9')).toBe(true)
    }
  })
})
