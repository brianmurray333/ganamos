import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  mockDIAApiSuccess,
  mockDIAApiError,
  mockDIAApiNetworkFailure,
  mockDIAApiInvalidData,
  mockDatabaseInsertSuccess,
  mockDatabaseInsertError,
  mockCleanupSuccess,
  mockCleanupError,
  createMockRequestWithAuth,
  createMockRequestWithoutAuth,
  createMockRequestWithVercelHeaders,
  setupTestEnvironment,
  clearTestEnvironment,
  expectDatabaseInsertCalled,
  expectDIAApiCalled,
  expectCleanupCalled,
} from './helpers/bitcoin-price-cron-mocks'

// Mock lib/env to disable mocking for these tests (testing real API integration)
vi.mock('@/lib/env', () => ({
  serverEnv: {
    diaData: {
      useMock: false,
      mockUrl: 'http://localhost:3457/api/mock/dia-data',
      realUrl: 'https://api.diadata.org/v1',
      url: 'https://api.diadata.org/v1', // Use real URL for these tests
      isConfigured: true,
    },
  },
}))

// Mock Supabase client
const mockSupabaseClient = {
  from: vi.fn(),
  rpc: vi.fn(),
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => mockSupabaseClient),
}))

// Import after mocks are set up
import { GET } from '@/app/api/cron/update-bitcoin-price/route'

describe('Bitcoin Price Cron Endpoint Integration Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupTestEnvironment()
  })

  afterEach(() => {
    clearTestEnvironment()
    vi.restoreAllMocks()
  })

  describe('Authentication & Authorization', () => {
    // SECURITY: Vercel headers are not proof of a cron invocation (x-vercel-cron
    // can be sent by anyone; x-vercel-id is on every request). Only the bearer secret counts.
    it('should reject a spoofed x-vercel-cron header without the bearer secret', async () => {
      mockDIAApiSuccess(50000)
      mockDatabaseInsertSuccess(mockSupabaseClient)
      mockCleanupSuccess(mockSupabaseClient)

      const request = createMockRequestWithVercelHeaders('x-vercel-cron')
      const response = await GET(request)

      expect(response.status).toBe(401)
      const data = await response.json()
      expect(data.error).toBe('Unauthorized')
      expect(global.fetch).not.toHaveBeenCalled()
      expect(mockSupabaseClient.from).not.toHaveBeenCalled()
    })

    it('should reject an x-vercel-id header without the bearer secret', async () => {
      mockDIAApiSuccess(51000)
      mockDatabaseInsertSuccess(mockSupabaseClient)
      mockCleanupSuccess(mockSupabaseClient)

      const request = createMockRequestWithVercelHeaders('x-vercel-id')
      const response = await GET(request)

      expect(response.status).toBe(401)
      expect(global.fetch).not.toHaveBeenCalled()
      expect(mockSupabaseClient.from).not.toHaveBeenCalled()
    })

    it('should return 401 when request has neither Vercel headers nor valid Bearer token', async () => {
      const request = createMockRequestWithoutAuth()
      const response = await GET(request)

      expect(response.status).toBe(401)
      const data = await response.json()
      expect(data.error).toBe('Unauthorized')
    })

    it('should return 200 when CRON_SECRET is valid', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      mockDIAApiSuccess(50000)
      mockDatabaseInsertSuccess(mockSupabaseClient)
      mockCleanupSuccess(mockSupabaseClient)

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
    })

    it('should return 401 when CRON_SECRET is invalid', async () => {
      const mockRequest = createMockRequestWithAuth('wrong-secret')

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toBe('Unauthorized')
    })

    it('should return 401 when authorization header is missing', async () => {
      const mockRequest = createMockRequestWithoutAuth()

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toBe('Unauthorized')
    })

    it('should return 401 when CRON_SECRET environment variable is undefined', async () => {
      delete process.env.CRON_SECRET
      const mockRequest = createMockRequestWithAuth('any-secret')

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toBe('Unauthorized')
    })

    it('should fail closed when CRON_SECRET is unset, even for "Bearer undefined" or Vercel headers', async () => {
      delete process.env.CRON_SECRET
      for (const request of [
        createMockRequestWithAuth('undefined'),
        createMockRequestWithAuth(''),
        createMockRequestWithVercelHeaders('x-vercel-cron'),
      ]) {
        const response = await GET(request)
        expect(response.status).toBe(401)
      }
      expect(mockSupabaseClient.from).not.toHaveBeenCalled()
    })
  })

  describe('External API Integration', () => {
    it('should successfully fetch price from DIA Data API and insert to database', async () => {
      const testPrice = 52000.75
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      
      mockDIAApiSuccess(testPrice)
      const insertedRecord = mockDatabaseInsertSuccess(mockSupabaseClient, {
        id: 'uuid-123',
        price: testPrice,
        currency: 'USD',
        source: 'diadata.org',
        created_at: '2024-01-15T10:30:00Z',
        updated_at: '2024-01-15T10:30:00Z',
      })
      mockCleanupSuccess(mockSupabaseClient)

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data).toMatchObject({
        success: true,
        price: testPrice,
        currency: 'USD',
        timestamp: insertedRecord.created_at,
        message: 'Bitcoin price updated successfully',
      })

      expectDIAApiCalled()
    })

    it('should return 500 when external API returns non-200 status', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      mockDIAApiError(503)

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.error).toBe('Failed to update Bitcoin price')
      expect(data.details).toContain('DIA Data API request failed with status 503')
    })

    it('should return 500 when external API throws network error', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      mockDIAApiNetworkFailure('Connection timeout')

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.error).toBe('Failed to update Bitcoin price')
      expect(data.details).toContain('Connection timeout')
    })

    it('should validate price data type and return 500 for invalid types', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      mockDIAApiInvalidData(null) // Price is null

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.error).toBe('Failed to update Bitcoin price')
      expect(data.details).toContain('Invalid price data received')
    })

    it('should reject non-numeric price values', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      mockDIAApiInvalidData('50000') // Price is string instead of number

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.error).toBe('Failed to update Bitcoin price')
      expect(data.details).toContain('Invalid price data received')
    })

    it('should reject undefined price values', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      mockDIAApiInvalidData(undefined)

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.details).toContain('Invalid price data received')
    })
  })

  describe('Database Operations', () => {
    it('should insert price with correct currency and source', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      const testPrice = 48500.25
      
      mockDIAApiSuccess(testPrice)
      
      const mockQueryBuilder = {
        insert: vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({
          data: {
            id: 'test-id',
            price: testPrice,
            currency: 'USD',
            source: 'diadata.org',
            created_at: new Date().toISOString(),
          },
          error: null,
        }),
      }
      mockSupabaseClient.from.mockReturnValue(mockQueryBuilder)
      mockCleanupSuccess(mockSupabaseClient)

      await GET(mockRequest)

      expect(mockSupabaseClient.from).toHaveBeenCalledWith('bitcoin_prices')
      expectDatabaseInsertCalled(mockQueryBuilder, testPrice)
    })

    it('should return 500 when database insertion fails', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      
      mockDIAApiSuccess(50000)
      mockDatabaseInsertError(mockSupabaseClient, 'Database connection failed')

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.error).toBe('Failed to store price')
      expect(data.details).toBe('Database connection failed')
    })

    it('should return 500 when Supabase URL is missing', async () => {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      
      mockDIAApiSuccess(50000)

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.error).toBe('Database configuration missing')
    })

    it('should return 500 when service role key is missing', async () => {
      delete process.env.SUPABASE_SECRET_API_KEY
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      
      mockDIAApiSuccess(50000)

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.error).toBe('Database configuration missing')
    })

    it('should call cleanup function after successful insertion', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      
      mockDIAApiSuccess(50000)
      mockDatabaseInsertSuccess(mockSupabaseClient)
      mockCleanupSuccess(mockSupabaseClient, 3)

      await GET(mockRequest)

      expectCleanupCalled(mockSupabaseClient)
    })

    it('should not fail request when cleanup function fails', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      
      mockDIAApiSuccess(50000)
      mockDatabaseInsertSuccess(mockSupabaseClient)
      mockCleanupError(mockSupabaseClient, 'Cleanup failed')

      const response = await GET(mockRequest)
      const data = await response.json()

      // Should still return success even if cleanup fails
      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
    })

    it('should handle cleanup function returning zero deleted records', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      
      mockDIAApiSuccess(50000)
      mockDatabaseInsertSuccess(mockSupabaseClient)
      mockCleanupSuccess(mockSupabaseClient, 0) // No old records to clean

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
    })
  })

  describe('Response Validation', () => {
    it('should return complete success response structure', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      const testPrice = 50000.00
      const testTimestamp = '2024-01-15T12:00:00Z'
      
      mockDIAApiSuccess(testPrice)
      mockDatabaseInsertSuccess(mockSupabaseClient, {
        id: 'test-id',
        price: testPrice,
        currency: 'USD',
        source: 'diadata.org',
        created_at: testTimestamp,
      })
      mockCleanupSuccess(mockSupabaseClient)

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(data).toEqual({
        success: true,
        price: testPrice,
        currency: 'USD',
        timestamp: testTimestamp,
        message: 'Bitcoin price updated successfully',
      })
    })

    it('should return error response with details on failure', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      mockDIAApiNetworkFailure('Network timeout')

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(data).toHaveProperty('error')
      expect(data).toHaveProperty('details')
      expect(data.error).toBe('Failed to update Bitcoin price')
      expect(typeof data.details).toBe('string')
    })

    it('should preserve timestamp format from database', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      const isoTimestamp = '2024-01-15T10:30:45.123Z'
      
      mockDIAApiSuccess(50000)
      mockDatabaseInsertSuccess(mockSupabaseClient, {
        id: 'test-id',
        price: 50000,
        currency: 'USD',
        source: 'diadata.org',
        created_at: isoTimestamp,
      })
      mockCleanupSuccess(mockSupabaseClient)

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(data.timestamp).toBe(isoTimestamp)
      // Verify it's a valid ISO 8601 timestamp
      expect(new Date(data.timestamp).toISOString()).toBe(isoTimestamp)
    })

    it('should return numeric price value in response', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      const testPrice = 52345.67
      
      mockDIAApiSuccess(testPrice)
      mockDatabaseInsertSuccess(mockSupabaseClient, {
        id: 'test-id',
        price: testPrice,
        currency: 'USD',
        source: 'diadata.org',
        created_at: new Date().toISOString(),
      })
      mockCleanupSuccess(mockSupabaseClient)

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(typeof data.price).toBe('number')
      expect(data.price).toBe(testPrice)
    })
  })

  describe('Edge Cases and Data Consistency', () => {
    it('should handle very high Bitcoin prices correctly', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      const highPrice = 150000.99
      
      mockDIAApiSuccess(highPrice)
      mockDatabaseInsertSuccess(mockSupabaseClient, {
        id: 'test-id',
        price: highPrice,
        currency: 'USD',
        source: 'diadata.org',
        created_at: new Date().toISOString(),
      })
      mockCleanupSuccess(mockSupabaseClient)

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.price).toBe(highPrice)
    })

    it('should reject (not store) a price below the sane range', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      const lowPrice = 0.01

      mockDIAApiSuccess(lowPrice)
      mockDatabaseInsertSuccess(mockSupabaseClient, {
        id: 'test-id',
        price: lowPrice,
        currency: 'USD',
        source: 'diadata.org',
        created_at: new Date().toISOString(),
      })
      mockCleanupSuccess(mockSupabaseClient)

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(502)
      expect(data.reason).toBe('out_of_range')
    })

    it('should not store a price more than 25% from the median of recent readings', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      mockDIAApiSuccess(65000)
      const insert = vi.fn()
      const chain: any = {
        select: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        gte: vi.fn(() => chain),
        order: vi.fn(() => chain),
        limit: vi.fn(async () => ({
          data: [10, 40, 70].map((m) => ({ price: '50000.00', created_at: new Date(Date.now() - m * 60_000).toISOString() })),
          error: null,
        })),
        insert,
      }
      mockSupabaseClient.from.mockReturnValue(chain)
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(502)
      expect(data.reason).toBe('jump')
      expect(insert).not.toHaveBeenCalled()
      expect(errorSpy.mock.calls.some((c) => String(c[0]).includes('ALERT'))).toBe(true)
    })

    it('should reject zero price values', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      mockDIAApiInvalidData(0)

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.details).toContain('Invalid price data received: 0')
    })

    // A negative price is outside the sane range: rejected by the price feed sanity check
    it('should reject negative price values', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      mockDIAApiInvalidData(-1000)
      mockDatabaseInsertSuccess(mockSupabaseClient, {
        id: 'test-id',
        price: -1000,
        currency: 'USD',
        source: 'diadata.org',
        created_at: new Date().toISOString(),
      })
      mockCleanupSuccess(mockSupabaseClient)

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(response.status).toBe(502)
      expect(data.reason).toBe('out_of_range')
    })

    it('should maintain decimal precision for financial calculations', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      const precisePrice = 50123.456789
      
      mockDIAApiSuccess(precisePrice)
      mockDatabaseInsertSuccess(mockSupabaseClient, {
        id: 'test-id',
        price: precisePrice,
        currency: 'USD',
        source: 'diadata.org',
        created_at: new Date().toISOString(),
      })
      mockCleanupSuccess(mockSupabaseClient)

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(data.price).toBe(precisePrice)
    })

    it('should consistently use USD currency', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      
      mockDIAApiSuccess(50000)
      const mockQueryBuilder = {
        insert: vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({
          data: {
            id: 'test-id',
            price: 50000,
            currency: 'USD',
            source: 'diadata.org',
            created_at: new Date().toISOString(),
          },
          error: null,
        }),
      }
      mockSupabaseClient.from.mockReturnValue(mockQueryBuilder)
      mockCleanupSuccess(mockSupabaseClient)

      const response = await GET(mockRequest)
      const data = await response.json()

      expect(data.currency).toBe('USD')
      expect(mockQueryBuilder.insert).toHaveBeenCalledWith(
        expect.objectContaining({ currency: 'USD' })
      )
    })

    it('should consistently attribute source to diadata.org', async () => {
      const mockRequest = createMockRequestWithAuth('test-cron-secret-12345')
      
      mockDIAApiSuccess(50000)
      const mockQueryBuilder = {
        insert: vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({
          data: {
            id: 'test-id',
            price: 50000,
            currency: 'USD',
            source: 'diadata.org',
            created_at: new Date().toISOString(),
          },
          error: null,
        }),
      }
      mockSupabaseClient.from.mockReturnValue(mockQueryBuilder)
      mockCleanupSuccess(mockSupabaseClient)

      await GET(mockRequest)

      expect(mockQueryBuilder.insert).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'diadata.org' })
      )
    })
  })
})
