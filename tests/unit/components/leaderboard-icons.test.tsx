/**
 * @vitest-environment jsdom
 */
import React from 'react'
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { GameIcon, PetAvatar, GAME_ICON_PATHS, GAME_ICON_PIXELS } from '@/app/satoshi-pet/leaderboard-icons'
import { PET_TYPES } from '@/lib/pet-types'

/** The lit pixels a path of "M{x} {y}h{n}v1h-{n}z" runs describes */
function pixels(d: string) {
  const lit = new Set<string>()
  for (const m of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)) {
    const [x, y, n] = [Number(m[1]), Number(m[2]), Number(m[3])]
    for (let i = 0; i < n; i++) lit.add(`${x + i},${y}`)
  }
  return lit
}

describe('GameIcon', () => {
  it.each(['flappy', 'satcatcher', 'pickleball', 'pong', 'satfighter'] as const)('draws the %s menu icon inside the 28 x 28 box', (game) => {
    const d = GAME_ICON_PATHS[game]
    // Only pixel runs, nothing else in the path
    expect(d.replace(/M\d+ \d+h\d+v1h-\d+z/g, '')).toBe('')
    const lit = pixels(d)
    expect(lit.size).toBeGreaterThan(40)
    for (const p of lit) {
      const [x, y] = p.split(',').map(Number)
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThan(28)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y).toBeLessThan(28)
    }
  })

  it('matches the firmware bitmap: the Sat Catcher basket rim is one row, x 4..24', () => {
    const lit = pixels(GAME_ICON_PATHS.satcatcher)
    for (let x = 4; x <= 24; x++) expect(lit.has(`${x},18`)).toBe(true)
    expect(lit.has('3,18')).toBe(false)
    expect(lit.has('25,18')).toBe(false)
  })

  it.each(['pong', 'satfighter'] as const)('builds the %s placeholder from its 28 x 28 pixel rows', (game) => {
    const rows = GAME_ICON_PIXELS[game]
    expect(rows).toHaveLength(28)
    for (const r of rows) expect(r).toMatch(/^[#.]{28}$/)
    const lit = pixels(GAME_ICON_PATHS[game])
    expect(lit.size).toBe(rows.join('').split('#').length - 1)
    rows.forEach((r, y) => [...r].forEach((c, x) => expect(lit.has(`${x},${y}`)).toBe(c === '#')))
  })

  it('is decorative and crisp', () => {
    const { container } = render(<GameIcon game="flappy" size={28} color="#ffe23b" />)
    const svg = container.querySelector('svg')!
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.getAttribute('shape-rendering')).toBe('crispEdges')
    expect(svg.getAttribute('viewBox')).toBe('0 0 28 28')
    expect(container.querySelector('path')!.getAttribute('fill')).toBe('#ffe23b')
  })
})

describe('PetAvatar', () => {
  it.each(PET_TYPES)('shows the %s icon', (type) => {
    const { container } = render(<PetAvatar petType={type} />)
    const span = container.firstElementChild!
    expect(span.getAttribute('aria-hidden')).toBe('true')
    expect(span.getAttribute('data-pet-avatar')).toBe(type)
    expect(span.querySelector('svg')).not.toBeNull()
  })

  it.each([null, undefined, 'dragon'])('falls back to a paw for %s', (type) => {
    const { container } = render(<PetAvatar petType={type} />)
    const span = container.firstElementChild!
    expect(span.getAttribute('data-pet-avatar')).toBe('unknown')
    expect(span.getAttribute('aria-hidden')).toBe('true')
    expect(span.querySelector('svg')).not.toBeNull()
  })
})
