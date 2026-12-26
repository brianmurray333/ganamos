/**
 * @vitest-environment jsdom
 *
 * The Satoshi Pet site's games: Pong and Sat Fighter stay hidden (homepage
 * high scores, the leaderboard page, its game menus) until the release switch
 * in lib/game-types.ts is flipped; then they show with "Play it on your pet" in place
 * of a browser game. More than three games on the homepage scroll sideways.
 */
import React from 'react'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'

vi.mock('@/app/satoshi-pet/pet-screen', () => ({
  PetScreen: ({ mode }: { mode: string }) => <div data-pet-screen={mode} />,
}))

import { GAME_RELEASED } from '@/lib/game-types'
import { shownGames, SITE_GAMES } from '@/app/satoshi-pet/games'
import { scrollArrows } from '@/app/satoshi-pet/board-scroller'
import { ArcadeLeaderboard } from '@/app/satoshi-pet/leaderboard/arcade-leaderboard'
import { SatoshiPetLanding } from '@/app/satoshi-pet/landing'

const saved = { ...GAME_RELEASED }
const fetched: string[] = []

beforeEach(() => {
  // Each test starts from both new games unreleased, whatever ships
  Object.assign(GAME_RELEASED, { pong: false, satfighter: false })
  fetched.length = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    fetched.push(url)
    return { ok: true, json: async () => ({ leaderboard: [{ rank: 1, petName: 'Zap', petType: 'cat', score: 7 }], totalEntries: 1 }) }
  }))
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
})

afterEach(() => {
  cleanup()
  Object.assign(GAME_RELEASED, saved)
  vi.unstubAllGlobals()
})

const releaseAll = () => Object.assign(GAME_RELEASED, { pong: true, satfighter: true })
const games = (c: HTMLElement, sel: string, attr: string) => [...c.querySelectorAll(sel)].map((e) => e.getAttribute(attr))

const landing = () =>
  render(
    <SatoshiPetLanding
      onOrder={() => {}} orderWord="Order" price="$1" sats={null} faqs={[]}
      firmwareHref="#" stlHref="#" signupHref="#" connectHref="#" leaderboardHref="#"
    />
  )

describe('shownGames', () => {
  it('shows only the original three until released', () => {
    expect(shownGames().map((g) => g.id)).toEqual(['flappy', 'satcatcher', 'pickleball'])
  })

  it('adds the released games, in order', () => {
    GAME_RELEASED.satfighter = true
    expect(shownGames().map((g) => g.id)).toEqual(['flappy', 'satcatcher', 'pickleball', 'satfighter'])
    releaseAll()
    expect(shownGames().map((g) => g.id)).toEqual(['flappy', 'satcatcher', 'pickleball', 'pong', 'satfighter'])
  })

  it('has no browser version of Pong or Sat Fighter yet', () => {
    expect(SITE_GAMES.filter((g) => !g.playable).map((g) => g.id)).toEqual(['pong', 'satfighter'])
  })
})

describe('the leaderboard page', () => {
  it('hides unreleased games: no board, no menu link, no score fetch', async () => {
    const { container } = render(<ArcadeLeaderboard fontClass="" homeHref="/" />)
    expect(games(container, 'section[id]', 'id')).toEqual(['flappy', 'satcatcher', 'pickleball'])
    expect(container.querySelector('a[href="#pong"], a[href="#satfighter"]')).toBeNull()
    expect(container.textContent).not.toMatch(/PONG|SAT FIGHTER/)
    await waitFor(() => expect(fetched.filter((u) => u.startsWith('/api/leaderboard'))).toHaveLength(3))
    expect(fetched.some((u) => /pong|satfighter/.test(u))).toBe(false)
  })

  it('once released, shows their boards with "Play it on your pet" instead of a browser game', async () => {
    releaseAll()
    const { container } = render(<ArcadeLeaderboard fontClass="" homeHref="/" />)
    expect(games(container, 'section[id]', 'id')).toEqual(['flappy', 'satcatcher', 'pickleball', 'pong', 'satfighter'])
    expect(games(container, '[data-pet-screen]', 'data-pet-screen')).toEqual(['flappy', 'satcatcher', 'pickleball'])
    expect(games(container, '[data-pet-only]', 'data-pet-only')).toEqual(['pong', 'satfighter'])
    expect(container.querySelector('section#pong [data-game-icon="pong"]')).not.toBeNull()
    await waitFor(() => expect(fetched).toContain('/api/leaderboard?game=satfighter&best=1'))
  })
})

describe('the homepage high scores', () => {
  it('shows the three original boards in the usual grid, each with Play', async () => {
    const { container } = landing()
    expect(games(container, '[data-board]', 'data-board')).toEqual(['flappy', 'satcatcher', 'pickleball'])
    expect(container.querySelector('[data-arrow]')).toBeNull()
    expect(screen.getAllByRole('button', { name: /^Play / }).map((b) => b.getAttribute('aria-label'))).toEqual([
      'Play Flappy Pet', 'Play Sat Catcher', 'Play Pickleball',
    ])
    await waitFor(() => expect(fetched.filter((u) => u.startsWith('/api/leaderboard'))).toHaveLength(3))
  })

  it('with more than three released: one scrolling row, Play it on your pet for the new games', async () => {
    releaseAll()
    const { container } = landing()
    expect(games(container, '[data-board]', 'data-board')).toEqual(['flappy', 'satcatcher', 'pickleball', 'pong', 'satfighter'])
    expect(screen.getByRole('region', { name: /High scores/ })).toBeTruthy()
    expect(games(container, '[data-pet-only]', 'data-pet-only')).toEqual(['pong', 'satfighter'])
    expect(screen.queryByRole('button', { name: 'Play Pong' })).toBeNull()
    expect(container.querySelectorAll('[data-arrow]')).toHaveLength(2)
    await waitFor(() => expect(fetched).toHaveLength(5))
  })
})

describe('scrollArrows', () => {
  it('shows only Next at the start of a row that overflows', () => {
    expect(scrollArrows({ scrollLeft: 0, scrollWidth: 2000, clientWidth: 1200 })).toEqual({ prev: false, next: true })
  })
  it('shows both in the middle', () => {
    expect(scrollArrows({ scrollLeft: 300, scrollWidth: 2000, clientWidth: 1200 })).toEqual({ prev: true, next: true })
  })
  it('shows only Prev at the end (allowing for sub-pixel rounding)', () => {
    expect(scrollArrows({ scrollLeft: 799.5, scrollWidth: 2000, clientWidth: 1200 })).toEqual({ prev: true, next: false })
  })
  it('shows neither when everything fits', () => {
    expect(scrollArrows({ scrollLeft: 0, scrollWidth: 1200, clientWidth: 1200 })).toEqual({ prev: false, next: false })
  })
})
