import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/l402', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/l402')>()),
  createL402Challenge: vi.fn(),
  verifyL402Token: vi.fn(),
  parseL402Header: vi.fn(),
}))

vi.mock('@/app/actions/post-actions', () => ({
  submitAnonymousFixForReviewAction: vi.fn(),
}))

const mockInsert = vi.fn()
const mockTokenDelete = vi.fn()
const mockPostsUpdate = vi.fn()
let postsUpdateResult: any = { data: [{ id: 'post' }], error: null }
function chain(result: any): any {
  const c: any = {}
  for (const m of ['eq', 'is', 'neq']) c[m] = vi.fn(() => c)
  c.select = vi.fn(() => Promise.resolve(result))
  return c
}

vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: vi.fn(() => ({
    from: vi.fn((table: string) => {
      if (table === 'l402_used_tokens') {
        return {
          insert: mockInsert,
          delete: () => {
            const filters: Record<string, unknown> = {}
            const c: any = {
              eq: (k: string, v: unknown) => {
                filters[k] = v
                if (Object.keys(filters).length === 2) {
                  mockTokenDelete(filters)
                  return Promise.resolve({ error: null })
                }
                return c
              },
            }
            return c
          },
        }
      }
      if (table === 'posts') {
        return {
          update: (values: any) => {
            mockPostsUpdate(values)
            return chain(postsUpdateResult)
          },
        }
      }
      return {}
    }),
  })),
}))

import * as l402 from '@/lib/l402'
import * as postActions from '@/app/actions/post-actions'
import { POST } from '@/app/api/fixes/route'

function createMockRequest(body: any, authHeader?: string): NextRequest {
  const headers = new Headers()
  if (authHeader) {
    headers.set('Authorization', authHeader)
  }
  return {
    json: vi.fn().mockResolvedValue(body),
    headers,
    method: 'POST',
  } as any
}

describe('POST /api/fixes - Replay Protection', () => {
  const originalNodeEnv = process.env.NODE_ENV

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.NODE_ENV = 'production'
    mockInsert.mockResolvedValue({ error: null })
    postsUpdateResult = { data: [{ id: 'post' }], error: null }
  })

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv
    vi.restoreAllMocks()
  })

  it('should reject duplicate L402 token with 409 Conflict', async () => {
    const mockToken = { macaroon: 'mock-mac', preimage: 'mock-pre' }
    vi.mocked(l402.parseL402Header).mockReturnValue(mockToken as any)
    vi.mocked(l402.verifyL402Token).mockResolvedValue({
      success: true,
      paymentHash: 'replay-hash-123',
      macaroon: {} as any,
    })

    mockInsert.mockResolvedValue({ error: { code: '23505', message: 'duplicate key' } })

    const body = { post_id: 'post-1', proof_text: 'I fixed it' }
    const request = createMockRequest(body, 'L402 mock-mac:mock-pre')
    const response = await POST(request)
    const data = await response.json()

    expect(response.status).toBe(409)
    expect(data.error).toContain('already been used')
    expect(postActions.submitAnonymousFixForReviewAction).not.toHaveBeenCalled()
  })

  it('should allow first use of L402 token for fix submission', async () => {
    const mockToken = { macaroon: 'mock-mac', preimage: 'mock-pre' }
    vi.mocked(l402.parseL402Header).mockReturnValue(mockToken as any)
    vi.mocked(l402.verifyL402Token).mockResolvedValue({
      success: true,
      paymentHash: 'new-hash-456',
      macaroon: {} as any,
    })
    vi.mocked(postActions.submitAnonymousFixForReviewAction).mockResolvedValue({
      success: true,
    } as any)

    mockInsert.mockResolvedValue({ error: null })

    const body = { post_id: 'post-1', proof_text: 'I fixed it' }
    const request = createMockRequest(body, 'L402 mock-mac:mock-pre')
    const response = await POST(request)
    const data = await response.json()

    expect(response.status).toBe(201)
    expect(data.success).toBe(true)
    expect(postActions.submitAnonymousFixForReviewAction).toHaveBeenCalled()
    // The verified L402 hash (the fixer's credential) is linked server-side
    expect(mockPostsUpdate).toHaveBeenCalledWith({ submitted_fix_payment_hash: 'new-hash-456' })
  })

  it('should record payment hash with correct endpoint', async () => {
    const mockToken = { macaroon: 'mock-mac', preimage: 'mock-pre' }
    vi.mocked(l402.parseL402Header).mockReturnValue(mockToken as any)
    vi.mocked(l402.verifyL402Token).mockResolvedValue({
      success: true,
      paymentHash: 'hash-to-record',
      macaroon: {} as any,
    })
    vi.mocked(postActions.submitAnonymousFixForReviewAction).mockResolvedValue({
      success: true,
    } as any)

    mockInsert.mockResolvedValue({ error: null })

    const body = { post_id: 'post-1', proof_text: 'I fixed it' }
    const request = createMockRequest(body, 'L402 mock-mac:mock-pre')
    await POST(request)

    expect(mockInsert).toHaveBeenCalledWith({
      payment_hash: 'hash-to-record',
      endpoint: 'POST /api/fixes',
    })
  })

  it('should still validate request body after replay check passes', async () => {
    const mockToken = { macaroon: 'mock-mac', preimage: 'mock-pre' }
    vi.mocked(l402.parseL402Header).mockReturnValue(mockToken as any)
    vi.mocked(l402.verifyL402Token).mockResolvedValue({
      success: true,
      paymentHash: 'hash-789',
      macaroon: {} as any,
    })

    mockInsert.mockResolvedValue({ error: null })

    const body = { post_id: 'post-1' } // missing proof_text and proof_image_url
    const request = createMockRequest(body, 'L402 mock-mac:mock-pre')
    const response = await POST(request)
    const data = await response.json()

    expect(response.status).toBe(400)
    expect(data.error).toContain('proof_text or proof_image_url')
  })

  it('does not spend the token on a malformed request', async () => {
    vi.mocked(l402.parseL402Header).mockReturnValue({ macaroon: 'mock-mac', preimage: 'mock-pre' } as any)
    vi.mocked(l402.verifyL402Token).mockResolvedValue({ success: true, paymentHash: 'hash-1', macaroon: {} as any })

    const response = await POST(createMockRequest({}, 'L402 mock-mac:mock-pre')) // no post_id
    expect(response.status).toBe(400)
    expect(mockInsert).not.toHaveBeenCalled()
    expect(postActions.submitAnonymousFixForReviewAction).not.toHaveBeenCalled()
  })

  it('gives the token back when the submission is refused', async () => {
    vi.mocked(l402.parseL402Header).mockReturnValue({ macaroon: 'mock-mac', preimage: 'mock-pre' } as any)
    vi.mocked(l402.verifyL402Token).mockResolvedValue({ success: true, paymentHash: 'hash-2', macaroon: {} as any })
    vi.mocked(postActions.submitAnonymousFixForReviewAction).mockResolvedValue({ success: false, error: 'Post already fixed' } as any)

    const response = await POST(createMockRequest({ post_id: 'post-1', proof_text: 'done' }, 'L402 mock-mac:mock-pre'))
    const data = await response.json()
    expect(response.status).toBe(400)
    expect(data).toMatchObject({ error: 'Post already fixed', token_reusable: true })
    expect(mockInsert).toHaveBeenCalledTimes(1)
    expect(mockTokenDelete).toHaveBeenCalledWith({ payment_hash: 'hash-2', endpoint: 'POST /api/fixes' })
  })

  it('only accepts tokens issued for the fixes endpoint', async () => {
    vi.mocked(l402.parseL402Header).mockReturnValue({ macaroon: 'mock-mac', preimage: 'mock-pre' } as any)
    vi.mocked(l402.verifyL402Token).mockResolvedValue({ success: true, paymentHash: 'hash-3', macaroon: {} as any })
    vi.mocked(postActions.submitAnonymousFixForReviewAction).mockResolvedValue({ success: true } as any)

    await POST(createMockRequest({ post_id: 'post-1', proof_text: 'done' }, 'L402 mock-mac:mock-pre'))
    expect(l402.verifyL402Token).toHaveBeenCalledWith(expect.anything(), { service: 'ganamos-fixes' })
  })

  it('does not report success when the L402 token could not be linked to the fix', async () => {
    vi.mocked(l402.parseL402Header).mockReturnValue({ macaroon: 'mock-mac', preimage: 'mock-pre' } as any)
    vi.mocked(l402.verifyL402Token).mockResolvedValue({ success: true, paymentHash: 'hash-789', macaroon: {} as any })
    vi.mocked(postActions.submitAnonymousFixForReviewAction).mockResolvedValue({ success: true } as any)
    postsUpdateResult = { data: [], error: null }

    const response = await POST(createMockRequest({ post_id: 'post-1', proof_text: 'done' }, 'L402 mock-mac:mock-pre'))
    const data = await response.json()

    expect(response.status).toBe(500)
    expect(data).toMatchObject({ post_id: 'post-1', payment_hash: 'hash-789' })
    expect(mockPostsUpdate).toHaveBeenCalledTimes(2) // retried once
  })
})
