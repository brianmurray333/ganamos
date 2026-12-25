/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { ReferralBanner } from '@/app/satoshi-pet/referral-banner'
import { SatoshiPetLanding } from '@/app/satoshi-pet/landing'
import { petWearingArt } from '@/lib/pet-shop/pet-art'

describe('the referral banner (Holo foil)', () => {
  it("shows the friend's first name, their pet in its item and the discount from the server constant", () => {
    const { container, getByRole } = render(
      <ReferralBanner friendName="Robin" petName="Chewy" petType="dog" wearing="cowboy" discountSats={10000} petArt={petWearingArt('dog', 'cowboy')} />
    )
    const text = container.textContent!
    expect(text).toContain('A rare ticket from Robin')
    expect(text).toContain("You're invited!")
    expect(text).toContain('10,000 sats off your SatoshiPet.')
    // The stub shows the kid's name, not the pet's
    expect(container.querySelector('.spr-name')!.textContent).toBe('ROBIN')
    expect(text).not.toContain('CHEWY')
    expect(container.querySelector('.spr-seal')!.textContent).toBe('10ksats off')
    expect(getByRole('img', { name: "Chewy, Robin's pet" })).toBeTruthy()
    // Every frame of the pet's happy animation, cycling
    expect(container.querySelectorAll('svg path').length).toBe(petWearingArt('dog', 'cowboy').frames.length)
    expect(container.querySelectorAll('svg path').length).toBeGreaterThan(2)
    expect(container.querySelector('.spr-hop')).not.toBeNull()
    expect(container.querySelector('[data-wearing="cowboy"]')).not.toBeNull()
    // Motion stops for people who ask for less
    expect(container.querySelector('style')!.textContent).toMatch(/prefers-reduced-motion:reduce/)
  })

  it('follows a different discount, and copes with a friend who has no pet yet', () => {
    const { container } = render(<ReferralBanner friendName="Sam" petName={null} petType={null} wearing={null} discountSats={5000} petArt={null} />)
    expect(container.textContent).toContain('5,000 sats off your SatoshiPet.')
    expect(container.querySelector('.spr-seal')!.textContent).toBe('5ksats off')
    expect(container.querySelector('svg')).toBeNull()
  })
})

describe('landing prices', () => {
  const base = {
    onOrder: () => {}, orderWord: 'Order', usd: null, faqs: [], firmwareHref: '#', stlHref: '#', signupHref: '#', connectHref: '#', leaderboardHref: '#',
  }
  it('shows the list price, with no pre-order wording', () => {
    const { container } = render(<SatoshiPetLanding {...base} price="120k" />)
    expect(container.textContent).toContain('120k sats')
    expect(container.textContent).not.toMatch(/pre-order|save \\d+%/i)
    expect(container.querySelector('[data-was-price]')).toBeNull()
    expect(container.textContent).toMatch(/in stock and ready to ship/i)
    expect(container.textContent).not.toMatch(/right away|business days/i)
  })

  it('on a referral page: the friend price with the list price struck through, under the banner', () => {
    const { container } = render(
      <SatoshiPetLanding {...base} price="110k" wasPrice="120k" banner={<div data-testid="b">banner</div>} />
    )
    expect(container.querySelector('[data-was-price]')!.tagName).toBe('S')
    expect(container.querySelector('[data-was-price]')!.textContent).toBe('120k sats')
    // The usual price keeps its usual look (coin, big type); the friend price is the new one
    expect(container.querySelector('[data-was-price] img')).not.toBeNull()
    expect(container.querySelector('[data-friend-price]')!.textContent).toContain('110k sats')
    expect(container.textContent).toContain('110k sats')
    expect(container.querySelector('[data-friend-price]')!.textContent).toContain('Friend price')
    expect(container.querySelector('.spv')!.firstElementChild!.getAttribute('data-testid')).toBe('b')
  })
})
