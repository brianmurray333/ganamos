/**
 * @vitest-environment jsdom
 *
 * The open pet setup keeps the pet on its egg (marks its code every 15 s)
 * and frees it as soon as setup closes or the phone leaves the page.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { usePetScanHeartbeat, PAIRING_SCAN_HEARTBEAT_SECONDS } from '@/lib/pet-scan-heartbeat'
import { PAIRING_SCAN_WINDOW_SECONDS } from '@/lib/pet-sightings'

let sent: Array<{ via: 'fetch' | 'beacon'; body: any }>
let visibility: DocumentVisibilityState
const RealBlob = global.Blob

beforeEach(() => {
  vi.useFakeTimers()
  sent = []
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  global.fetch = vi.fn(async (_url: any, init?: any) => {
    sent.push({ via: 'fetch', body: JSON.parse(init.body) })
    return { ok: true, json: async () => ({ ok: true }) } as any
  }) as any
  ;(navigator as any).sendBeacon = vi.fn((url: string, data: Blob) => {
    // jsdom's Blob has no .text() everywhere: read what was queued synchronously
    sent.push({ via: 'beacon', body: (data as any).__body })
    return true
  })
  ;(global as any).Blob = class extends RealBlob {
    __body: any
    constructor(parts: any[], opts?: any) {
      super(parts, opts)
      this.__body = JSON.parse(parts.join(''))
    }
  }
})
afterEach(() => {
  vi.useRealTimers()
  global.Blob = RealBlob
})

const marks = () => sent.filter((s) => s.body.open).length
const clears = () => sent.filter((s) => !s.body.open)

describe('usePetScanHeartbeat', () => {
  it('refreshes well inside the server window', () => {
    expect(PAIRING_SCAN_HEARTBEAT_SECONDS * 2).toBeLessThan(PAIRING_SCAN_WINDOW_SECONDS)
  })

  it('marks at once, refreshes every 15 s, and clears by beacon when setup closes', () => {
    const { rerender } = renderHook(({ on }) => usePetScanHeartbeat('AB12CD', on), { initialProps: { on: true } })
    expect(sent).toEqual([{ via: 'fetch', body: { code: 'AB12CD', open: true } }])
    vi.advanceTimersByTime(PAIRING_SCAN_HEARTBEAT_SECONDS * 1000 * 3)
    expect(marks()).toBe(4)
    rerender({ on: false })
    expect(clears()).toEqual([{ via: 'beacon', body: { code: 'AB12CD', open: false } }])
    vi.advanceTimersByTime(60_000)
    expect(marks()).toBe(4) // stopped
  })

  it('clears when the page goes away, and marks again on coming back', () => {
    renderHook(() => usePetScanHeartbeat('AB12CD', true))
    visibility = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(clears()).toHaveLength(1)
    vi.advanceTimersByTime(60_000)
    expect(marks()).toBe(1) // no heartbeat while away
    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(marks()).toBe(2)
    window.dispatchEvent(new Event('pagehide'))
    expect(clears()).toHaveLength(2)
  })

  it('clears once on unmount', () => {
    const { unmount } = renderHook(() => usePetScanHeartbeat('AB12CD', true))
    unmount()
    expect(clears()).toHaveLength(1)
  })

  it('does nothing without a valid code or while inactive', () => {
    renderHook(() => usePetScanHeartbeat(undefined, true))
    renderHook(() => usePetScanHeartbeat('AB12', true))
    const { unmount } = renderHook(() => usePetScanHeartbeat('AB12CD', false))
    unmount()
    vi.advanceTimersByTime(60_000)
    expect(sent).toEqual([])
  })

  it('falls back to a keepalive fetch if the beacon is refused', () => {
    ;(navigator as any).sendBeacon = vi.fn(() => false)
    const { unmount } = renderHook(() => usePetScanHeartbeat('AB12CD', true))
    unmount()
    expect(clears()).toEqual([{ via: 'fetch', body: { code: 'AB12CD', open: false } }])
    expect((global.fetch as any).mock.calls.at(-1)[1].keepalive).toBe(true)
  })
})
