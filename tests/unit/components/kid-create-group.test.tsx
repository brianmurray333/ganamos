/**
 * @vitest-environment jsdom
 */
/**
 * Kids don't create groups: no "Create group" button in the Groups sheet while
 * viewing as a kid, and the create dialog refuses if it's reached anyway.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

const auth = vi.hoisted(() => ({ current: { isConnectedAccount: false } as any }))
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth.current }))
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }))
vi.mock('@/components/ui/toast', () => ({ toast }))
const from = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ createBrowserSupabaseClient: () => ({ from }) }))
vi.mock('@/components/groups-list', () => ({ GroupsList: () => null }))

import { GroupsSheet } from '@/components/profile-sheets/groups-sheet'
import { CreateGroupDialog } from '@/components/create-group-dialog'

beforeEach(() => {
  auth.current = { isConnectedAccount: false }
  toast.error.mockClear()
  from.mockReset()
})
afterEach(() => cleanup())

describe('Create group while viewing as a kid', () => {
  it('the Groups sheet has no Create group button without onCreate', () => {
    render(<GroupsSheet open onOpenChange={() => {}} userId="kid" onFind={() => {}} onSelect={() => {}} />)
    expect(screen.queryByText('Create group')).toBeNull()
  })

  it('the Groups sheet shows Create group for the parent', () => {
    render(<GroupsSheet open onOpenChange={() => {}} userId="mom" onCreate={() => {}} onFind={() => {}} onSelect={() => {}} />)
    expect(screen.getByText('Create group')).toBeTruthy()
  })

  it('the create dialog refuses while viewing as a kid, without touching the database', () => {
    auth.current = { isConnectedAccount: true }
    render(<CreateGroupDialog open onOpenChange={() => {}} userId="kid" onSuccess={() => {}} />)
    fireEvent.change(screen.getByLabelText(/group name/i), { target: { value: 'MurHejna' } })
    fireEvent.submit(screen.getByLabelText(/group name/i).closest('form')!)
    expect(toast.error).toHaveBeenCalledWith('Switch to your account to create a group')
    expect(from).not.toHaveBeenCalled()
  })
})
