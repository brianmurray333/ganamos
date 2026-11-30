import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { POST, GET } from '@/app/api/posts/route'
import { NextRequest } from 'next/server'
import {
  createMockPostData,
  createMockL402Token,
  createMockL402Challenge,
  createMockMacaroon,
  mockL402ChallengeSuccess,
  mockL402ChallengeFailure,
  mockL402VerificationSuccess,
  mockL402VerificationFailure,
  mockL402TokenParsingSuccess,
  mockL402TokenParsingFailure,
  mockPostCreationSuccess,
  mockPostCreationFailure,
  expectL402ChallengeResponse,
  expectPostCreatedResponse,
  expectCorsHeadersPresent,
  expectL402ChallengeHeaders,
  expectExposeHeaders,
  createL402AuthHeader,
  expectPostActionCalled,
  expectL402ChallengeCalled,
  createMockGetRequest,
  getApiDocumentation,
  expectApiDocumentationResponse,
  expectDocumentationMatchesConstants,
} from './helpers/posts-api-mocks'

// Mock all external dependencies
vi.mock('@/lib/l402', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/l402')>()),
  createL402Challenge: vi.fn(),
  verifyL402Token: vi.fn(),
  parseL402Header: vi.fn(),
  createL402Headers: vi.fn(),
}))

vi.mock('@/lib/lightning', () => ({
  createInvoice: vi.fn(),
  checkInvoice: vi.fn(),
}))

vi.mock('@/app/actions/post-actions', () => ({
  createFundedAnonymousPostAction: vi.fn(),
}))

const mockInsert = vi.fn()
const mockSupabaseSelect = vi.fn()
const mockSupabaseEq = vi.fn()
const mockSupabaseMaybeSingle = vi.fn()

vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: vi.fn(() => ({
    from: vi.fn((table: string) => {
      if (table === 'l402_used_tokens') {
        return { insert: mockInsert }
      }
      if (table === 'posts') {
        return {
          select: mockSupabaseSelect.mockReturnValue({
            eq: mockSupabaseEq.mockReturnValue({
              maybeSingle: mockSupabaseMaybeSingle,
            }),
          }),
        }
      }
      return {}
    }),
  })),
}))

// Import mocked functions for assertions
import * as l402 from '@/lib/l402'
import * as lightning from '@/lib/lightning'
import * as postActions from '@/app/actions/post-actions'

// Test Constants
const API_ACCESS_FEE = 10
const DEFAULT_JOB_REWARD = 1000
const MIN_JOB_REWARD = 0

// Helper to create mock NextRequest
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

describe('POST /api/posts Integration Tests', () => {
  const originalNodeEnv = process.env.NODE_ENV

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.NODE_ENV = 'production'
    mockInsert.mockResolvedValue({ error: null })
  })

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv
    vi.restoreAllMocks()
  })

  describe('L402 Payment Challenge Flow', () => {
    it('should issue 402 challenge when no Authorization header is provided', async () => {
      const mockPostData = createMockPostData({ reward: 1000 })
      const mockChallenge = createMockL402Challenge()
      
      mockL402ChallengeSuccess(l402, mockChallenge)

      const request = createMockRequest(mockPostData)
      const response = await POST(request)
      const data = await response.json()

      expectL402ChallengeResponse(response, data)
      expectL402ChallengeHeaders(response)
      expectL402ChallengeCalled(l402, 1010, 1000)
      expect(data.total_amount).toBe(1010)
      expect(data.job_reward).toBe(1000)
      expect(data.payment_request).toBe(mockChallenge.invoice)
    })

    it('should use default job reward when reward is not provided in challenge', async () => {
      const mockPostData = createMockPostData({ reward: undefined as any })
      const mockChallenge = createMockL402Challenge()
      
      mockL402ChallengeSuccess(l402, mockChallenge)

      const request = createMockRequest(mockPostData)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(402)
      expect(data.job_reward).toBe(DEFAULT_JOB_REWARD)
      expect(data.total_amount).toBe(DEFAULT_JOB_REWARD + API_ACCESS_FEE)
      expectL402ChallengeCalled(l402, 1010, 1000)
    })

    it('should enforce minimum job reward of 0 sats', async () => {
      const mockPostData = createMockPostData({ reward: -100 })
      const mockChallenge = createMockL402Challenge()
      
      mockL402ChallengeSuccess(l402, mockChallenge)

      const request = createMockRequest(mockPostData)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(402)
      expect(data.job_reward).toBe(MIN_JOB_REWARD)
      expect(data.total_amount).toBe(MIN_JOB_REWARD + API_ACCESS_FEE)
    })

    it('should return 500 when L402 challenge creation fails', async () => {
      const mockPostData = createMockPostData({ reward: 1000 })
      
      mockL402ChallengeFailure(l402, 'Lightning node unavailable')

      const request = createMockRequest(mockPostData)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.error).toContain('Failed to create payment challenge')
      expect(data.error).toContain('Lightning node unavailable')
    })

    it('should include Expose-Headers for L402 challenge in development mode', async () => {
      process.env.NODE_ENV = 'development'
      
      const mockPostData = createMockPostData({ reward: 1000 })
      const mockChallenge = createMockL402Challenge()
      
      mockL402ChallengeSuccess(l402, mockChallenge)

      const request = createMockRequest(mockPostData)
      const response = await POST(request)

      expect(response.status).toBe(402)
      expectExposeHeaders(response)
    })
  })

  describe('L402 Token Authentication', () => {
    it('should return 401 when Authorization header has invalid format', async () => {
      const mockPostData = createMockPostData()
      
      mockL402TokenParsingFailure(l402)

      const request = createMockRequest(mockPostData, 'Bearer invalid-token')
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toContain('Invalid Authorization header format')
      expect(data.error).toContain('Expected: L402 <macaroon>:<preimage>')
    })

    it('should return 401 when L402 token verification fails', async () => {
      const mockPostData = createMockPostData()
      const mockToken = createMockL402Token()
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationFailure(l402, 'Invalid macaroon signature')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toContain('L402 verification failed')
      expect(data.error).toContain('Invalid macaroon signature')
    })

    it('should return 401 when preimage does not match payment hash', async () => {
      const mockPostData = createMockPostData()
      const mockToken = createMockL402Token({ preimage: 'wrong-preimage-1234567890' })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationFailure(l402, 'Preimage does not match payment hash')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toContain('Preimage does not match payment hash')
    })

    it('should return 401 when invoice is not paid', async () => {
      const mockPostData = createMockPostData()
      const mockToken = createMockL402Token()
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationFailure(l402, 'Invoice not paid')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toContain('Invoice not paid')
    })

    it('should return 401 when L402 token has expired', async () => {
      const mockPostData = createMockPostData()
      const expiredMacaroon = createMockMacaroon({ expires: Date.now() - 3600000 })
      const mockToken = createMockL402Token({
        macaroon: Buffer.from(JSON.stringify(expiredMacaroon)).toString('base64'),
      })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationFailure(l402, 'L402 token expired')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toContain('L402 token expired')
    })
  })

  describe('Request Body Validation', () => {
    it('should return 400 when description is missing', async () => {
      const mockPostData = { reward: 1000 } as any
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash)

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toBe('Description is required and must be a string')
    })

    it('should return 400 when description is not a string', async () => {
      const mockPostData = { description: 12345, reward: 1000 } as any
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash)

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toBe('Description is required and must be a string')
    })

    it('should return 400 when reward is negative', async () => {
      const mockPostData = createMockPostData({ reward: -100 })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash)

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toBe('Reward must be a non-negative number')
    })

    it('should return 400 when reward is not a number', async () => {
      const mockPostData = createMockPostData({ reward: 'invalid' as any })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash)

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toBe('Reward must be a non-negative number')
    })

    it('should accept zero as a valid reward amount', async () => {
      const mockPostData = createMockPostData({ reward: 0 })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 10 }) // 0 reward + 10 API fee
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationSuccess(postActions, 'post-123')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(201)
      expect(data.success).toBe(true)
      expect(data.job_reward).toBe(0)
      expect(data.total_paid).toBe(10)
    })
  })

  describe('Payment Amount Verification', () => {
    it('should return 401 when payment amount does not match expected total', async () => {
      const mockPostData = createMockPostData({ reward: 1000 })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 500 }) // Wrong amount
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toContain('Payment amount mismatch')
      expect(data.error).toContain('Expected 1010 sats')
      expect(data.error).toContain('1000 reward + 10 API fee')
      expect(data.error).toContain('token was for 500 sats')
    })

    it('should accept payment when amount matches reward + API fee', async () => {
      const mockPostData = createMockPostData({ reward: 2000 })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 2010 }) // 2000 + 10
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationSuccess(postActions, 'post-123')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(201)
      expect(data.success).toBe(true)
      expect(data.total_paid).toBe(2010)
    })

    it('should use default reward when calculating expected payment if reward not provided', async () => {
      const mockPostData = createMockPostData({ reward: undefined as any })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 1010 }) // Default 1000 + 10
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationSuccess(postActions, 'post-123')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(201)
      expect(data.job_reward).toBe(DEFAULT_JOB_REWARD)
      expect(data.total_paid).toBe(1010)
    })
  })

  describe('Post Creation', () => {
    it('should successfully create post with valid payment and data', async () => {
      const mockPostData = createMockPostData({ reward: 1000 })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 1010 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationSuccess(postActions, 'post-uuid-1234')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expectPostCreatedResponse(response, data)
      expect(data.post_id).toBe('post-uuid-1234')
      expect(data.payment_hash).toBe(paymentHash)
      
      expectPostActionCalled(postActions, {
        description: mockPostData.description,
        reward: 1000,
        funding_r_hash: paymentHash,
      })
    })

    it('should return 500 when post creation fails', async () => {
      const mockPostData = createMockPostData({ reward: 1000 })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 1010 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationFailure(postActions, 'Database connection failed')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.error).toContain('Failed to create post')
      expect(data.error).toContain('Database connection failed')
    })

    it('should pass all post details to createFundedAnonymousPostAction', async () => {
      const mockPostData = createMockPostData({
        description: 'Fix streetlight',
        reward: 1500,
        image_url: 'https://example.com/image.jpg',
        location: 'Main St',
        latitude: 40.7128,
        longitude: -74.0060,
        city: 'New York',
      })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 1510 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationSuccess(postActions, 'post-123')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      await POST(request)

      // API uses location as city when both are provided (see route.ts line 140)
      expect(postActions.createFundedAnonymousPostAction).toHaveBeenCalledWith({
        description: 'Fix streetlight',
        title: mockPostData.title ?? null,
        reward: 1500,
        image_url: 'https://example.com/image.jpg',
        has_image: true,
        location: 'Main St',
        latitude: 40.7128,
        longitude: -74.0060,
        city: 'Main St', // API uses location for city field
        funding_r_hash: paymentHash,
        funding_payment_request: '',
      })
    })

    it('should handle null optional fields in post data', async () => {
      const mockPostData = createMockPostData({
        image_url: null,
        location: null,
        latitude: null,
        longitude: null,
        city: null,
      })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 1010 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationSuccess(postActions, 'post-123')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(201)
      expect(data.success).toBe(true)
      
      expect(postActions.createFundedAnonymousPostAction).toHaveBeenCalledWith(
        expect.objectContaining({
          image_url: null,
          location: null,
          latitude: null,
          longitude: null,
          city: null,
        })
      )
    })
  })

  describe('CORS Configuration', () => {
    it('should include CORS headers in all responses in development mode', async () => {
      process.env.NODE_ENV = 'development'
      
      const mockPostData = createMockPostData()
      const request = createMockRequest(mockPostData)
      
      mockL402ChallengeSuccess(l402, createMockL402Challenge())

      const response = await POST(request)

      expectCorsHeadersPresent(response)
    })

    it('should not include CORS headers in successful post creation in production mode', async () => {
      process.env.NODE_ENV = 'production'
      
      const mockPostData = createMockPostData({ reward: 1000 })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 1010 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationSuccess(postActions, 'post-123')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)

      expect(response.status).toBe(201)
      expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
      expect(response.headers.get('Access-Control-Allow-Methods')).toBeNull()
    })

    it('should include CORS headers in error responses in development mode', async () => {
      process.env.NODE_ENV = 'development'
      
      const mockPostData = { reward: 1000 } as any // Missing description
      const mockToken = createMockL402Token()
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, 'payment-hash-123')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)

      expect(response.status).toBe(400)
      expectCorsHeadersPresent(response)
    })
  })

  describe('Error Handling', () => {
    it('should return 500 with generic error message on unexpected errors', async () => {
      const mockPostData = createMockPostData()
      
      vi.mocked(l402.parseL402Header).mockImplementation(() => {
        throw new Error('Unexpected parsing error')
      })

      const authHeader = 'L402 some-token:some-preimage'
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.error).toBe('Internal server error')
    })

    it('should handle JSON parsing errors gracefully', async () => {
      const request = {
        json: vi.fn().mockRejectedValue(new Error('Invalid JSON')),
        headers: new Headers(),
        method: 'POST',
      } as any

      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.error).toBe('Internal server error')
    })

    it('should log errors to console', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      
      const mockPostData = createMockPostData()
      const testError = new Error('Test error')
      
      vi.mocked(l402.parseL402Header).mockImplementation(() => {
        throw testError
      })

      const authHeader = 'L402 some-token:some-preimage'
      const request = createMockRequest(mockPostData, authHeader)
      await POST(request)

      expect(consoleErrorSpy).toHaveBeenCalledWith('Error in /api/posts:', testError)
      
      consoleErrorSpy.mockRestore()
    })
  })

  describe('Edge Cases', () => {
    it('should handle very large reward amounts', async () => {
      const largeReward = 10000000 // 10M sats
      const mockPostData = createMockPostData({ reward: largeReward })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: largeReward + 10 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationSuccess(postActions, 'post-123')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(201)
      expect(data.job_reward).toBe(largeReward)
      expect(data.total_paid).toBe(largeReward + 10)
    })

    it('should handle very long description strings', async () => {
      const longDescription = 'Fix streetlight. '.repeat(100) // ~1700 characters
      const mockPostData = createMockPostData({ description: longDescription, reward: 1000 })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 1010 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationSuccess(postActions, 'post-123')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(201)
      expect(postActions.createFundedAnonymousPostAction).toHaveBeenCalledWith(
        expect.objectContaining({
          description: longDescription,
        })
      )
    })

    it('should handle missing title field gracefully', async () => {
      const mockPostData = createMockPostData({ reward: 1000 })
      delete (mockPostData as any).title // Remove title field
      
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 1010 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationSuccess(postActions, 'post-123')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(201)
      expect(data.success).toBe(true)
    })

    it('should handle concurrent payment verification requests', async () => {
      const mockPostData1 = createMockPostData({ description: 'Post 1', reward: 1000 })
      const mockPostData2 = createMockPostData({ description: 'Post 2', reward: 2000 })
      
      const mockToken1 = createMockL402Token({ paymentHash: 'hash-1' })
      const mockToken2 = createMockL402Token({ paymentHash: 'hash-2' })
      
      mockL402TokenParsingSuccess(l402, mockToken1)
      vi.mocked(l402.verifyL402Token)
        .mockResolvedValueOnce({
          success: true,
          paymentHash: 'hash-1',
          macaroon: createMockMacaroon({ amount: 1010 }),
        })
        .mockResolvedValueOnce({
          success: true,
          paymentHash: 'hash-2',
          macaroon: createMockMacaroon({ amount: 2010 }),
        })
      
      mockPostCreationSuccess(postActions, 'post-123')

      const authHeader1 = createL402AuthHeader(mockToken1)
      const authHeader2 = createL402AuthHeader(mockToken2)
      
      const request1 = createMockRequest(mockPostData1, authHeader1)
      const request2 = createMockRequest(mockPostData2, authHeader2)

      const [response1, response2] = await Promise.all([
        POST(request1),
        POST(request2),
      ])

      expect(response1.status).toBe(201)
      expect(response2.status).toBe(201)
    })

    it('should handle missing macaroon caveats gracefully', async () => {
      const mockPostData = createMockPostData({ reward: 1000 })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = { ...createMockMacaroon(), caveats: [] } // No caveats
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon as any)
      mockPostCreationSuccess(postActions, 'post-123')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      // Should proceed without amount verification when caveat is missing
      expect(response.status).toBe(201)
      expect(data.success).toBe(true)
    })
  })

  describe('Replay Protection', () => {
    it('should reject duplicate L402 token with 409 Conflict', async () => {
      const mockPostData = createMockPostData({ reward: 1000 })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 1010 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      
      // Simulate unique_violation from the l402_used_tokens table
      mockInsert.mockResolvedValue({ error: { code: '23505', message: 'duplicate key' } })
      mockSupabaseMaybeSingle.mockResolvedValue({ data: { id: 'existing-post-id' }, error: null })

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(409)
      expect(data.error).toContain('already been used')
      expect(data.existing_post_id).toBe('existing-post-id')
      expect(postActions.createFundedAnonymousPostAction).not.toHaveBeenCalled()
    })

    it('should allow first use of L402 token', async () => {
      const mockPostData = createMockPostData({ reward: 1000 })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 1010 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationSuccess(postActions, 'new-post-id')
      mockInsert.mockResolvedValue({ error: null })

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(201)
      expect(data.success).toBe(true)
      expect(data.post_id).toBe('new-post-id')
    })

    it('should include CORS headers in replay rejection in development mode', async () => {
      process.env.NODE_ENV = 'development'
      
      const mockPostData = createMockPostData({ reward: 1000 })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 1010 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockInsert.mockResolvedValue({ error: { code: '23505', message: 'duplicate key' } })
      mockSupabaseMaybeSingle.mockResolvedValue({ data: null, error: null })

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)

      expect(response.status).toBe(409)
      expectCorsHeadersPresent(response)
    })

    it('should return null existing_post_id when post lookup fails', async () => {
      const mockPostData = createMockPostData({ reward: 1000 })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 1010 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockInsert.mockResolvedValue({ error: { code: '23505', message: 'duplicate key' } })
      mockSupabaseMaybeSingle.mockResolvedValue({ data: null, error: null })

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      const response = await POST(request)
      const data = await response.json()

      expect(response.status).toBe(409)
      expect(data.existing_post_id).toBeNull()
    })

    it('should record payment hash with correct endpoint', async () => {
      const mockPostData = createMockPostData({ reward: 1000 })
      const mockToken = createMockL402Token()
      const paymentHash = 'unique-hash-456'
      const mockMacaroon = createMockMacaroon({ amount: 1010 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationSuccess(postActions, 'post-123')
      mockInsert.mockResolvedValue({ error: null })

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      await POST(request)

      expect(mockInsert).toHaveBeenCalledWith({
        payment_hash: paymentHash,
        endpoint: 'POST /api/posts',
      })
    })
  })

  describe('Integration with createFundedAnonymousPostAction', () => {
    it('should pass funding_payment_request as empty string', async () => {
      const mockPostData = createMockPostData({ reward: 1000 })
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 1010 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationSuccess(postActions, 'post-123')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      await POST(request)

      expect(postActions.createFundedAnonymousPostAction).toHaveBeenCalledWith(
        expect.objectContaining({
          funding_payment_request: '',
        })
      )
    })

    it('should use location as city when city is not provided', async () => {
      const mockPostData = createMockPostData({
        location: 'Main Street',
        city: undefined as any,
      })
      delete (mockPostData as any).city
      
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 1010 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationSuccess(postActions, 'post-123')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      await POST(request)

      expect(postActions.createFundedAnonymousPostAction).toHaveBeenCalledWith(
        expect.objectContaining({
          city: 'Main Street',
          location: 'Main Street',
        })
      )
    })

    it('should preserve null values for optional fields', async () => {
      const mockPostData = {
        description: 'Fix issue',
        reward: 1000,
        image_url: null,
        location: null,
        latitude: null,
        longitude: null,
        city: null,
      }
      
      const mockToken = createMockL402Token()
      const paymentHash = 'payment-hash-123'
      const mockMacaroon = createMockMacaroon({ amount: 1010 })
      
      mockL402TokenParsingSuccess(l402, mockToken)
      mockL402VerificationSuccess(l402, paymentHash, mockMacaroon)
      mockPostCreationSuccess(postActions, 'post-123')

      const authHeader = createL402AuthHeader(mockToken)
      const request = createMockRequest(mockPostData, authHeader)
      await POST(request)

      expect(postActions.createFundedAnonymousPostAction).toHaveBeenCalledWith({
        description: 'Fix issue',
        title: null,
        reward: 1000,
        image_url: null,
        has_image: false,
        location: null,
        latitude: null,
        longitude: null,
        city: null,
        funding_r_hash: paymentHash,
        funding_payment_request: '',
      })
    })
  })

  describe('Agent API additions', () => {
    const paid = () => {
      vi.mocked(l402.parseL402Header).mockReturnValue({ macaroon: 'mac', preimage: 'pre' } as any)
      vi.mocked(l402.verifyL402Token).mockResolvedValue({
        success: true,
        paymentHash: 'hash-agent',
        macaroon: { identifier: 'hash-agent', location: 'ganamos-posts', signature: 's', caveats: [{ condition: 'amount', value: '1010' }] },
      } as any)
      mockInsert.mockResolvedValue({ error: null })
      vi.mocked(postActions.createFundedAnonymousPostAction).mockResolvedValue({ success: true, postId: 'p1' })
    }

    it('passes an explicit title through to the stored post', async () => {
      paid()
      await POST(createMockRequest({ description: 'Pick up litter in the park', title: 'Park cleanup', reward: 1000 }, 'L402 mac:pre'))
      expect(postActions.createFundedAnonymousPostAction).toHaveBeenCalledWith(expect.objectContaining({ title: 'Park cleanup' }))
    })

    it('only accepts tokens issued for the posts endpoint', async () => {
      paid()
      await POST(createMockRequest({ description: 'x', reward: 1000 }, 'L402 mac:pre'))
      expect(l402.verifyL402Token).toHaveBeenCalledWith(expect.anything(), { service: 'ganamos-posts' })
    })

    it('caps unpaid challenges per IP', async () => {
      vi.mocked(l402.createL402Challenge).mockResolvedValue({ success: true, challenge: { macaroon: 'm', invoice: 'lnbc' } })
      const req = () => {
        const r = createMockRequest({ description: 'x', reward: 1 })
        r.headers.set('x-forwarded-for', '203.0.113.77')
        return r
      }
      const statuses: number[] = []
      for (let i = 0; i < 21; i++) statuses.push((await POST(req())).status)
      expect(statuses.slice(0, 20).every((st) => st === 402)).toBe(true)
      expect(statuses[20]).toBe(429)
    })
  })
})
