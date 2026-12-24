/**
 * @vitest-environment jsdom
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import { PostCard, abbreviateLocation } from '@/components/post-card'
import { BIG_WORDS_PALETTE, assignBigWordsColors, bigWordsColor, bigWordsSize } from '@/components/big-words-panel'
import type { Post } from '@/lib/types'

// Mock IntersectionObserver
class IntersectionObserverMock {
  observe = vi.fn()
  disconnect = vi.fn()
  unobserve = vi.fn()
}

global.IntersectionObserver = IntersectionObserverMock as any

// Mock next/navigation
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    prefetch: vi.fn(),
  }),
}))

// Mock next/image
vi.mock('next/image', () => ({
  default: ({ src, alt, ...props }: any) => {
    return React.createElement('img', { src, alt, ...props })
  },
}))

// Mock geocoding functions
vi.mock('@/lib/geocoding', () => ({
  reverseGeocode: vi.fn(),
  getTravelTimes: vi.fn().mockResolvedValue({ walking: null, driving: null }),
  getCurrentLocationWithName: vi.fn().mockResolvedValue(null),
}))

const mockPost: Post = {
  id: 'test-post-1',
  title: 'Test Post',
  description: 'Test description',
  reward: 100,
  user_id: 'user-1',
  created_at: new Date().toISOString(),
  location: 'Austin, Texas',
  latitude: 30.2672,
  longitude: -97.7431,
  image_url: 'https://example.com/image.jpg',
  fixed: false,
  deleted_at: null,
  under_review: false,
}

describe('PostCard image handling', () => {
  it('should show description text instead of image when has_image is false and image_url is null', () => {
    const postWithoutImage: Post = {
      ...mockPost,
      image_url: null,
      has_image: false,
    }

    const { container } = render(<PostCard post={postWithoutImage} />)
    const textArea = container.querySelector('[data-testid="big-words-panel"]')
    
    expect(textArea).toBeTruthy()
    expect(textArea?.textContent).toContain(postWithoutImage.description)
  })

  it('should show description text instead of image when has_image is false and image_url is empty string', () => {
    const postWithoutImage: Post = {
      ...mockPost,
      image_url: '',
      has_image: false,
    }

    const { container } = render(<PostCard post={postWithoutImage} />)
    const textArea = container.querySelector('[data-testid="big-words-panel"]')
    
    expect(textArea).toBeTruthy()
    expect(textArea?.textContent).toContain(postWithoutImage.description)
  })

  it('should use generic placeholder when has_image is true and image_url is null', () => {
    const postWithMissingImage: Post = {
      ...mockPost,
      image_url: null,
      has_image: true,
    }

    const { container } = render(<PostCard post={postWithMissingImage} />)
    const img = container.querySelector('img')
    
    expect(img).toBeTruthy()
    expect(img?.src).toContain('/placeholder.svg')
  })

  it('should use existing image_url when present regardless of has_image', () => {
    const postWithImage: Post = {
      ...mockPost,
      image_url: 'https://example.com/image.jpg',
      has_image: true,
    }

    const { container } = render(<PostCard post={postWithImage} />)
    const img = container.querySelector('img')
    
    expect(img).toBeTruthy()
    expect(img?.src).toContain('https://example.com/image.jpg')
  })

  it('should use existing image_url even when has_image is false (data inconsistency)', () => {
    const postWithInconsistentData: Post = {
      ...mockPost,
      image_url: 'https://example.com/image.jpg',
      has_image: false,
    }

    const { container } = render(<PostCard post={postWithInconsistentData} />)
    const img = container.querySelector('img')
    
    expect(img).toBeTruthy()
    expect(img?.src).toContain('https://example.com/image.jpg')
  })

  it('should use imageUrl (camelCase) if present instead of image_url', () => {
    const postWithCamelCaseUrl: Post = {
      ...mockPost,
      imageUrl: 'https://example.com/camel-case.jpg',
      image_url: 'https://example.com/snake-case.jpg',
      has_image: true,
    }

    const { container } = render(<PostCard post={postWithCamelCaseUrl} />)
    const img = container.querySelector('img')
    
    expect(img).toBeTruthy()
    expect(img?.src).toContain('https://example.com/camel-case.jpg')
  })
})

describe('PostCard big-words style (no photo)', () => {
  const photoless: Post = { ...mockPost, id: 'chore-abc-123', image_url: undefined, has_image: false }

  it('puts only the words in the colour block, in the photo frame', () => {
    const { container } = render(<PostCard post={{ ...photoless, reward: 1500, created_by: 'Sam Parent' }} />)
    const frame = container.querySelector('.image-frame')
    const panel = frame?.querySelector('[data-testid="big-words-panel"]')
    expect(panel).toBeTruthy()
    expect(panel?.querySelector('p')?.className).toContain('font-extrabold')
    expect(panel?.textContent).toBe('Test description')
    // No meta or reward inside the colour
    expect(panel?.textContent).not.toContain('Sam P.')
    expect(panel?.textContent).not.toContain('1.5k')
    expect(frame?.querySelector('img')).toBeNull()
  })

  it("keeps the photo card's bottom section, without the title", async () => {
    const { container, findByText } = render(
      <PostCard
        post={{ ...photoless, reward: 1500, created_by: 'Sam Parent', group: { id: 'g1', name: 'Household' } as any }}
      />,
    )
    const footer = container.querySelector('.image-frame')!.nextElementSibling as HTMLElement
    expect(footer.textContent).not.toContain('Test description')
    expect(footer.textContent).toContain('Sam P.')
    expect(footer.textContent).toContain('Household')
    expect(footer.querySelector('.marker-container')).toBeTruthy()
    expect(footer.textContent).toContain('1.5k')
    // Location comes back, in the same place as on photo cards
    expect(await findByText('Austin')).toBeTruthy()
    expect(footer.className).toContain('h-[94px]')
  })

  it('gives a post the same colour on every render', () => {
    const first = render(<PostCard post={photoless} />)
    const a = first.container.querySelector('[data-testid="big-words-panel"]') as HTMLElement
    const colorA = a.getAttribute('data-color')
    const styleA = a.getAttribute('style')
    first.unmount()

    const second = render(<PostCard post={{ ...photoless, reward: 999 }} />)
    const b = second.container.querySelector('[data-testid="big-words-panel"]') as HTMLElement
    expect(b.getAttribute('data-color')).toBe(colorA)
    expect(b.getAttribute('style')).toBe(styleA)
    expect(colorA).toBe(bigWordsColor('chore-abc-123').name)
  })

  it("uses the feed's colour when it passes one", () => {
    const other = BIG_WORDS_PALETTE.find((c) => c.name !== bigWordsColor('chore-abc-123').name)!
    const { container } = render(<PostCard post={photoless} bigWordsColorName={other.name} />)
    expect(container.querySelector('[data-testid="big-words-panel"]')?.getAttribute('data-color')).toBe(other.name)
  })

  it('picks from the three brand colours, all of them across posts', () => {
    expect(BIG_WORDS_PALETTE.map((c) => c.name)).toEqual(['green', 'purple', 'orange'])
    const names = new Set<string>()
    for (let i = 0; i < 30; i++) {
      const c = bigWordsColor(`post-${i}`)
      expect(bigWordsColor(`post-${i}`)).toBe(c)
      names.add(c.name)
    }
    expect(names.size).toBe(3)
  })

  it('never puts the same colour on two neighbouring photo-less cards', () => {
    const photo = (id: string) => ({ id, image_url: 'https://example.com/p.jpg', has_image: true })
    const none = (id: string) => ({ id, image_url: null, has_image: false })
    const feed = [
      ...Array.from({ length: 40 }, (_, i) => none(`n-${i}`)),
      photo('p-1'),
      none('after-photo'),
      ...Array.from({ length: 20 }, (_, i) => (i % 3 === 0 ? photo(`p-x${i}`) : none(`m-${i}`))),
    ]
    const colors = assignBigWordsColors(feed)
    for (let i = 1; i < feed.length; i++) {
      const above = colors.get(feed[i - 1].id)
      const here = colors.get(feed[i].id)
      if (above && here) expect(here).not.toBe(above)
    }
    expect(colors.has('p-1')).toBe(false)
    // A photo card breaks the run, so the card after it keeps its own colour
    expect(colors.get('after-photo')).toBe(bigWordsColor('after-photo').name)
    // Same feed, same colours
    expect(assignBigWordsColors(feed)).toEqual(colors)
  })

  it('sizes short jobs bigger and clamps long ones', () => {
    expect(bigWordsSize('Take out the trash')).toBe('xl')
    expect(bigWordsSize('Rake the leaves in the front yard')).toBe('lg')
    const long = 'Clean the bathroom including the counters, the sinks, the mirror and the floor. '.repeat(4)
    expect(bigWordsSize(long)).toBe('md')
    const { container } = render(<PostCard post={{ ...photoless, description: long }} />)
    const p = container.querySelector('[data-testid="big-words-panel"] p')
    expect(p?.className).toContain('line-clamp-5')
    expect(p?.className).toContain('text-[26px]')
  })

  it('keeps the status badge and the review prompt where photo cards have them', () => {
    const { container, getByText } = render(
      <PostCard post={{ ...photoless, under_review: true, user_id: 'me' }} reviewable />,
    )
    expect(container.querySelector('.image-frame')?.textContent).toContain('Fix submitted')
    expect(getByText('Review')).toBeTruthy()
    const badged = render(<PostCard post={{ ...photoless, fixed: true }} showStatusBadge />)
    expect(badged.container.querySelector('.image-frame')?.textContent).toContain('Fixed')
  })

  it('leaves a post with a photo as it was', () => {
    const { container } = render(<PostCard post={mockPost} />)
    expect(container.querySelector('[data-testid="big-words-panel"]')).toBeNull()
    expect(container.querySelector('.image-frame img')?.getAttribute('src')).toBe('https://example.com/image.jpg')
    const footer = container.querySelector('.image-frame')!.nextElementSibling as HTMLElement
    expect(footer.className).toContain('h-[104px]')
    expect(footer.textContent).toContain('Test description')
    expect(footer.querySelector('.marker-container')).toBeTruthy()
  })
})

describe('abbreviateLocation', () => {
  describe('full state name abbreviation', () => {
    it('should abbreviate full US state names to two-letter codes', () => {
      expect(abbreviateLocation('Austin, Texas')).toBe('Austin, TX')
      expect(abbreviateLocation('San Francisco, California')).toBe('San Francisco, CA')
      expect(abbreviateLocation('New York, New York')).toBe('NY, NY')
      expect(abbreviateLocation('Miami, Florida')).toBe('Miami, FL')
      expect(abbreviateLocation('Seattle, Washington')).toBe('Seattle, WA')
    })

    it('should abbreviate state names with multiple words', () => {
      expect(abbreviateLocation('Charlotte, North Carolina')).toBe('Charlotte, NC')
      expect(abbreviateLocation('Charleston, South Carolina')).toBe('Charleston, SC')
      expect(abbreviateLocation('Concord, New Hampshire')).toBe('Concord, NH')
      expect(abbreviateLocation('Trenton, New Jersey')).toBe('Trenton, NJ')
      expect(abbreviateLocation('Santa Fe, New Mexico')).toBe('Santa Fe, NM')
      expect(abbreviateLocation('Fargo, North Dakota')).toBe('Fargo, ND')
      expect(abbreviateLocation('Pierre, South Dakota')).toBe('Pierre, SD')
      expect(abbreviateLocation('Charleston, West Virginia')).toBe('Charleston, WV')
      expect(abbreviateLocation('Providence, Rhode Island')).toBe('Providence, RI')
    })

    it('should handle state-only input', () => {
      expect(abbreviateLocation('Texas')).toBe('TX')
      expect(abbreviateLocation('California')).toBe('CA')
      expect(abbreviateLocation('New York')).toBe('NY')
      expect(abbreviateLocation('Florida')).toBe('FL')
    })
  })

  describe('already abbreviated states', () => {
    it('should preserve already abbreviated state codes', () => {
      expect(abbreviateLocation('Austin, TX')).toBe('Austin, TX')
      expect(abbreviateLocation('San Francisco, CA')).toBe('San Francisco, CA')
      expect(abbreviateLocation('New York, NY')).toBe('NY, NY')
      expect(abbreviateLocation('Miami, FL')).toBe('Miami, FL')
    })

    it('should preserve abbreviation-only input', () => {
      expect(abbreviateLocation('TX')).toBe('TX')
      expect(abbreviateLocation('CA')).toBe('CA')
      expect(abbreviateLocation('NY')).toBe('NY')
    })
  })

  describe('multiple comma-separated parts', () => {
    it('should abbreviate states while preserving other location parts', () => {
      expect(abbreviateLocation('Austin, Texas, USA')).toBe('Austin, TX, USA')
      expect(abbreviateLocation('San Francisco, California, United States')).toBe('San Francisco, CA, United States')
      expect(abbreviateLocation('New York, New York, 10001')).toBe('NY, NY, 10001')
    })

    it('should handle multiple states in one string', () => {
      expect(abbreviateLocation('Texas, California')).toBe('TX, CA')
      expect(abbreviateLocation('New York, Florida, Texas')).toBe('NY, FL, TX')
    })

    it('should abbreviate only recognized state names in mixed input', () => {
      expect(abbreviateLocation('Downtown, Austin, Texas, Area')).toBe('Downtown, Austin, TX, Area')
      expect(abbreviateLocation('Bay Area, California, Region')).toBe('Bay Area, CA, Region')
    })
  })

  describe('non-state terms preservation', () => {
    it('should preserve city names that are not states', () => {
      expect(abbreviateLocation('San Francisco, Bay Area')).toBe('San Francisco, Bay Area')
      expect(abbreviateLocation('Austin, Downtown')).toBe('Austin, Downtown')
      expect(abbreviateLocation('Seattle, Capitol Hill')).toBe('Seattle, Capitol Hill')
    })

    it('should preserve country names', () => {
      expect(abbreviateLocation('London, England')).toBe('London, England')
      expect(abbreviateLocation('Paris, France')).toBe('Paris, France')
      expect(abbreviateLocation('Toronto, Canada')).toBe('Toronto, Canada')
    })

    it('should preserve arbitrary non-state text', () => {
      expect(abbreviateLocation('Custom Location')).toBe('Custom Location')
      expect(abbreviateLocation('123 Main Street')).toBe('123 Main Street')
      expect(abbreviateLocation('Building A, Floor 3')).toBe('Building A, Floor 3')
    })
  })

  describe('whitespace handling', () => {
    it('should trim whitespace around location parts', () => {
      expect(abbreviateLocation('Austin,  Texas')).toBe('Austin, TX')
      expect(abbreviateLocation('Austin ,Texas')).toBe('Austin, TX')
      expect(abbreviateLocation('Austin  ,  Texas  ')).toBe('Austin, TX')
      expect(abbreviateLocation('  San Francisco  ,  California  ')).toBe('San Francisco, CA')
    })

    it('should preserve internal whitespace in location parts', () => {
      expect(abbreviateLocation('New York, New York')).toBe('NY, NY')
      expect(abbreviateLocation('Salt Lake City, Utah')).toBe('Salt Lake City, UT')
      expect(abbreviateLocation('Palo Alto, California')).toBe('Palo Alto, CA')
    })

    it('should handle excessive whitespace', () => {
      expect(abbreviateLocation('Austin,     Texas')).toBe('Austin, TX')
      expect(abbreviateLocation('  Austin  ,    Texas   ')).toBe('Austin, TX')
    })
  })

  describe('case sensitivity', () => {
    it('should require exact case match for state abbreviation', () => {
      // Exact match should abbreviate
      expect(abbreviateLocation('Austin, Texas')).toBe('Austin, TX')
      
      // Different case should NOT abbreviate (preserves original)
      expect(abbreviateLocation('Austin, texas')).toBe('Austin, texas')
      expect(abbreviateLocation('Austin, TEXAS')).toBe('Austin, TEXAS')
      expect(abbreviateLocation('Austin, TeXaS')).toBe('Austin, TeXaS')
    })

    it('should handle case sensitivity for multi-word states', () => {
      expect(abbreviateLocation('Charlotte, North Carolina')).toBe('Charlotte, NC')
      expect(abbreviateLocation('Charlotte, north carolina')).toBe('Charlotte, north carolina')
      expect(abbreviateLocation('Charlotte, NORTH CAROLINA')).toBe('Charlotte, NORTH CAROLINA')
    })
  })

  describe('edge cases', () => {
    it('should handle empty string', () => {
      expect(abbreviateLocation('')).toBe('')
    })

    it('should handle single comma with no content', () => {
      expect(abbreviateLocation(',')).toBe(', ')
      expect(abbreviateLocation(',,,')).toBe(', , , ')
    })

    it('should handle string with only whitespace', () => {
      expect(abbreviateLocation('   ')).toBe('')
      expect(abbreviateLocation('  ,  ')).toBe(', ')
    })

    it('should handle unrecognized state names', () => {
      expect(abbreviateLocation('Austin, FakeState')).toBe('Austin, FakeState')
      expect(abbreviateLocation('City, XYZ')).toBe('City, XYZ')
      expect(abbreviateLocation('Location, NotAState')).toBe('Location, NotAState')
    })

    it('should handle numeric input', () => {
      expect(abbreviateLocation('123, 456')).toBe('123, 456')
      expect(abbreviateLocation('Austin, 78701')).toBe('Austin, 78701')
    })

    it('should handle special characters', () => {
      expect(abbreviateLocation('Austin@Home, Texas')).toBe('Austin@Home, TX')
      expect(abbreviateLocation('San Francisco (Bay), California')).toBe('San Francisco (Bay), CA')
      expect(abbreviateLocation('Location-Name, Texas')).toBe('Location-Name, TX')
    })
  })

  describe('real-world usage patterns', () => {
    it('should handle typical PostCard location display formats', () => {
      // City, State format (most common)
      expect(abbreviateLocation('Austin, Texas')).toBe('Austin, TX')
      expect(abbreviateLocation('San Francisco, California')).toBe('San Francisco, CA')
      
      // State only
      expect(abbreviateLocation('Texas')).toBe('TX')
      
      // Already abbreviated
      expect(abbreviateLocation('Austin, TX')).toBe('Austin, TX')
    })

    it('should handle reverse geocoding results format', () => {
      // Format returned by reverseGeocode: "City, ST"  
      // Already abbreviated states should remain as-is
      expect(abbreviateLocation('San Francisco, CA')).toBe('San Francisco, CA')
      // Note: "New York" as a city name gets abbreviated because it matches the state name
      // This is a known limitation - the function abbreviates ALL state names regardless of position
      expect(abbreviateLocation('New York, NY')).toBe('NY, NY')
    })

    it('should handle coordinate fallback strings', () => {
      // Sometimes coordinates are stored as location strings
      expect(abbreviateLocation('37.7749, -122.4194')).toBe('37.7749, -122.4194')
      expect(abbreviateLocation('-33.8688, 151.2093')).toBe('-33.8688, 151.2093')
    })
  })

  describe('all 50 US states coverage', () => {
    it('should abbreviate all 50 US states correctly', () => {
      // Testing a comprehensive set to ensure mapping completeness
      const stateTests = [
        ['Alabama', 'AL'],
        ['Alaska', 'AK'],
        ['Arizona', 'AZ'],
        ['Arkansas', 'AR'],
        ['California', 'CA'],
        ['Colorado', 'CO'],
        ['Connecticut', 'CT'],
        ['Delaware', 'DE'],
        ['Florida', 'FL'],
        ['Georgia', 'GA'],
        ['Hawaii', 'HI'],
        ['Idaho', 'ID'],
        ['Illinois', 'IL'],
        ['Indiana', 'IN'],
        ['Iowa', 'IA'],
        ['Kansas', 'KS'],
        ['Kentucky', 'KY'],
        ['Louisiana', 'LA'],
        ['Maine', 'ME'],
        ['Maryland', 'MD'],
        ['Massachusetts', 'MA'],
        ['Michigan', 'MI'],
        ['Minnesota', 'MN'],
        ['Mississippi', 'MS'],
        ['Missouri', 'MO'],
        ['Montana', 'MT'],
        ['Nebraska', 'NE'],
        ['Nevada', 'NV'],
        ['New Hampshire', 'NH'],
        ['New Jersey', 'NJ'],
        ['New Mexico', 'NM'],
        ['New York', 'NY'],
        ['North Carolina', 'NC'],
        ['North Dakota', 'ND'],
        ['Ohio', 'OH'],
        ['Oklahoma', 'OK'],
        ['Oregon', 'OR'],
        ['Pennsylvania', 'PA'],
        ['Rhode Island', 'RI'],
        ['South Carolina', 'SC'],
        ['South Dakota', 'SD'],
        ['Tennessee', 'TN'],
        ['Texas', 'TX'],
        ['Utah', 'UT'],
        ['Vermont', 'VT'],
        ['Virginia', 'VA'],
        ['Washington', 'WA'],
        ['West Virginia', 'WV'],
        ['Wisconsin', 'WI'],
        ['Wyoming', 'WY'],
      ]

      stateTests.forEach(([fullName, abbreviation]) => {
        expect(abbreviateLocation(fullName)).toBe(abbreviation)
        expect(abbreviateLocation(`City, ${fullName}`)).toBe(`City, ${abbreviation}`)
      })
    })
  })

  describe('expiration display', () => {
    it('should render expiration time when expires_at is set to a future date', () => {
      const futureDate = new Date(Date.now() + 2 * 86400_000).toISOString() // 2 days from now
      const postWithExpiry: Post = {
        ...mockPost,
        expires_at: futureDate,
      }

      const { container } = render(<PostCard post={postWithExpiry} />)
      
      // Should show "expires 2d" or similar
      expect(container.textContent).toMatch(/expires \d+d/)
    })

    it('should render "expired" when expires_at is in the past', () => {
      const pastDate = new Date(Date.now() - 3600_000).toISOString() // 1 hour ago
      const postWithExpiry: Post = {
        ...mockPost,
        expires_at: pastDate,
      }

      const { container } = render(<PostCard post={postWithExpiry} />)
      
      expect(container.textContent).toContain('expired')
    })

    it('should render minutes when expiring within an hour', () => {
      const soonDate = new Date(Date.now() + 30 * 60_000).toISOString() // 30 minutes
      const postWithExpiry: Post = {
        ...mockPost,
        expires_at: soonDate,
      }

      const { container } = render(<PostCard post={postWithExpiry} />)
      
      expect(container.textContent).toMatch(/expires \d+m/)
    })

    it('should render hours when expiring within a day', () => {
      const hoursDate = new Date(Date.now() + 12 * 3600_000).toISOString() // 12 hours
      const postWithExpiry: Post = {
        ...mockPost,
        expires_at: hoursDate,
      }

      const { container } = render(<PostCard post={postWithExpiry} />)
      
      expect(container.textContent).toMatch(/expires \d+h/)
    })

    it('should render weeks when expiring beyond a week', () => {
      const weeksDate = new Date(Date.now() + 14 * 86400_000).toISOString() // 2 weeks
      const postWithExpiry: Post = {
        ...mockPost,
        expires_at: weeksDate,
      }

      const { container } = render(<PostCard post={postWithExpiry} />)
      
      expect(container.textContent).toMatch(/expires \d+w/)
    })

    it('should NOT render expiration when expires_at is null', () => {
      const postWithoutExpiry: Post = {
        ...mockPost,
        expires_at: null,
      }

      const { container } = render(<PostCard post={postWithoutExpiry} />)
      
      // Should not contain any expiration-related text
      expect(container.textContent).not.toMatch(/expires/)
      expect(container.textContent).not.toMatch(/expired/)
    })

    it('should NOT render expiration when expires_at is undefined', () => {
      const postWithoutExpiry: Post = {
        ...mockPost,
        // expires_at not set
      }

      const { container } = render(<PostCard post={postWithoutExpiry} />)
      
      expect(container.textContent).not.toMatch(/expires/)
      expect(container.textContent).not.toMatch(/expired/)
    })
  })
})
