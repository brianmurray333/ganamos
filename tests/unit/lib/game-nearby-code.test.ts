import { describe, it, expect } from 'vitest'
import { createHash } from 'crypto'
import { makeNearbyCode, normaliseNearbyCode } from '@/lib/game-rooms'

describe('nearby codes', () => {
  it('are 12 random bytes as hex, stored only as their sha256', () => {
    const a = makeNearbyCode()
    const b = makeNearbyCode()
    expect(a.code).toMatch(/^[0-9a-f]{24}$/)
    expect(a.code).not.toBe(b.code)
    expect(a.hash).toBe(createHash('sha256').update(a.code, 'utf8').digest('hex'))
  })

  it('accept only 24 hex characters', () => {
    expect(normaliseNearbyCode(' 00112233445566778899AABB ')).toBe('00112233445566778899aabb')
    expect(normaliseNearbyCode('00112233445566778899aab')).toBeNull()
    expect(normaliseNearbyCode('00112233445566778899aabbc')).toBeNull()
    expect(normaliseNearbyCode('zz112233445566778899aabb')).toBeNull()
    expect(normaliseNearbyCode(123)).toBeNull()
    expect(normaliseNearbyCode(undefined)).toBeNull()
  })
})
