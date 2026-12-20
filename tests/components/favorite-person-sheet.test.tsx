/**
 * @vitest-environment jsdom
 *
 * A person's mini profile from the family row. Viewing as a kid, the
 * parent's own tile offers "Switch back to your account".
 */
import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

const auth = vi.hoisted(() => ({
  current: { switchToAccount: vi.fn(), switchingAccount: false, switchingToUserId: null as string | null },
}))
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth.current }))
vi.mock('@/components/send-sats-sheet', () => ({ openSendSats: vi.fn() }))

import { FavoritePersonSheet } from '@/components/favorite-person-sheet'

const parent = { id: 'parent-1', name: 'Brian Murray', username: 'brian-murray', avatar_url: null, balance: -1 }

describe('FavoritePersonSheet', () => {
  it('viewing as a kid, the parent can switch back from their own tile', () => {
    render(<FavoritePersonSheet person={parent} onOpenChange={vi.fn()} canSwitch isSwitchBack canRemove={false} onRemove={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /Switch back to your account/ }))
    expect(auth.current.switchToAccount).toHaveBeenCalledWith('parent-1')
  })

  it("a kid's tile still says switch to their account", () => {
    const kid = { id: 'kid-1', name: 'Marlowe', username: 'marlowe', avatar_url: null, balance: 0 }
    render(<FavoritePersonSheet person={kid} onOpenChange={vi.fn()} canSwitch canRemove={false} onRemove={vi.fn()} />)
    expect(screen.getByRole('button', { name: /Switch to Marlowe's account/ })).toBeInTheDocument()
  })
})
