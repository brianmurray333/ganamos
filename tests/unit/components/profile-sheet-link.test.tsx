/**
 * @vitest-environment jsdom
 */
/**
 * An Activity row that opens a profile sheet (a group invite opens Groups).
 * The Activity list is itself a sheet on the profile, and the profile reads
 * ?sheet= only when it mounts, so there the row opens the sheet through an
 * event the profile listens for.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, renderHook, act } from '@testing-library/react'
import { createBrowserSupabaseClient } from '@/lib/supabase'
import { ActivityFeed } from '@/components/activity-feed'
import { OPEN_PROFILE_SHEET_EVENT, profileSheetOf, useProfileSheetRequests } from '@/lib/profile-sheet-link'

const invite = {
  id: 'act-1',
  type: 'group_invite_received',
  related_id: 'g1',
  timestamp: '2026-12-23T10:00:00Z',
  metadata: { group_name: 'MurHejna', inviter_name: 'Brian Murray' },
}

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} unobserve() {} })
  // activities: .from().select().eq().order().limit() → the invite
  const q: any = {}
  for (const m of ['select', 'eq', 'in', 'order']) q[m] = () => q
  q.limit = async () => ({ data: [invite], error: null })
  ;(createBrowserSupabaseClient() as any).from.mockReturnValue(q)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.history.pushState({}, '', '/')
})

describe('invite activity row', () => {
  it('on the profile, opens the Groups sheet instead of only changing the URL', async () => {
    window.history.pushState({}, '', '/profile')
    const opened: string[] = []
    const onOpen = (e: Event) => opened.push((e as CustomEvent).detail)
    window.addEventListener(OPEN_PROFILE_SHEET_EVENT, onOpen)
    render(<ActivityFeed userId="me" filter="all" />)
        const row = await screen.findByText('Brian invited you')
    expect(row.closest('a')).toBeNull()
    fireEvent.click(row)
    expect(opened).toEqual(['groups'])
    window.removeEventListener(OPEN_PROFILE_SHEET_EVENT, onOpen)
  })

  it('elsewhere, is a link to /profile?sheet=groups', async () => {
    window.history.pushState({}, '', '/activity')
    render(<ActivityFeed userId="me" filter="all" />)
    const row = await screen.findByText('Brian invited you')
    expect(row.closest('a')?.getAttribute('href')).toBe('/profile?sheet=groups')
  })
})

describe('the profile listens', () => {
  it('opens the asked-for sheet, and ignores unknown ones', () => {
    const open = vi.fn()
    renderHook(() => useProfileSheetRequests(open))
    act(() => {
      window.dispatchEvent(new CustomEvent(OPEN_PROFILE_SHEET_EVENT, { detail: 'groups' }))
      window.dispatchEvent(new CustomEvent(OPEN_PROFILE_SHEET_EVENT, { detail: 'nope' }))
    })
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith('groups')
  })

  it('profileSheetOf reads only /profile?sheet=<known>', () => {
    expect(profileSheetOf('/profile?sheet=groups')).toBe('groups')
    expect(profileSheetOf('/profile?sheet=evil')).toBeNull()
    expect(profileSheetOf('/post/1')).toBeNull()
    expect(profileSheetOf(undefined)).toBeNull()
  })
})
