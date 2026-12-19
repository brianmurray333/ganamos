/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'
import { useParams, useRouter } from 'next/navigation'
import PostDetailPage from '@/app/post/[id]/page'
import { createBrowserSupabaseClient } from '@/lib/supabase'
import { createTestPostData, TEST_USER_IDS } from '@/tests/mocks'

// Mock Next.js navigation hooks
vi.mock('next/navigation', async () => {
  const actual = await vi.importActual('next/navigation')
  return {
    ...actual,
    useParams: vi.fn(),
    useRouter: vi.fn(),
    useSearchParams: vi.fn(() => new URLSearchParams()),
    usePathname: vi.fn(() => '/post/test-id'),
  }
})

// Mock Next.js Image component
vi.mock('next/image', () => ({
  default: ({ src, alt, ...props }: any) => {
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
    return <img src={src} alt={alt} {...props} />
  },
}))

// Mock dynamic components
vi.mock('next/dynamic', () => ({
  default: (fn: any) => {
    return fn
  },
}))

// Mock external modules and components
vi.mock('@/components/camera-capture', () => ({
  CameraCapture: () => <div>CameraCapture</div>,
}))

vi.mock('@/components/bitcoin-logo', () => ({
  BitcoinLogo: () => <div>BitcoinLogo</div>,
}))

vi.mock('@/components/post-detail-skeleton', () => ({
  default: () => <div>Loading...</div>,
}))

vi.mock('@/components/static-map-widget', () => ({
  StaticMapWidget: () => <div>StaticMapWidget</div>,
}))

vi.mock('@/components/lightning-invoice-modal', () => ({
  LightningInvoiceModal: () => <div>LightningInvoiceModal</div>,
}))

// Mock utility modules
vi.mock('@/lib/mock-location', () => ({
  getCurrentLocation: vi.fn(() => ({ lat: 0, lng: 0 })),
}))

vi.mock('@/lib/geocoding', () => ({
  reverseGeocode: vi.fn(),
}))

vi.mock('@/lib/storage', () => ({
  uploadImage: vi.fn(),
  generateImagePath: vi.fn(),
  isBase64Image: vi.fn(),
}))

vi.mock('@/lib/transaction-emails', () => ({
  sendIssueFixedEmail: vi.fn(),
}))

vi.mock('@/app/actions/post-actions', () => ({
  markPostFixedAnonymouslyAction: vi.fn(),
  submitAnonymousFixForReviewAction: vi.fn(),
}))

// @/lib/supabase mock provided by tests/setup.ts

// Mock auth context: the viewer is TEST_USER_IDS.PRIMARY
// Stable object (like the real provider): the page has effects keyed on `user`.
const mockAuth = vi.hoisted(() => ({
  user: { id: '' },
  profile: { name: 'Test User' },
  activeUserId: '',
  updateBalance: () => {},
  refreshProfile: () => {},
  sessionLoaded: true,
  accountResolved: true,
  connectedAccounts: [],
  mainAccountProfile: null,
}))
vi.mock('@/components/auth-provider', () => ({
  useAuth: vi.fn(() => mockAuth),
}))

// Mock toast notifications
vi.mock('@/components/ui/toast', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}))
import { useSearchParams } from 'next/navigation'

/**
 * A review link (/post/:id?verify=true&fixer=<username>, as sent when a fix is
 * marked done on a SatoshiPet) opens the "Review fix" screen. Only someone who
 * can approve it may see that screen: the poster. The fixer gets the job page
 * with "Withdraw submission" instead of an Approve button they can't use.
 */

const POSTER = TEST_USER_IDS.CHILD
const FIXER = TEST_USER_IDS.PRIMARY
const fixerProfile = { id: FIXER, username: 'the-fixer', name: 'The Fixer', avatar_url: null }

function devicePost() {
  return {
    ...createTestPostData(POSTER, { title: 'Take off this sock' }),
    id: 'job-1',
    group_id: null,
    fixed: false,
    under_review: true,
    submitted_fix_by_id: FIXER,
    submitted_fix_image_url: null,
    submitted_fix_proof_text: null,
    deleted_at: null,
  }
}

describe('PostDetailPage - review link', () => {
  let client: any
  let table = ''

  function setup(viewer: string) {
    mockAuth.user.id = viewer
    mockAuth.activeUserId = viewer
    vi.mocked(useRouter).mockReturnValue({ push: vi.fn(), back: vi.fn(), refresh: vi.fn(), replace: vi.fn() } as any)
    vi.mocked(useParams).mockReturnValue({ id: 'job-1' })
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('verify=true&fixer=the-fixer') as any)
    const answer = () =>
      Promise.resolve(
        table === 'posts' ? { data: devicePost(), error: null }
          : table === 'profiles' ? { data: fixerProfile, error: null }
          : { data: null, error: null },
      )
    client = {
      from: vi.fn((t: string) => { table = t; return client }),
      select: vi.fn(() => client),
      eq: vi.fn(() => client),
      in: vi.fn(() => client),
      order: vi.fn(() => client),
      limit: vi.fn(() => client),
      single: vi.fn(answer),
      maybeSingle: vi.fn(answer),
      update: vi.fn(() => client),
      insert: vi.fn(() => client),
      rpc: vi.fn(() => Promise.resolve({ data: null, error: null })),
      channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis(), unsubscribe: vi.fn() })),
      removeChannel: vi.fn(),
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: viewer } }, error: null }) },
    }
    vi.mocked(createBrowserSupabaseClient).mockReturnValue(client)
  }

  afterEach(() => {
    vi.clearAllMocks()
  })

  it("doesn't show the fixer an Approve button; they get Withdraw submission", async () => {
    setup(FIXER)
    render(<PostDetailPage params={{ id: 'job-1' }} />)
    await waitFor(() => expect(screen.getByText('Withdraw submission')).toBeInTheDocument())
    await new Promise((r) => setTimeout(r, 30))
    expect(screen.queryByText(/Approve & pay/)).not.toBeInTheDocument()
    expect(screen.queryByText('Review fix')).not.toBeInTheDocument()
  })

  it('shows the poster the review screen', async () => {
    setup(POSTER)
    render(<PostDetailPage params={{ id: 'job-1' }} />)
    await waitFor(() => expect(screen.getByText(/Approve & pay/)).toBeInTheDocument())
    expect(screen.queryByText('Withdraw submission')).not.toBeInTheDocument()
  })
})
