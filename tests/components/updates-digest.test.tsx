/**
 * @vitest-environment jsdom
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/lib/supabase', () => ({ createBrowserSupabaseClient: () => ({}) }))
vi.mock('@/components/auth-provider', () => ({ useAuth: () => ({ user: null, activeUserId: null }) }))
vi.mock('@/app/actions/review-reminder-actions', () => ({ sendReviewReminderAction: vi.fn() }))

import { summarizeUpdates, UpdatesSheet } from '@/components/pending-reviews'

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as any
})

describe('updates digest', () => {
  it('summarizes several updates in one line', () => {
    expect(
      summarizeUpdates([
        { kind: 'review' },
        { kind: 'review' },
        { kind: 'approved' },
        { kind: 'returned' },
        { kind: 'reminder' },
      ])
    ).toBe('2 fixes to review · 1 approved · 1 sent back · 1 reminder')
    expect(summarizeUpdates([{ kind: 'review' }, { kind: 'reminder' }, { kind: 'reminder' }])).toBe(
      '1 fix to review · 2 reminders'
    )
  })

  it('lists every update and opens its post when tapped', () => {
    const onOpenPost = vi.fn()
    render(
      <UpdatesSheet
        open
        onOpenChange={() => {}}
        onOpenPost={onOpenPost}
        updates={[
          { key: 'review-a', kind: 'review', title: 'Marlowe submitted a fix', detail: 'Dishes · 500 sats', postId: 'a' },
          { key: 'approved-b', kind: 'approved', title: 'Fix approved · +200 sats', postId: 'b' },
          { key: 'reminder-c', kind: 'reminder', title: 'Kittle sent a reminder', postId: 'c' },
        ]}
      />
    )
    expect(screen.getByText('Updates')).toBeTruthy()
    expect(screen.getByText('1 fix to review · 1 approved · 1 reminder')).toBeTruthy()
    fireEvent.click(screen.getByText('Fix approved · +200 sats'))
    expect(onOpenPost).toHaveBeenCalledWith('b')
  })
})
