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
import { ChoreDemo, ECONOMY_QUESTIONS, PARENT_QUESTIONS } from '@/app/satoshi-pet/parents'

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
    expect(container.querySelector('#story')).toBeNull()
  })

  it('never markets playing for sats', () => {
    const { container } = landing()
    expect(container.textContent).not.toMatch(/\bpot\b|\bbets?\b|betting|stake|wager|sats a game/i)
  })

  it('links the talks from the FAQ instead of a Watch row', () => {
    const { container } = landing()
    expect(container.querySelector('#watch')).toBeNull()
    expect(container.querySelectorAll('#faq a[href*="youtube.com"], #faq a[href*="rumble.com"]')).toHaveLength(2)
  })

  it('orders the page: the four steps and the kid quote before scores, DIY and the FAQ', () => {
    const { container } = landing()
    const ids = [...container.querySelectorAll('section[id]')].map((s) => s.id)
    expect(ids).toEqual(['demo', 'kids', 'scores', 'diy', 'faq'])
  })

  it('puts the sats, coins and chores explainers in the FAQ, after the parent questions', () => {
    const { container } = landing()
    const all = [...container.querySelectorAll('#faq summary')].map((d) => d.textContent)
    expect(all).toEqual(expect.arrayContaining(ECONOMY_QUESTIONS.map((p) => p.q)))
    expect(all.indexOf(ECONOMY_QUESTIONS[0].q)).toBeGreaterThan(all.indexOf(PARENT_QUESTIONS[0].q))
    expect(container.querySelector('#buy')).toBeNull()
    expect(container.querySelector('#how')).toBeNull()
  })

  it('answers every parent question once, in the FAQ', () => {
    const { container } = landing()
    const all = [...container.querySelectorAll('#faq summary')].map((d) => d.textContent)
    const qs = all.filter((q) => PARENT_QUESTIONS.some((p) => p.q === q))
    expect(qs).toEqual(PARENT_QUESTIONS.map((p) => p.q))
    expect(container.querySelector('#parents')).toBeNull()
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
