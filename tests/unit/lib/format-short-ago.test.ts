import { describe, it, expect } from 'vitest'
import { formatShortAgo } from '@/lib/utils'

const now = new Date('2026-12-11T12:00:00Z')
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000)

describe('formatShortAgo', () => {
  it.each([
    [10, 'now'],
    [5 * 60, '5m ago'],
    [3 * 3600, '3h ago'],
    [2 * 86400, '2d ago'],
    [6 * 86400, '6d ago'],
    [16 * 86400, '2w ago'],
    [45 * 86400, '1mo ago'],
    [400 * 86400, '1y ago'],
  ])('%i seconds ago is %s', (seconds, expected) => {
    expect(formatShortAgo(ago(seconds), now)).toBe(expected)
  })

  it('a time in the future reads as now', () => {
    expect(formatShortAgo(new Date(now.getTime() + 60_000), now)).toBe('now')
  })
})
