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
      <ReferralBanner friendName="Robin" petName="Chewy" petType="dog" wearing="cowboy" discountUsdCents={500} petArt={petWearingArt('dog', 'cowboy')} />
    )
    const text = container.textContent!
    expect(text).toContain('A rare ticket from Robin')
    expect(text).toContain("You're invited!")
    expect(text).toContain('$5 off your SatoshiPet.')
    // The stub shows the kid's name, not the pet's
    expect(container.querySelector('.spr-name')!.textContent).toBe('ROBIN')
    expect(text).not.toContain('CHEWY')
    expect(container.querySelector('.spr-seal')!.textContent).toBe('$5off')
    expect(getByRole('img', { name: "Chewy, Robin's pet" })).toBeTruthy()
    // Every frame of the pet's happy animation, cycling
    expect(container.querySelectorAll('svg path').length).toBe(petWearingArt('dog', 'cowboy').frames.length)
    expect(container.querySelectorAll('svg path').length).toBeGreaterThan(2)
    expect(container.querySelector('.spr-hop')).not.toBeNull()
    expect(container.querySelector('[data-wearing="cowboy"]')).not.toBeNull()
    // Motion stops for people who ask for less
    expect(container.querySelector('style')!.textContent).toMatch(/prefers-reduced-motion:reduce/)
  })

  it('shows the discount in sats, with the dollars, once the rate is known', () => {
    const { container } = render(<ReferralBanner friendName="Sam" petName={null} petType={null} wearing={null} discountUsdCents={500} discountSats={5000} petArt={null} />)
    expect(container.textContent).toContain('5,000 sats (≈ $5) off your SatoshiPet.')
  })

  it('follows a different discount, and copes with a friend who has no pet yet', () => {
    const { container } = render(<ReferralBanner friendName="Sam" petName={null} petType={null} wearing={null} discountUsdCents={750} petArt={null} />)
    expect(container.textContent).toContain('$7.50 off your SatoshiPet.')
    expect(container.querySelector('.spr-seal')!.textContent).toBe('$7.50off')
    expect(container.querySelector('svg')).toBeNull()
  })
})

describe('landing prices', () => {
  const base = {
    onOrder: () => {}, orderWord: 'Order', sats: null, faqs: [], firmwareHref: '#', stlHref: '#', signupHref: '#', connectHref: '#', leaderboardHref: '#',
  }
  it('headlines the round sats price with the dollars beside it, the card price as the second line, and no pre-order wording', () => {
    const { container } = render(
      <SatoshiPetLanding {...base} price="$45" sats="46,000" priceNote="or $50 by card" />
    )
    expect(container.querySelector('[data-price]')!.textContent).toBe('46,000 sats≈ $45')
    expect(container.querySelector('[data-usd]')!.textContent).toBe('≈ $45')
    expect(container.querySelector('[data-price-note]')!.textContent).toBe('or $50 by card')
    expect(container.textContent).not.toMatch(/pre-order|save \d+%/i)
    expect(container.querySelector('[data-was-price]')).toBeNull()
    expect(container.textContent).not.toMatch(/in stock|Bitcoin Lightning/i)
    expect(container.textContent).not.toMatch(/right away|business days/i)
  })

  it('shows the dollars in bitcoin until the rate is known', () => {
    const { container } = render(<SatoshiPetLanding {...base} price="$45" />)
    expect(container.querySelector('[data-price]')!.textContent).toBe('$45in bitcoin')
    expect(container.querySelector('[data-usd]')).toBeNull()
  })

  it('on a referral page with the rate known: the round friend sats, with the regular round sats struck through', () => {
    const { container } = render(<SatoshiPetLanding {...base} price="$40" sats="41,000" wasPrice="$45" wasSats="46,000" />)
    expect(container.querySelector('[data-was-price]')!.textContent).toBe('46,000 sats')
    expect(container.querySelector('[data-was-price]')!.getAttribute('aria-label')).toBe('Was 46,000 sats')
    expect(container.querySelector('[data-friend-price]')!.textContent).toBe('41,000 sats≈ $40Friend price')
  })

  it('on a referral page: the friend price with the bitcoin price struck through, under the banner', () => {
    const { container } = render(
      <SatoshiPetLanding {...base} price="$40" wasPrice="$45" banner={<div data-testid="b">banner</div>} />
    )
    expect(container.querySelector('[data-was-price]')!.tagName).toBe('S')
    expect(container.querySelector('[data-was-price]')!.textContent).toBe('$45')
    // The usual price keeps its usual look (coin, big type); the friend price is the new one
    expect(container.querySelector('[data-was-price] img')).not.toBeNull()
    expect(container.querySelector('[data-friend-price]')!.textContent).toContain('$40')
    expect(container.querySelector('[data-friend-price]')!.textContent).toContain('in bitcoin')
    expect(container.querySelector('[data-friend-price]')!.textContent).toContain('Friend price')
    expect(container.querySelector('.spv')!.firstElementChild!.getAttribute('data-testid')).toBe('b')
  })
})
