/**
 * @vitest-environment jsdom
 *
 * The satoshipet.com homepage for parents: the headline, the order of the
 * sections, the chore demo (and its video slot) and the "For parents" answers.
 */
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

vi.mock('@/app/satoshi-pet/pet-screen', () => ({
  PetScreen: ({ mode }: { mode: string }) => <div data-pet-screen={mode} />,
}))

import { SatoshiPetLanding } from '@/app/satoshi-pet/landing'
import { ChoreDemo, PARENT_QUESTIONS } from '@/app/satoshi-pet/parents'

vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ leaderboard: [] }) })))
vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
afterEach(() => cleanup())

const landing = () =>
  render(
    <SatoshiPetLanding
      onOrder={() => {}} orderWord="Order" price="$45" sats="90,000" priceNote="or $50 by card" faqs={[{ q: 'How much is it?', a: 'x' }]}
      firmwareHref="#" stlHref="#" signupHref="#" connectHref="#" leaderboardHref="#"
    />
  )

describe('the homepage for parents', () => {
  it('leads with the Bitcoin pet headline and the parenting subhead', () => {
    const { container } = landing()
    expect(container.querySelector('h1')!.textContent).toBe('A Bitcoin pet that makes earning and saving fun.')
    expect(container.textContent).toContain('Kids earn real sats for chores, care for a virtual pet, and watch their savings grow.')
    expect(container.textContent).toContain('You love Bitcoin. Give your kids a fun way to discover it.')
    expect(container.querySelector('[data-founder]')!.textContent).toContain("I'm a dad of four.")
  })

  it('never markets playing for sats', () => {
    const { container } = landing()
    expect(container.textContent).not.toMatch(/\bpot\b|\bbets?\b|betting|stake|wager|sats a game/i)
  })

  it('keeps the talks as a small Watch row by the FAQ, not in the story', () => {
    const { container } = landing()
    expect(container.querySelector('#story a[href*="youtube"], #story a[href*="rumble"]')).toBeNull()
    expect(container.querySelectorAll('#watch a[href*="youtube.com"], #watch a[href*="rumble.com"]')).toHaveLength(2)
  })

  it('orders the page: savings, demo, story, parents and buying before the mechanics and DIY', () => {
    const { container } = landing()
    const ids = [...container.querySelectorAll('section[id]')].map((s) => s.id)
    expect(ids).toEqual(['savings', 'demo', 'story', 'kids', 'parents', 'buy', 'how', 'scores', 'setup', 'diy', 'watch', 'faq'])
  })

  it('shows the price again where parents decide, sats first', () => {
    const { container } = landing()
    expect(container.querySelector('[data-buy-price]')!.textContent).toBe('90,000 sats ≈ $45')
  })

  it('answers every parent question once', () => {
    const { container } = landing()
    const qs = [...container.querySelectorAll('[data-parent-q] dt')].map((d) => d.textContent)
    expect(qs).toEqual(PARENT_QUESTIONS.map((p) => p.q))
    expect(qs).toEqual(expect.arrayContaining(['What ages is it for?', 'Who holds the bitcoin?', 'What if the pet is lost or breaks?', 'Are there ongoing costs?']))
  })
})

describe('ChoreDemo', () => {
  it('is a four-step strip with no video by default', () => {
    const { container } = render(<ChoreDemo />)
    expect(container.querySelectorAll('[data-demo-step]')).toHaveLength(4)
    expect(container.querySelector('video')).toBeNull()
  })

  it('plays a video when given one, keeping the step captions', () => {
    const { container } = render(<ChoreDemo videoSrc="/satoshi-pet/demo.mp4" />)
    expect(container.querySelector('video')!.getAttribute('src')).toBe('/satoshi-pet/demo.mp4')
    expect(container.querySelectorAll('[data-demo-step]')).toHaveLength(4)
  })
})
