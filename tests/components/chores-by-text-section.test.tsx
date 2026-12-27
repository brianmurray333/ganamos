/**
 * @vitest-environment jsdom
 *
 * Account sheet, "Text a job": the Ganamos number (sms: link, Save to
 * contacts) and the phone verification, before and after verifying.
 */
import React from 'react'
import { it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const auth = vi.hoisted(() => ({ value: {} as any }))
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth.value }))
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import {
  ChoresByTextSection,
  prefetchTextAJobStatus,
  __resetTextAJobStatusCache,
} from '@/components/profile-sheets/chores-by-text-section'

let status: any
beforeEach(() => {
  __resetTextAJobStatusCache()
  auth.value = { user: { id: 'parent' }, activeUserId: null }
  status = { eligible: true, phone: null, textNumber: '+15713434293', choresEmail: 'chores@example.com' }
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => status })) as any
})

it('before verifying: the Ganamos number, Save to contacts, "Confirm your number" and the number field', async () => {
  const { container } = render(<ChoresByTextSection open />)
  await screen.findByText('Text a job')
  expect(container.textContent).toContain('Text (571) 343-4293 to post jobs via text.')
  expect(screen.getByText('Confirm your number to enable.')).toBeTruthy()
  expect(screen.getByRole('link', { name: '(571) 343-4293' }).getAttribute('href')).toBe('sms:+15713434293')
  expect(screen.getByRole('link', { name: 'Save Ganamos to contacts' }).getAttribute('href')).toBe('/api/contact/ganamos')
  const input = screen.getByLabelText('Mobile number')
  expect(input.getAttribute('inputmode')).toBe('tel')
  expect(input.getAttribute('autocomplete')).toBe('tel')
  expect(screen.getByRole('button', { name: 'Send code' })).toBeTruthy()
  // No email copy in this section
  expect(container.textContent).not.toMatch(/email/i)
  expect(container.textContent).not.toContain('chores@example.com')
})

it('sends a code, then shows the one-time-code field', async () => {
  render(<ChoresByTextSection open />)
  const input = await screen.findByLabelText('Mobile number')
  ;(global.fetch as any).mockImplementation(async (_url: string, init?: any) =>
    init?.method === 'POST' ? { ok: true, json: async () => ({ ok: true }) } : { ok: true, json: async () => status })
  fireEvent.change(input, { target: { value: '5551234567' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send code' }))
  const code = await screen.findByLabelText('Verification code')
  expect(code.getAttribute('inputmode')).toBe('numeric')
  expect(code.getAttribute('autocomplete')).toBe('one-time-code')
})

it('after verifying: their number with Edit, the reminder and Save to contacts; no "Confirm" line', async () => {
  status.phone = '+15551234567'
  const { container } = render(<ChoresByTextSection open />)
  await screen.findByText('(555) 123-4567')
  expect(screen.queryByText('Confirm your number to enable.')).toBeNull()
  expect(screen.queryByLabelText('Mobile number')).toBeNull()
  expect(container.textContent).toContain('Text (571) 343-4293 to post jobs via text.')
  expect(screen.getByRole('link', { name: 'Save Ganamos to contacts' })).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  expect(screen.getByLabelText('Mobile number')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Remove number' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByLabelText('Mobile number')).toBeNull()
  expect(screen.getByText('(555) 123-4567')).toBeTruthy()
})

it('without a Ganamos number configured, still offers verification but no number or contact card', async () => {
  status.textNumber = null
  render(<ChoresByTextSection open />)
  await screen.findByText('Confirm your number to enable.')
  expect(screen.queryByRole('link', { name: 'Save Ganamos to contacts' })).toBeNull()
})

it('hidden for accounts that cannot have a phone, and while viewing as a kid', async () => {
  status.eligible = false
  const { container, unmount } = render(<ChoresByTextSection open />)
  await waitFor(() => expect(global.fetch).toHaveBeenCalled())
  expect(container.textContent).toBe('')
  unmount()
  status.eligible = true
  auth.value = { user: { id: 'parent' }, activeUserId: 'kid' }
  const again = render(<ChoresByTextSection open />)
  expect(again.container.textContent).toBe('')
})

it('renders with the rest of the sheet once prefetched (no late pop-in)', async () => {
  prefetchTextAJobStatus('parent')
  await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1))
  await Promise.resolve()
  await Promise.resolve()
  render(<ChoresByTextSection open />)
  // Present on the very first render, before any refetch resolves
  expect(screen.getByText('Text a job')).toBeTruthy()
})

it('prefetch is skipped without a user and does not refetch a cached user', async () => {
  prefetchTextAJobStatus(undefined)
  expect(global.fetch).not.toHaveBeenCalled()
  prefetchTextAJobStatus('parent')
  await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1))
  await new Promise((r) => setTimeout(r, 0))
  prefetchTextAJobStatus('parent')
  expect(global.fetch).toHaveBeenCalledTimes(1)
})

it('after removing the number, a stale background refresh cannot bring it back', async () => {
  // Cached as verified, so the controls are usable while the sheet refreshes
  status.phone = '+15551234567'
  prefetchTextAJobStatus('parent')
  await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1))
  await new Promise((r) => setTimeout(r, 0))

  // The open-time refresh hangs, then answers with the old (verified) status
  let releaseStale: () => void = () => {}
  const staleStatus = { ...status }
  ;(global.fetch as any).mockImplementation(async (_url: string, init?: any) => {
    if (init?.method === 'DELETE') return { ok: true, json: async () => ({ ok: true }) }
    if ((global.fetch as any).mock.calls.filter((c: any[]) => !c[1]?.method).length === 2) {
      await new Promise<void>((r) => (releaseStale = r))
      return { ok: true, json: async () => staleStatus }
    }
    return { ok: true, json: async () => ({ ...status, phone: null }) }
  })

  render(<ChoresByTextSection open />)
  expect(screen.getByText('(555) 123-4567')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  fireEvent.click(screen.getByRole('button', { name: 'Remove number' }))
  await screen.findByText('Confirm your number to enable.')

  releaseStale()
  await new Promise((r) => setTimeout(r, 0))
  expect(screen.queryByText('(555) 123-4567')).toBeNull()
  expect(screen.getByText('Confirm your number to enable.')).toBeTruthy()
})
