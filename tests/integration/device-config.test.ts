/**
 * Integration tests for GET /api/device/config
 *
 * Tests the full request flow: NextRequest -> route handler -> real database
 * This endpoint uses device-based authentication (deviceId or pairingCode query params)
 * and does NOT require user session authentication.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from '@/app/api/device/config/route'
import { PET_ECONOMY } from '@/lib/pet-economy'
import { seedUser, seedDevice } from './helpers/test-isolation'
import { getServiceClient } from './helpers/db-client'

/**
 * Create NextRequest for device config endpoint with optional authentication parameters
 */
function createConfigRequest(params: { deviceId?: string; pairingCode?: string } = {}): NextRequest {
  const searchParams = new URLSearchParams()
  if (params.deviceId) searchParams.set('deviceId', params.deviceId)
  if (params.pairingCode) searchParams.set('pairingCode', params.pairingCode)

  const url = `http://localhost:3000/api/device/config${
    searchParams.toString() ? `?${searchParams.toString()}` : ''
  }`
  return new NextRequest(url, { method: 'GET' })
}

/** A fresh 6-character code, like the ones pets show */
function uniqueCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let s = ''
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)]
  return s
}

// Mock rate limiter to control test behavior
const rateLimitState = {
  allowed: true,
  totalRequests: 0,
  resetTime: Date.now() + 60000,
}

vi.mock('@/lib/rate-limiter', () => ({
  checkRateLimit: vi.fn(() => ({
    allowed: rateLimitState.allowed,
    totalRequests: rateLimitState.totalRequests,
    resetTime: rateLimitState.resetTime,
  })),
  RATE_LIMITS: {
    DEVICE_CONFIG: { requests: 30, window: 60 },
  },
}))

describe('GET /api/device/config', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    rateLimitState.allowed = true
    rateLimitState.totalRequests = 0
    rateLimitState.resetTime = Date.now() + 60000
  })

  describe('Request Validation', () => {
    it('should return 400 when both deviceId and pairingCode are missing', async () => {
      const request = createConfigRequest()
      const response = await GET(request)

      expect(response.status).toBe(400)
      const data = await response.json()
      expect(data.success).toBe(false)
      expect(data.error).toBe('Device ID or pairing code required')
    })
  })

  describe('Device Authentication with deviceId', () => {
    it('should return device configuration when authenticated with valid deviceId', async () => {
      const { id: userId } = await seedUser({ balance: 50000, petCoins: 100, name: 'Test User' })
      const { id: deviceId } = await seedDevice(userId, {
        status: 'paired',
        petName: 'Fluffy',
        petType: 'cat',
      })

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.success).toBe(true)
      expect(data.config).toBeDefined()
      expect(data.config.deviceId).toBe(deviceId)
      expect(data.config.petName).toBe('Fluffy')
      expect(data.config.petType).toBe('cat')
      expect(data.config.userId).toBe(userId)
      expect(data.config.userName).toBe('Test User')
      expect(data.config.balance).toBe(50000)
      expect(data.config.coins).toBe(100) // Mirrors authoritative profile.pet_coins
    })

    it('should return 404 when deviceId does not exist', async () => {
      const fakeDeviceId = crypto.randomUUID()

      const request = createConfigRequest({ deviceId: fakeDeviceId })
      const response = await GET(request)

      expect(response.status).toBe(404)
      const data = await response.json()
      expect(data.success).toBe(false)
      expect(data.error).toBe('Device not found or not paired')
    })

    it('should return 404 when device is not paired', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'disconnected' })

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(404)
      const data = await response.json()
      expect(data.success).toBe(false)
      expect(data.error).toBe('Device not found or not paired')
    })
  })

  describe('Device Authentication with pairingCode', () => {
    it('should return device configuration when authenticated with valid pairingCode', async () => {
      const { id: userId } = await seedUser({ balance: 25000, petCoins: 50 })
      const pairingCode = uniqueCode()
      await seedDevice(userId, {
        status: 'paired',
        petName: 'Buddy',
        petType: 'dog',
        pairingCode,
      })

      const request = createConfigRequest({ pairingCode })
      const response = await GET(request)

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.success).toBe(true)
      expect(data.config.petName).toBe('Buddy')
      expect(data.config.petType).toBe('dog')
      expect(data.config.balance).toBe(25000)
      expect(data.config.coins).toBe(50) // Mirrors authoritative profile.pet_coins
    })

    it('should return 404 when pairingCode does not exist', async () => {
      const request = createConfigRequest({ pairingCode: 'NONEXISTENT-CODE' })
      const response = await GET(request)

      expect(response.status).toBe(404)
      const data = await response.json()
      expect(data.success).toBe(false)
      expect(data.error).toBe('Device not found or not paired')
    })
  })

  describe('One-shot pairing code', () => {
    const stored = async (id: string) =>
      (await getServiceClient().from('devices').select('pairing_code').eq('id', id).single()).data?.pairing_code as string

    it('works alone until the pet asks by its device id, then never again', async () => {
      const { id: userId } = await seedUser()
      const code = uniqueCode()
      const device = await seedDevice(userId, { status: 'paired', pairingCode: code })

      // Just paired: the pet asks with its code and learns its id (and may ask again)
      for (let i = 0; i < 2; i++) {
        const res = await GET(createConfigRequest({ pairingCode: code }))
        expect(res.status).toBe(200)
        expect((await res.json()).config.deviceId).toBe(device.id)
      }
      expect(await stored(device.id)).toBe(code)

      // The pet uses its id: the code is used up
      expect((await GET(createConfigRequest({ deviceId: device.id, pairingCode: code }))).status).toBe(200)
      expect(await stored(device.id)).toMatch(/^LINK-[0-9a-f]{64}$/)

      // The bare code now finds nothing; the id still works
      const res = await GET(createConfigRequest({ pairingCode: code }))
      expect(res.status).toBe(404)
      expect(JSON.stringify(await res.json())).not.toContain(device.id)
      expect((await GET(createConfigRequest({ deviceId: device.id }))).status).toBe(200)
    })

    it("a stored LINK-/USED- value can't be used as a code", async () => {
      const { id: userId } = await seedUser()
      const code = uniqueCode()
      const device = await seedDevice(userId, { status: 'paired', pairingCode: code })
      await GET(createConfigRequest({ deviceId: device.id }))
      const link = await stored(device.id)
      expect(link).toMatch(/^LINK-/)
      expect((await GET(createConfigRequest({ pairingCode: link }))).status).toBe(404)
    })
  })

  describe('Response Structure', () => {
    it('should include all required configuration fields', async () => {
      const { id: userId } = await seedUser({ balance: 10000, petCoins: 200 })
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(200)
      const data = await response.json()
      
      expect(data.config).toHaveProperty('deviceId')
      expect(data.config).toHaveProperty('petName')
      expect(data.config).toHaveProperty('petType')
      expect(data.config).toHaveProperty('userId')
      expect(data.config).toHaveProperty('userName')
      expect(data.config).toHaveProperty('balance')
      expect(data.config).toHaveProperty('coins')
      expect(data.config).toHaveProperty('coinsEarnedSinceLastSync')
      expect(data.config).toHaveProperty('btcPrice')
      expect(data.config).toHaveProperty('pollInterval')
      expect(data.config).toHaveProperty('serverUrl')
      expect(data.config).toHaveProperty('lastMessage')
      expect(data.config).toHaveProperty('petFeedCost')
      expect(data.config).toHaveProperty('petHealCost')
      expect(data.config).toHaveProperty('gameCost')
      expect(data.config).toHaveProperty('gameReward')
      expect(data.config).toHaveProperty('hungerDecayPer24h')
      expect(data.config).toHaveProperty('happinessDecayPer24h')
      expect(data.config).toHaveProperty('hasNewJob')
      expect(data.config).toHaveProperty('newJobTitle')
      expect(data.config).toHaveProperty('newJobReward')
    })

    it('should include default configuration values', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(200)
      const data = await response.json()
      
      expect(data.config.pollInterval).toBe(30)
      expect(data.config.petFeedCost).toBe(PET_ECONOMY.foodCosts[0])
      expect(data.config.petHealCost).toBe(200)
      expect(data.config.foodCosts).toEqual(PET_ECONOMY.foodCosts)
      expect(data.config.gameCost).toBe(PET_ECONOMY.gameCost)
      expect(data.config.gameReward).toBe(PET_ECONOMY.gameHappiness)
      expect(data.config.jobHappiness).toBe(PET_ECONOMY.jobHappiness)
      expect(data.config.hungerDecayPer24h).toBe(PET_ECONOMY.hungerDecayPer24h)
      expect(data.config.happinessDecayPer24h).toBe(PET_ECONOMY.happinessDecayPer24h)
    })

    it('should include job notification fields (default no new job)', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(200)
      const data = await response.json()
      
      expect(data.config.hasNewJob).toBe(false)
      expect(data.config.newJobTitle).toBeNull()
      expect(data.config.newJobReward).toBeNull()
    })
  })

  describe('New job announcements', () => {
    // Jobs assigned to the pet's owner, posted after the pet was paired
    async function seedJobs(userId: string, titles: string[]) {
      const admin = getServiceClient()
      const base = Date.now() + 1000
      for (let i = 0; i < titles.length; i++) {
        const { error } = await admin.from('posts').insert({
          title: titles[i],
          description: titles[i],
          reward: 1000 + i,
          user_id: userId,
          assigned_to: userId,
          created_at: new Date(base + i * 1000).toISOString(),
        })
        if (error) throw error
      }
    }

    it('hands over every unannounced job, oldest first, once', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })
      await seedJobs(userId, ['First job', 'Second job', 'Third job'])

      const data = await (await GET(createConfigRequest({ deviceId }))).json()
      expect(data.config.newJobs.map((j: any) => j.title)).toEqual(['First job', 'Second job', 'Third job'])
      expect(data.config.hasNewJob).toBe(true)
      expect(data.config.newJobTitle).toBe('Third job')

      const again = await (await GET(createConfigRequest({ deviceId }))).json()
      expect(again.config.newJobs).toEqual([])
      expect(again.config.hasNewJob).toBe(false)
    })

    it('morning summary: counts overnight jobs still open, and doesn\'t repeat them one by one', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })
      const admin = getServiceClient()
      const nightStart = Date.now() + 1000
      const insert = (title: string, reward: number, at: number, extra: Record<string, unknown> = {}) =>
        admin.from('posts').insert({ title, description: title, reward, user_id: userId, assigned_to: userId, created_at: new Date(at).toISOString(), ...extra })
      await insert('Night job A', 2000, nightStart + 1000)
      await insert('Night job B', 3000, nightStart + 2000)
      await insert('Night job fixed', 9000, nightStart + 3000, { fixed: true })
      const nightEnd = nightStart + 10_000
      await insert('Morning job', 500, nightEnd + 1000)

      const request = new NextRequest(`http://localhost:3000/api/device/config?deviceId=${deviceId}`, {
        method: 'GET',
        headers: { 'X-Overnight': `${Math.floor(nightStart / 1000)}-${Math.ceil(nightEnd / 1000)}` },
      })
      const data = await (await GET(request)).json()
      expect(data.config.overnightJobs).toEqual({ count: 2, sats: 5000 })
      expect(data.config.newJobs.map((j: any) => j.title)).toEqual(['Morning job'])
    })

    it('morning summary: leaves out jobs the pet already showed in the night', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })
      const admin = getServiceClient()
      const nightStart = Date.now() + 1000
      const insert = (title: string, reward: number, at: number) =>
        admin.from('posts').insert({ title, description: title, reward, user_id: userId, assigned_to: userId, created_at: new Date(at).toISOString() })
      await insert('Seen at night', 2000, nightStart + 1000)
      const nightEnd = nightStart + 10_000

      // In the night the pet gets the job with its posting time and shows it
      const night = await (await GET(createConfigRequest({ deviceId }))).json()
      expect(night.config.newJobs.map((j: any) => j.title)).toEqual(['Seen at night'])
      const seenAt = night.config.newJobs[0].at
      expect(typeof seenAt).toBe('string')

      await insert('Posted later', 3000, nightStart + 2000)
      const morning = (seen: string) =>
        new NextRequest(`http://localhost:3000/api/device/config?deviceId=${deviceId}`, {
          method: 'GET',
          headers: { 'X-Overnight': `${Math.floor(nightStart / 1000)}-${Math.ceil(nightEnd / 1000)}`, 'X-Night-Seen': seen },
        })
      const data = await (await GET(morning(seenAt))).json()
      expect(data.config.overnightJobs).toEqual({ count: 1, sats: 3000 })

      // Something that isn't a timestamp is ignored: both are counted
      const junk = await (await GET(morning("2026-01-01' or 1=1"))).json()
      expect(junk.config.overnightJobs).toEqual({ count: 2, sats: 5000 })
    })

    it('sends each payment that arrived since the pet last looked, with its own reason', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })
      const admin = getServiceClient()
      const pay = (memo: string, amount: number, at: number, extra: Record<string, unknown> = {}) =>
        admin.from('transactions').insert({ user_id: userId, type: 'internal', status: 'completed', amount, memo, created_at: new Date(at).toISOString(), ...extra })
      const t0 = Date.now() - 60_000
      await pay('Fix reward earned: Old job', 1000, t0)

      // First time: only where to start from, nothing to celebrate
      const first = await (await GET(createConfigRequest({ deviceId }))).json()
      expect(first.config.credits).toEqual([])
      expect(typeof first.config.creditsCursor).toBe('string')

      await pay('Fix reward earned: Clean up plate', 1500, t0 + 1000)
      await pay('Transfer from Dad', 200, t0 + 2000)
      await pay('Won Pickleball', 20, t0 + 3000)
      await pay('Deposit to Ganamos!', 106683, t0 + 4000, { type: 'deposit' })
      await pay('Fix reward earned: Pending', 900, t0 + 5000, { status: 'pending' })

      const since = (cursor: string) =>
        new NextRequest(`http://localhost:3000/api/device/config?deviceId=${deviceId}`, {
          method: 'GET',
          headers: { 'X-Credits-Since': cursor },
        })
      const next = await (await GET(since(first.config.creditsCursor))).json()
      expect(next.config.credits.map((c: any) => [c.kind, c.title, c.amount])).toEqual([
        ['fix', 'Clean up plate', 1500],
        ['transfer', 'Dad', 200],
        ['game', 'Won Pickleball', 20],
      ])
      // Each one only once
      const again = await (await GET(since(next.config.creditsCursor))).json()
      expect(again.config.credits).toEqual([])
    })

    it('ignores a nonsense overnight window', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })
      const request = new NextRequest(`http://localhost:3000/api/device/config?deviceId=${deviceId}`, {
        method: 'GET',
        headers: { 'X-Overnight': '2000000000-1000000000' },
      })
      const data = await (await GET(request)).json()
      expect(data.config.overnightJobs).toBeUndefined()
    })

    it('never splits jobs posted at the same instant across syncs', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })
      const at = new Date(Date.now() + 1000).toISOString()
      const rows = Array.from({ length: 7 }, (_, i) => ({
        title: `Same-time job ${i}`, description: 'x', reward: 100 + i, user_id: userId, assigned_to: userId, created_at: at,
      }))
      const { error } = await getServiceClient().from('posts').insert(rows)
      if (error) throw error

      const first = await (await GET(createConfigRequest({ deviceId }))).json()
      const second = await (await GET(createConfigRequest({ deviceId }))).json()
      expect(first.config.newJobs.length + second.config.newJobs.length).toBe(7)
      expect(first.config.newJobs.length).toBe(7)
    })

    it('keeps posting order for jobs microseconds apart', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })
      const base = new Date(Date.now() + 1000).toISOString().slice(0, 23) // ...ss.mmm
      // Inserted newest first so row ids don't happen to follow posting order
      const rows = Array.from({ length: 7 }, (_, i) => 6 - i).map((i) => ({
        title: `Micro job ${i}`, description: 'x', reward: 100, user_id: userId, assigned_to: userId,
        created_at: `${base}00${i + 1}Z`,
      }))
      for (const row of rows) {
        const { error } = await getServiceClient().from('posts').insert(row)
        if (error) throw error
      }

      const first = await (await GET(createConfigRequest({ deviceId }))).json()
      const second = await (await GET(createConfigRequest({ deviceId }))).json()
      expect(first.config.newJobs.map((j: any) => j.title)).toEqual([0, 1, 2, 3, 4].map((i) => `Micro job ${i}`))
      expect(second.config.newJobs.map((j: any) => j.title)).toEqual(['Micro job 5', 'Micro job 6'])
    })

    it('skips jobs that are done before the pet hears about them', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })
      await seedJobs(userId, ['Still open', 'Already fixed'])
      await getServiceClient().from('posts').update({ fixed: true }).eq('title', 'Already fixed').eq('user_id', userId)

      const data = await (await GET(createConfigRequest({ deviceId }))).json()
      expect(data.config.newJobs.map((j: any) => j.title)).toEqual(['Still open'])
    })
  })

  describe('Balance and Coins Data', () => {
    it('should return sats and authoritative pet coins as separate balances', async () => {
      const { id: userId } = await seedUser({ balance: 12345, petCoins: 678 })
      // A stale device cache is reconciled to the profile's non-withdrawable coins.
      const { id: deviceId } = await seedDevice(userId, { status: 'paired', coins: 500 })

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.config.balance).toBe(12345)
      expect(data.config.coins).toBe(678)
      expect(data.config.coinsEarnedSinceLastSync).toBe(178)
    })

    it('should handle zero balance and coins', async () => {
      const { id: userId } = await seedUser({ balance: 0, petCoins: 0 })
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.config.balance).toBe(0)
      expect(data.config.coins).toBe(0)
    })

    it('should reconcile a stale device coin cursor to profile pet_coins', async () => {
      const { id: userId } = await seedUser({ balance: 1000, petCoins: 999 })
      
      // devices.coins is a delivery cursor/cache, not an independent ledger.
      const { id: deviceId } = await seedDevice(userId, { status: 'paired', coins: 123 })

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.config.coins).toBe(999)
      expect(data.config.coinsEarnedSinceLastSync).toBe(876)
    })
  })

  describe('Database Persistence', () => {
    it('should update device last_seen_at timestamp', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })

      const supabase = getServiceClient()
      
      // Get initial last_seen_at
      const { data: beforeDevice } = await supabase
        .from('devices')
        .select('last_seen_at')
        .eq('id', deviceId)
        .single()

      // Wait a moment
      await new Promise((resolve) => setTimeout(resolve, 100))

      const request = createConfigRequest({ deviceId })
      await GET(request)

      // Get updated last_seen_at
      const { data: afterDevice } = await supabase
        .from('devices')
        .select('last_seen_at')
        .eq('id', deviceId)
        .single()

      expect(afterDevice?.last_seen_at).toBeDefined()
      if (beforeDevice?.last_seen_at) {
        expect(new Date(afterDevice!.last_seen_at).getTime()).toBeGreaterThan(
          new Date(beforeDevice.last_seen_at).getTime()
        )
      }
    })

    it('should return 404 when profile does not exist for device user', async () => {
      const supabase = getServiceClient()
      
      // Create a user and device, then delete the profile
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })

      await supabase.from('profiles').delete().eq('id', userId)

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(404)
      const data = await response.json()
      expect(data.success).toBe(false)
      expect(data.error).toBe('User profile not found')
    })
  })

  describe('Cache Headers', () => {
    it('should include no-cache headers to prevent edge caching', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(200)
      
      const cacheControl = response.headers.get('Cache-Control')
      expect(cacheControl).toBeDefined()
      expect(cacheControl).toContain('no-store')
      expect(cacheControl).toContain('no-cache')
      expect(cacheControl).toContain('must-revalidate')
      
      expect(response.headers.get('Pragma')).toBe('no-cache')
      expect(response.headers.get('Expires')).toBe('0')
    })
  })

  describe('Rate Limiting', () => {
    it('should return 429 when rate limit is exceeded', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })

      // Set rate limit state to exceeded
      rateLimitState.allowed = false
      rateLimitState.totalRequests = 31

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(429)
      const data = await response.json()
      expect(data.success).toBe(false)
      expect(data.error).toBe('Rate limit exceeded. Please try again later.')
      expect(data.retryAfter).toBeDefined()
      expect(typeof data.retryAfter).toBe('number')
    })

    it('should allow requests within rate limit', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })

      // Set rate limit state to allowed
      rateLimitState.allowed = true
      rateLimitState.totalRequests = 10

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(200)
    })

    it('should use deviceId for rate limiting when provided', async () => {
      const { checkRateLimit } = await import('@/lib/rate-limiter')
      
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })

      const request = createConfigRequest({ deviceId })
      await GET(request)

      expect(checkRateLimit).toHaveBeenCalledWith(
        deviceId,
        expect.objectContaining({ requests: 30, window: 60 })
      )
    })

    it('should use pairingCode for rate limiting when deviceId not provided', async () => {
      const { checkRateLimit } = await import('@/lib/rate-limiter')
      
      const { id: userId } = await seedUser()
      const pairingCode = uniqueCode()
      await seedDevice(userId, { status: 'paired', pairingCode })

      const request = createConfigRequest({ pairingCode })
      await GET(request)

      expect(checkRateLimit).toHaveBeenCalledWith(
        pairingCode,
        expect.objectContaining({ requests: 30, window: 60 })
      )
    })
  })

  describe('User Information', () => {
    it('should include user name from profile', async () => {
      const { id: userId } = await seedUser({ name: 'John Doe' })
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.config.userName).toBe('John Doe')
    })

    it('should default to "User" when profile name is missing', async () => {
      const supabase = getServiceClient()
      const { id: userId } = await seedUser({ name: 'Test' })
      
      // Remove name from profile
      await supabase
        .from('profiles')
        .update({ name: null })
        .eq('id', userId)

      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.config.userName).toBe('User')
    })
  })

  describe('Bitcoin Price Integration', () => {
    it('should include btcPrice when available', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(200)
      const data = await response.json()
      
      // btcPrice can be null if no price data exists, or a number if available
      if (data.config.btcPrice !== null) {
        expect(typeof data.config.btcPrice).toBe('number')
        expect(data.config.btcPrice).toBeGreaterThan(0)
      }
    })
  })

  describe('Coins Earned Since Last Sync', () => {
    it('should calculate coinsEarnedSinceLastSync correctly', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(200)
      const data = await response.json()
      
      // A fresh device receives the full authoritative pet-coin balance once.
      expect(data.config.coins).toBe(1000)
      expect(data.config.coinsEarnedSinceLastSync).toBe(1000)
    })
  })

  describe('Server URL', () => {
    it('should include serverUrl in configuration', async () => {
      const { id: userId } = await seedUser()
      const { id: deviceId } = await seedDevice(userId, { status: 'paired' })

      const request = createConfigRequest({ deviceId })
      const response = await GET(request)

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.config.serverUrl).toBeDefined()
      expect(typeof data.config.serverUrl).toBe('string')
    })
  })

  describe('Multiple Devices', () => {
    it('should return correct configuration for each device independently', async () => {
      const { id: user1Id } = await seedUser({ balance: 1000, petCoins: 50, name: 'User One' })
      const { id: user2Id } = await seedUser({ balance: 2000, petCoins: 100, name: 'User Two' })
      
      const { id: device1Id } = await seedDevice(user1Id, {
        status: 'paired',
        petName: 'Device1',
        petType: 'cat',
        coins: 50, // Per-device coin balance
      })
      const { id: device2Id } = await seedDevice(user2Id, {
        status: 'paired',
        petName: 'Device2',
        petType: 'dog',
        coins: 100, // Per-device coin balance
      })

      // Request config for device 1
      const request1 = createConfigRequest({ deviceId: device1Id })
      const response1 = await GET(request1)
      const data1 = await response1.json()

      expect(data1.config.deviceId).toBe(device1Id)
      expect(data1.config.userName).toBe('User One')
      expect(data1.config.balance).toBe(1000)
      expect(data1.config.coins).toBe(50) // Per-device coins
      expect(data1.config.petName).toBe('Device1')
      expect(data1.config.petType).toBe('cat')

      // Request config for device 2
      const request2 = createConfigRequest({ deviceId: device2Id })
      const response2 = await GET(request2)
      const data2 = await response2.json()

      expect(data2.config.deviceId).toBe(device2Id)
      expect(data2.config.userName).toBe('User Two')
      expect(data2.config.balance).toBe(2000)
      expect(data2.config.coins).toBe(100) // Per-device coins
      expect(data2.config.petName).toBe('Device2')
      expect(data2.config.petType).toBe('dog')
    })
  })
})
