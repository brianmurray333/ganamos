import { describe, it, expect } from 'vitest'
import { defaultJobRewardSats, FALLBACK_JOB_REWARD_SATS } from '@/lib/job-reward'

describe('default job reward', () => {
  it('is about $2 of sats, rounded up to the next 500', () => {
    // $2 at $42,634 = 4,691 sats -> 5,000
    expect(defaultJobRewardSats(42634)).toBe(5000)
    // $2 at $45,000 = 4,444 -> 4,500
    expect(defaultJobRewardSats(45000)).toBe(4500)
    // $2 at $100,000 = 2,000 exactly -> stays 2,000
    expect(defaultJobRewardSats(100000)).toBe(2000)
    // $2 at $30,000 = 6,667 -> 7,000
    expect(defaultJobRewardSats(30000)).toBe(7000)
  })
  it('never drops below $2', () => {
    for (const price of [20000, 37123, 42634, 61000, 99999, 150000]) {
      const sats = defaultJobRewardSats(price)
      expect((sats / 1e8) * price).toBeGreaterThanOrEqual(2)
      expect(sats % 500).toBe(0)
    }
  })
  it('falls back without a price, and is never below 500', () => {
    expect(defaultJobRewardSats(null)).toBe(FALLBACK_JOB_REWARD_SATS)
    expect(defaultJobRewardSats(0)).toBe(FALLBACK_JOB_REWARD_SATS)
    expect(defaultJobRewardSats(10_000_000)).toBe(500)
  })
})
