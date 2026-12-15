import { describe, it, expect } from 'vitest'
import { cityFromAddress } from '@/lib/post-preview'

describe('cityFromAddress', () => {
  it.each([
    ['Chimpanzees, Golf Links Road, Oakland, CA, USA', 'Oakland'],
    ['Wishbone Bridge, Austin, TX', 'Austin'],
    ['410 Cliffside Dr, Danville, CA', 'Danville'],
    ['123 Main St, Danville, CA 94526, USA', 'Danville'],
    ['Symphonic Sculpture, 1121 Ninotaira, Hakone, Kanagawa, Japan', 'Hakone'],
    ['Togendai Boathouse, Hakone, Kanagawa', 'Hakone'],
    ['Nara Park, Nara, Japan', 'Nara'],
    ['Austin, TX', 'Austin'],
    ['San Francisco', 'San Francisco'],
  ])('%s -> %s', (address, city) => {
    expect(cityFromAddress(address)).toBe(city)
  })

  it('gives nothing for coordinates or nothing', () => {
    expect(cityFromAddress('37.82, -121.99')).toBeNull()
    expect(cityFromAddress(null)).toBeNull()
    expect(cityFromAddress('')).toBeNull()
  })
})
