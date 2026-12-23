/**
 * @vitest-environment jsdom
 */
/**
 * The share step after creating a group: tapping the invite link or the group
 * code copies it, and the copy icon inside the field turns into a check.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'

vi.mock('@/components/auth-provider', () => ({ useAuth: () => ({ isConnectedAccount: false }) }))
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }))
vi.mock('@/components/ui/toast', () => ({ toast }))
const group = vi.hoisted(() => ({
  id: 'g1',
  name: 'Murrays',
  invite_code: 'AbCdEf1234',
  group_code: 'K7QZ',
}))
const from = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ createBrowserSupabaseClient: () => ({ from }) }))

import { CreateGroupDialog } from '@/components/create-group-dialog'
import { ShareGroupModal } from '@/components/share-group-modal'

const writeText = vi.fn()

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  toast.success.mockClear()
  toast.error.mockClear()
  // Insert returns the new group; adding the creator as a member succeeds
  from.mockImplementation((table: string) =>
    table === 'groups'
      ? { insert: () => ({ select: () => ({ single: async () => ({ data: group, error: null }) }) }) }
      : { insert: async () => ({ error: null }) },
  )
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const iconState = (button: HTMLElement) =>
  button.querySelector('[data-copied]') ? 'check' : 'copy'

async function openShareStep() {
  render(<CreateGroupDialog open onOpenChange={() => {}} userId="mom" onSuccess={() => {}} />)
  fireEvent.change(screen.getByLabelText(/group name/i), { target: { value: 'Murrays' } })
  await act(async () => {
    fireEvent.submit(screen.getByLabelText(/group name/i).closest('form')!)
  })
  await screen.findByRole('button', { name: /^Copy invite link: https?:\/\// })
}

describe('Create group: share step', () => {
  it('tapping the invite link copies it and shows a check briefly', async () => {
    await openShareStep()
    const field = screen.getByRole('button', { name: /^Copy invite link: https?:\/\// })
    expect(field.textContent).toContain('https://www.ganamos.earth/groups/join/AbCdEf1234')
    expect(iconState(field)).toBe('copy')

    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(field)
    })
    expect(writeText).toHaveBeenCalledWith('https://www.ganamos.earth/groups/join/AbCdEf1234')
    expect(toast.success).toHaveBeenCalledWith('Copied')
    expect(iconState(field)).toBe('check')

    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(iconState(field)).toBe('copy')
  })

  it('tapping the group code copies just the code', async () => {
    await openShareStep()
    const field = screen.getByRole('button', { name: /^Copy group code: \w+/ })
    await act(async () => {
      fireEvent.click(field)
    })
    expect(writeText).toHaveBeenCalledWith('K7QZ')
    expect(iconState(field)).toBe('check')
    // The other field is untouched
    expect(iconState(screen.getByRole('button', { name: /^Copy invite link: https?:\/\// }))).toBe('copy')
  })

  it('keeps the share buttons beside each field', async () => {
    await openShareStep()
    expect(screen.getByRole('button', { name: 'Share link' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Share code' })).toBeTruthy()
  })

  it('a failed copy says so and keeps the copy icon', async () => {
    await openShareStep()
    writeText.mockRejectedValueOnce(new Error('denied'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const field = screen.getByRole('button', { name: /^Copy group code: \w+/ })
    await act(async () => {
      fireEvent.click(field)
    })
    expect(toast.error).toHaveBeenCalledWith("Couldn't copy")
    expect(iconState(field)).toBe('copy')
  })
})

describe('Share group sheet', () => {
  it('copies the invite link and the code when tapped', async () => {
    render(<ShareGroupModal open onOpenChange={() => {}} group={group as any} onDone={() => {}} />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Copy invite link: https?:\/\// }))
    })
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/groups/join/AbCdEf1234`)
    const code = screen.getByRole('button', { name: /^Copy group code: \w+/ })
    await act(async () => {
      fireEvent.click(code)
    })
    expect(writeText).toHaveBeenLastCalledWith('K7QZ')
    expect(iconState(code)).toBe('check')
  })
})
