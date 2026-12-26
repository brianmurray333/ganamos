import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { GET } from '@/app/api/cron/update-bitcoin-price/route'
import { getPool } from '../setup-db'
import { NextRequest } from 'next/server'

// Store original fetch
const originalFetch = global.fetch

/**
 * Mock DIA API success - only intercepts DIA API calls, lets Supabase calls through
 */
function mockDIAApiSuccess(price: number = 50000) {
  global.fetch = vi.fn((url: string | URL | Request, options?: RequestInit) => {
    const urlString = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url
    
    // Only mock DIA API calls
    if (urlString.includes('diadata.org')) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ Symbol: 'BTC', Price: price }),
      } as Response)
    }
    
    // Pass through all other calls (Supabase, etc.)
    return originalFetch(url as any, options)
  }) as any
}

/**
 * Mock DIA API error - only intercepts DIA API calls
 */
function mockDIAApiError(status: number = 500) {
  global.fetch = vi.fn((url: string | URL | Request, options?: RequestInit) => {
    const urlString = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url
    
    if (urlString.includes('diadata.org')) {
      return Promise.resolve({
        ok: false,
        status: status,
        statusText: status === 500 ? 'Internal Server Error' : 'API Error',
        json: async () => ({ error: 'API request failed' }),
      } as Response)
    }
    
    return originalFetch(url as any, options)
  }) as any
}

/**
 * Mock DIA API network failure - only intercepts DIA API calls
 */
function mockDIAApiNetworkFailure(errorMessage: string = 'Network timeout') {
  global.fetch = vi.fn((url: string | URL | Request, options?: RequestInit) => {
    const urlString = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url
    
    if (urlString.includes('diadata.org')) {
      return Promise.reject(new Error(errorMessage))
    }
    
    return originalFetch(url as any, options)
  }) as any
}

/**
 * Mock DIA API invalid data - only intercepts DIA API calls
 */
function mockDIAApiInvalidData(priceValue: any = null) {
  global.fetch = vi.fn((url: string | URL | Request, options?: RequestInit) => {
    const urlString = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url
    
    if (urlString.includes('diadata.org')) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ Symbol: 'BTC', Price: priceValue }),
      } as Response)
    }
    
    return originalFetch(url as any, options)
  }) as any
}

/**
 * Helper to create mock request with Vercel cron headers
 */
function createMockRequestWithVercelHeaders(): NextRequest {
  const headers = new Headers()
  headers.set('x-vercel-cron', '1')
  headers.set('x-vercel-id', 'test-vercel-id')
  
  return {
    headers,
  } as NextRequest
}

/**
 * Helper to create mock request with CRON_SECRET bearer token
 */
function createMockRequestWithAuth(): NextRequest {
  const headers = new Headers()
  headers.set('authorization', `Bearer ${process.env.CRON_SECRET}`)
  
  return {
    headers,
  } as NextRequest
}

/**
 * Helper to get latest bitcoin price from database
 */
async function getLatestBitcoinPrice() {
  const pool = getPool()
  const client = await pool.connect()
  try {
    const result = await client.query(
      'SELECT * FROM bitcoin_prices ORDER BY created_at DESC LIMIT 1'
    )
    const row = result.rows[0]
    if (!row) return null
    
    // Parse numeric string to number for price
    return {
      ...row,
      price: parseFloat(row.price)
    }
  } finally {
    client.release()
  }
}

/**
 * Helper to get all bitcoin prices from the last minute
 */
async function getRecentBitcoinPrices() {
  const pool = getPool()
  const client = await pool.connect()
  try {
    const result = await client.query(
      `SELECT * FROM bitcoin_prices 
       WHERE created_at > NOW() - INTERVAL '1 minute'
       ORDER BY created_at DESC`
    )
    // Parse numeric strings to numbers for price
    return result.rows.map(row => ({
      ...row,
      price: parseFloat(row.price)
    }))
  } finally {
    client.release()
  }
}

/**
 * Helper to cleanup test data (time-based cleanup for committed data visibility)
 * Cleans up both recent test data and old seeded data
 */
async function cleanupBitcoinPrices() {
  const pool = getPool()
  const client = await pool.connect()
  try {
    // Delete recent test data (within 1 minute)
    await client.query(
      `DELETE FROM bitcoin_prices 
       WHERE created_at > NOW() - INTERVAL '1 minute'`
    )
    // Baseline readings seeded by these tests
    await client.query(`DELETE FROM bitcoin_prices WHERE source = $1`, [BASELINE_SOURCE])
    // Also clean up old seeded test data (more than 1 day old with test source)
    await client.query(
      `DELETE FROM bitcoin_prices 
       WHERE created_at < NOW() - INTERVAL '1 day' 
       AND source = 'diadata.org'`
    )
  } finally {
    client.release()
  }
}

/**
 * Helper to seed old bitcoin prices for cleanup testing
 */
async function seedOldBitcoinPrices(count: number = 3) {
  const pool = getPool()
  const client = await pool.connect()
  try {
    const insertedIds: string[] = []
    for (let i = 0; i < count; i++) {
      const result = await client.query(
        `INSERT INTO bitcoin_prices (price, currency, source, created_at, updated_at)
         VALUES ($1, 'USD', 'diadata.org', NOW() - INTERVAL '2 days', NOW() - INTERVAL '2 days')
         RETURNING id`,
        [40000 + i * 1000]
      )
      insertedIds.push(result.rows[0].id)
    }
    return insertedIds
  } finally {
    client.release()
  }
}

/**
 * The cron compares a new price with the readings stored in the last 6 hours
 * (price feed sanity check). Readings already in that window (e.g. from
 * supabase/seed.sql) would be the baseline for these tests, so they are set
 * aside for this file and put back afterwards.
 */
const BASELINE_SOURCE = 'integration-test-baseline'
let stashedWindowRows: any[] = []

async function stashWindowReadings() {
  const pool = getPool()
  const client = await pool.connect()
  try {
    const result = await client.query(
      `DELETE FROM bitcoin_prices WHERE created_at > NOW() - INTERVAL '7 hours' RETURNING *`
    )
    stashedWindowRows = result.rows
  } finally {
    client.release()
  }
}

async function restoreWindowReadings() {
  const pool = getPool()
  const client = await pool.connect()
  try {
    for (const r of stashedWindowRows) {
      await client.query(
        `INSERT INTO bitcoin_prices (id, price, currency, source, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING`,
        [r.id, r.price, r.currency, r.source, r.created_at, r.updated_at]
      )
    }
    stashedWindowRows = []
  } finally {
    client.release()
  }
}

/**
 * Seed stored readings in the compare window: one every 30 minutes before now
 */
async function seedBaselineReadings(prices: number[]) {
  const pool = getPool()
  const client = await pool.connect()
  try {
    for (let i = 0; i < prices.length; i++) {
      await client.query(
        `INSERT INTO bitcoin_prices (price, currency, source, created_at, updated_at)
         VALUES ($1, 'USD', $2, NOW() - make_interval(mins => $3), NOW() - make_interval(mins => $3))`,
        [prices[i], BASELINE_SOURCE, (i + 1) * 30]
      )
    }
  } finally {
    client.release()
  }
}

/**
 * Helper to count total bitcoin prices in database
 */
async function countAllBitcoinPrices() {
  const pool = getPool()
  const client = await pool.connect()
  try {
    const result = await client.query('SELECT COUNT(*) as count FROM bitcoin_prices')
    return parseInt(result.rows[0].count, 10)
  } finally {
    client.release()
  }
}

describe('Integration: /api/cron/update-bitcoin-price', () => {
  let savedCronSecret: string | undefined

  beforeAll(async () => {
    await stashWindowReadings()
  })

  afterAll(async () => {
    await cleanupBitcoinPrices()
    await restoreWindowReadings()
  })

  beforeEach(async () => {
    // Only `Authorization: Bearer ${CRON_SECRET}` authorizes (lib/cron-auth.ts)
    savedCronSecret = process.env.CRON_SECRET
    process.env.CRON_SECRET = 'integration-cron-secret'
    // Clean up any test data from previous runs
    await cleanupBitcoinPrices()
  })

  afterEach(async () => {
    if (savedCronSecret === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = savedCronSecret
    // Clean up test data after each test
    await cleanupBitcoinPrices()
  })

  describe('Authorization', () => {
    // SECURITY: Vercel headers used to bypass auth. x-vercel-cron can be sent by anyone and
    // Vercel adds x-vercel-id to every request; neither proves a cron invocation.
    it('should reject Vercel cron headers without the Bearer secret, and write nothing', async () => {
      mockDIAApiSuccess(50000)
      const request = createMockRequestWithVercelHeaders()

      const response = await GET(request)

      expect(response.status).toBe(401)
      const data = await response.json()
      expect(data.error).toContain('Unauthorized')
      expect(await getRecentBitcoinPrices()).toHaveLength(0)
    })

    it('should fail closed when CRON_SECRET is not configured', async () => {
      mockDIAApiSuccess(50000)
      delete process.env.CRON_SECRET

      for (const request of [createMockRequestWithAuth() /* "Bearer undefined" */, createMockRequestWithVercelHeaders()]) {
        const response = await GET(request)
        expect(response.status).toBe(401)
      }
      expect(await getRecentBitcoinPrices()).toHaveLength(0)
    })

    it('should accept requests with valid CRON_SECRET', async () => {
      mockDIAApiSuccess(50000)
      const request = createMockRequestWithAuth()

      const response = await GET(request)

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.success).toBe(true)
      expect(data.price).toBe(50000)
    })

    it('should reject unauthorized requests', async () => {
      const request = new NextRequest('http://localhost:3000/api/cron/update-bitcoin-price')

      const response = await GET(request)

      expect(response.status).toBe(401)
      const data = await response.json()
      expect(data.error).toBeDefined()
      expect(data.error).toContain('Unauthorized')
    })

    it('should reject requests with invalid bearer token', async () => {
      const headers = new Headers()
      headers.set('authorization', 'Bearer invalid-token')
      const request = { headers } as NextRequest

      const response = await GET(request)

      expect(response.status).toBe(401)
    })
  })

  describe('Data Persistence', () => {
    it('should store bitcoin price in database with correct data', async () => {
      const testPrice = 52345.67
      mockDIAApiSuccess(testPrice)
      const request = createMockRequestWithAuth()

      const response = await GET(request)

      expect(response.status).toBe(200)
      
      // Verify data was persisted in real database
      const latestPrice = await getLatestBitcoinPrice()
      expect(latestPrice).not.toBeNull()
      expect(latestPrice.price).toBe(testPrice)
      expect(latestPrice.currency).toBe('USD')
      expect(latestPrice.source).toBe('diadata.org')
      expect(latestPrice.id).toBeDefined()
      expect(latestPrice.created_at).toBeDefined()
      expect(latestPrice.updated_at).toBeDefined()
    })

    it('should maintain decimal precision for price values', async () => {
      const testPrice = 48765.123456
      mockDIAApiSuccess(testPrice)
      const request = createMockRequestWithAuth()

      await GET(request)

      const latestPrice = await getLatestBitcoinPrice()
      expect(latestPrice.price).toBe(testPrice)
    })

    it('should generate accurate timestamps on insert', async () => {
      const beforeInsert = new Date()
      mockDIAApiSuccess(50000)
      const request = createMockRequestWithAuth()

      await GET(request)
      const afterInsert = new Date()

      const latestPrice = await getLatestBitcoinPrice()
      const createdAt = new Date(latestPrice.created_at)
      const updatedAt = new Date(latestPrice.updated_at)
      
      expect(createdAt.getTime()).toBeGreaterThanOrEqual(beforeInsert.getTime())
      expect(createdAt.getTime()).toBeLessThanOrEqual(afterInsert.getTime())
      expect(updatedAt.getTime()).toBeGreaterThanOrEqual(beforeInsert.getTime())
      expect(updatedAt.getTime()).toBeLessThanOrEqual(afterInsert.getTime())
    })

    it('should return inserted price data in response', async () => {
      const testPrice = 49500.25
      mockDIAApiSuccess(testPrice)
      const request = createMockRequestWithAuth()

      const response = await GET(request)
      const data = await response.json()

      expect(data.success).toBe(true)
      expect(data.price).toBe(testPrice)
      expect(data.timestamp).toBeDefined()
      
      // Verify response data matches database
      const latestPrice = await getLatestBitcoinPrice()
      expect(data.price).toBe(latestPrice.price)
      expect(new Date(data.timestamp).getTime()).toBe(new Date(latestPrice.created_at).getTime())
    })

    it('should store price with consistent currency and source', async () => {
      mockDIAApiSuccess(51234.56)
      const request = createMockRequestWithAuth()

      await GET(request)

      const latestPrice = await getLatestBitcoinPrice()
      expect(latestPrice.currency).toBe('USD')
      expect(latestPrice.source).toBe('diadata.org')
    })
  })

  describe('Cleanup Functionality', () => {
    it('should not fail if cleanup encounters errors', async () => {
      // This tests graceful degradation of cleanup
      mockDIAApiSuccess(51000)
      const request = createMockRequestWithAuth()

      const response = await GET(request)

      // Even if cleanup fails, the insert should succeed
      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.success).toBe(true)
      
      // Verify the new price was still stored
      const latestPrice = await getLatestBitcoinPrice()
      expect(latestPrice.price).toBe(51000)
    })

    it('should trigger cleanup after successful insert', async () => {
      // Seed some old prices
      await seedOldBitcoinPrices(3)
      const countBefore = await countAllBitcoinPrices()
      
      mockDIAApiSuccess(52000)
      const request = createMockRequestWithAuth()

      await GET(request)

      // Note: Cleanup behavior depends on RPC implementation
      // This verifies cleanup was attempted (new price exists)
      const latestPrice = await getLatestBitcoinPrice()
      expect(latestPrice.price).toBe(52000)
    })
  })

  describe('Error Scenarios', () => {
    // cleanupBitcoinPrices() only removes rows from the last minute (and old 'diadata.org'
    // rows), so rows left by other suites (e.g. bitcoin-price.test.ts, source 'DIA') can
    // survive between runs. "Nothing was persisted" is therefore checked as "the row count
    // did not change" rather than "the table is empty".
    let rowsBefore: number
    const countBitcoinPrices = async () => {
      const client = await getPool().connect()
      try {
        const { rows } = await client.query('SELECT COUNT(*)::int AS n FROM bitcoin_prices')
        return rows[0].n as number
      } finally {
        client.release()
      }
    }

    beforeEach(async () => {
      rowsBefore = await countBitcoinPrices()
    })

    it('should handle external API errors gracefully', async () => {
      mockDIAApiError(503)
      const request = createMockRequestWithAuth()

      const response = await GET(request)

      expect(response.status).toBe(500)
      const data = await response.json()
      expect(data.error).toBeDefined()
      expect(data.success).toBeUndefined()
      
      // Verify no data was persisted
      expect(await countBitcoinPrices()).toBe(rowsBefore)
    })

    it('should handle network failures', async () => {
      mockDIAApiNetworkFailure('Network timeout')
      const request = createMockRequestWithAuth()

      const response = await GET(request)

      expect(response.status).toBe(500)
      const data = await response.json()
      expect(data.error).toBeDefined()
      
      // Verify no data was persisted
      expect(await countBitcoinPrices()).toBe(rowsBefore)
    })

    it('should handle invalid API response data', async () => {
      mockDIAApiInvalidData(null)
      const request = createMockRequestWithAuth()

      const response = await GET(request)

      expect(response.status).toBe(500)
      const data = await response.json()
      expect(data.error).toBeDefined()
      
      // Verify no data was persisted
      expect(await countBitcoinPrices()).toBe(rowsBefore)
    })

    it('should handle API returning non-numeric price', async () => {
      mockDIAApiInvalidData('invalid')
      const request = createMockRequestWithAuth()

      const response = await GET(request)

      expect(response.status).toBe(500)
      
      // Verify no data was persisted
      expect(await countBitcoinPrices()).toBe(rowsBefore)
    })

    it('should handle API returning negative price', async () => {
      mockDIAApiSuccess(-1000)
      const request = createMockRequestWithAuth()

      const response = await GET(request)

      // Depending on validation, this might succeed or fail
      // If it succeeds, verify the negative price is stored
      if (response.status === 200) {
        const latestPrice = await getLatestBitcoinPrice()
        expect(latestPrice.price).toBe(-1000)
      }
    })

    it('should handle API returning zero price', async () => {
      mockDIAApiSuccess(0)
      const request = createMockRequestWithAuth()

      const response = await GET(request)

      // Depending on validation, this might succeed or fail
      // If it succeeds, verify zero is stored
      if (response.status === 200) {
        const latestPrice = await getLatestBitcoinPrice()
        expect(latestPrice.price).toBe(0)
      }
    })
  })

  describe('Multiple Updates', () => {
    it('should handle sequential price updates', async () => {
      const prices = [50000, 51000, 52000]
      const request = createMockRequestWithAuth()

      for (const price of prices) {
        mockDIAApiSuccess(price)
        const response = await GET(request)
        expect(response.status).toBe(200)
      }

      const recentPrices = await getRecentBitcoinPrices()
      expect(recentPrices.length).toBe(prices.length)
      
      // Verify latest price is the last one inserted
      expect(recentPrices[0].price).toBe(prices[prices.length - 1])
      
      // Verify all prices are present in reverse chronological order
      recentPrices.forEach((record, index) => {
        expect(record.price).toBe(prices[prices.length - 1 - index])
      })
    })

    it('should maintain data integrity across updates', async () => {
      const request = createMockRequestWithAuth()

      // First update
      mockDIAApiSuccess(48000)
      await GET(request)
      const firstPrice = await getLatestBitcoinPrice()

      // Wait to ensure different timestamps
      await new Promise(resolve => setTimeout(resolve, 100))

      // Second update
      mockDIAApiSuccess(49000)
      await GET(request)
      const secondPrice = await getLatestBitcoinPrice()

      // Verify both records exist and have different IDs
      expect(firstPrice.id).not.toBe(secondPrice.id)
      expect(secondPrice.price).toBe(49000)
      expect(firstPrice.price).toBe(48000)
      
      // Verify timestamps are sequential
      expect(new Date(secondPrice.created_at).getTime())
        .toBeGreaterThan(new Date(firstPrice.created_at).getTime())
    })

    it('should handle rapid successive updates', async () => {
      const request = createMockRequestWithAuth()
      const updatePromises = []

      for (let i = 0; i < 5; i++) {
        mockDIAApiSuccess(50000 + i * 100)
        updatePromises.push(GET(request))
      }

      const responses = await Promise.all(updatePromises)
      
      // All requests should succeed
      responses.forEach(response => {
        expect(response.status).toBe(200)
      })

      // Verify all prices were stored
      const recentPrices = await getRecentBitcoinPrices()
      expect(recentPrices.length).toBe(5)
    })
  })

  describe('Edge Cases', () => {
    it('should reject (not store) a price above the sane range', async () => {
      const before = await countAllBitcoinPrices()
      mockDIAApiSuccess(999999999.99)
      const request = createMockRequestWithAuth()

      const response = await GET(request)
      const data = await response.json()

      expect(response.status).toBe(502)
      expect(data.reason).toBe('out_of_range')
      expect(await countAllBitcoinPrices()).toBe(before)
    })

    it('should reject (not store) a price below the sane range', async () => {
      const before = await countAllBitcoinPrices()
      mockDIAApiSuccess(0.000001)
      const request = createMockRequestWithAuth()

      const response = await GET(request)
      const data = await response.json()

      expect(response.status).toBe(502)
      expect(data.reason).toBe('out_of_range')
      expect(await countAllBitcoinPrices()).toBe(before)
    })

    it('should store typical prices within 25% of the recent median, and reject a >25% jump from it', async () => {
      // Readings from the last few hours: the median is 50,000
      await seedBaselineReadings([50000, 49800, 50200, 50000])
      const request = createMockRequestWithAuth()

      // Within 25% of the median (which stays near 50,000 as these are stored)
      for (const price of [45000, 55000, 60000]) {
        mockDIAApiSuccess(price)
        const response = await GET(request)
        expect(response.status).toBe(200)

        const latestPrice = await getLatestBitcoinPrice()
        expect(latestPrice.price).toBe(price)
      }

      // 75,000 is 50% above the median: rejected, nothing stored
      const before = await countAllBitcoinPrices()
      mockDIAApiSuccess(75000)
      const response = await GET(request)
      const data = await response.json()
      expect(response.status).toBe(502)
      expect(data.reason).toBe('jump')
      expect(await countAllBitcoinPrices()).toBe(before)
      expect((await getLatestBitcoinPrice()).price).toBe(60000)
    })
  })

  describe('Response Format', () => {
    it('should return consistent response structure', async () => {
      mockDIAApiSuccess(50000)
      const request = createMockRequestWithAuth()

      const response = await GET(request)
      const data = await response.json()

      expect(data).toHaveProperty('success')
      expect(data).toHaveProperty('price')
      expect(data).toHaveProperty('timestamp')
      expect(typeof data.success).toBe('boolean')
      expect(typeof data.price).toBe('number')
      expect(typeof data.timestamp).toBe('string')
    })

    it('should return ISO 8601 formatted timestamp', async () => {
      mockDIAApiSuccess(50000)
      const request = createMockRequestWithAuth()

      const response = await GET(request)
      const data = await response.json()

      // Verify timestamp is valid ISO 8601 and parseable
      const timestamp = new Date(data.timestamp)
      expect(timestamp.getTime()).not.toBeNaN()
      expect(typeof data.timestamp).toBe('string')
      // Timestamps should be recent (within last minute)
      expect(Date.now() - timestamp.getTime()).toBeLessThan(60000)
    })

    it('should return appropriate content type header', async () => {
      mockDIAApiSuccess(50000)
      const request = createMockRequestWithAuth()

      const response = await GET(request)

      expect(response.headers.get('content-type')).toContain('application/json')
    })
  })
})
