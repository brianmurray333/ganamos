/**
 * @vitest-environment jsdom
 *
 * Adding people to a group: a tap answers at once, rows don't block each
 * other, and a refusal puts the button back.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'

vi.mock('@/components/ui/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

import { AddMembersSheet } from '@/components/profile-sheets/add-members-sheet'
import { toast } from '@/components/ui/toast'

const person = (id: string, name: string, kid: boolean) => ({ id, name, username: id, avatarUrl: null, kid, state: null })
let posts: Array<{ userId: string; answer: (status: number, body: unknown) => Promise<void> }>
const onChanged = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  posts = []
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as any
  global.fetch = vi.fn((_url: any, init?: any) => {
    if (init?.method === 'POST') {
      return new Promise((resolve) => {
        posts.push({
          userId: JSON.parse(init.body).userId,
          answer: (status, body) => act(async () => resolve({ ok: status < 400, status, json: async () => body })),
        })
      })
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({ suggestions: [person('sam', 'Sam', false), person('robin', 'Robin', true), person('casey', 'Casey', true)] }),
    })
  }) as any
  render(<AddMembersSheet open onOpenChange={vi.fn()} groupId="g" onShareLink={vi.fn()} onChanged={onChanged} />)
})

const button = (name: string) => screen.findByRole('button', { name })

describe('AddMembersSheet', () => {
  it('shows Added before the server answers, and leaves the other rows tappable', async () => {
    fireEvent.click(await button('Add Robin'))
    expect(screen.getByText('Added')).toBeInTheDocument()
    expect(await button('Add Casey')).toBeEnabled()

    fireEvent.click(await button('Add Casey'))
    expect(screen.getAllByText('Added')).toHaveLength(2)
    expect(posts.map((p) => p.userId)).toEqual(['robin', 'casey'])

    await posts[0].answer(200, { state: 'added' })
    expect(onChanged).not.toHaveBeenCalled()
    await posts[1].answer(200, { state: 'added' })
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(screen.getAllByText('Added')).toHaveLength(2)
  })

  it('puts Add back and says who failed when the server refuses', async () => {
    fireEvent.click(await button('Add Robin'))
    await posts[0].answer(403, { error: 'Not allowed' })
    await waitFor(() => expect(screen.queryByText('Added')).toBeNull())
    expect(await button('Add Robin')).toBeEnabled()
    expect(toast.error).toHaveBeenCalledWith("Couldn't add Robin", { description: 'Not allowed' })
    expect(onChanged).not.toHaveBeenCalled()
  })

  it("doesn't claim an invite is sent until it is, and sends it once", async () => {
    const invite = await button('Invite Sam')
    fireEvent.click(invite)
    fireEvent.click(invite)
    expect(invite).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByText('Invited')).toBeNull()
    expect(posts).toHaveLength(1)
    await posts[0].answer(200, { state: 'invited' })
    expect(await screen.findByText('Invited')).toBeInTheDocument()
  })
})
