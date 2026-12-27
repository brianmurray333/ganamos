/**
 * @vitest-environment jsdom
 *
 * Job cards: who a job was sent to. One person: a lock and their first name;
 * several: up to 3 avatars, then +N.
 */
import React from 'react'
import { it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { AssigneesBadge } from '@/components/post-card'
import { postAssignees, withAssignees, ASSIGNEES_EMBED } from '@/lib/post-assignees'

const person = (id: string, name: string) => ({ id, name, username: name.toLowerCase(), avatar_url: null })

it('orders assignees as picked, falls back to assigned_to_user, and keeps unreadable ones as ids', () => {
  expect(
    postAssignees({
      assignees: [
        { user_id: 'b', created_at: '2026-12-27T00:00:00.000002Z', profile: person('b', 'Leo') },
        { user_id: 'a', created_at: '2026-12-27T00:00:00.000001Z', profile: person('a', 'Mia') },
        { user_id: 'c', created_at: '2026-12-27T00:00:00.000003Z', profile: null },
      ],
    }).map((p) => p.id),
  ).toEqual(['a', 'b', 'c'])
  expect(postAssignees({ assigned_to_user: { id: 'x', name: 'Sam' }, assignees: [] })).toEqual([{ id: 'x', name: 'Sam' }])
  expect(postAssignees({})).toEqual([])
})

it('adds the embed only for a signed-in viewer', () => {
  expect(withAssignees('*', false)).toBe('*')
  expect(withAssignees('*', true)).toContain(ASSIGNEES_EMBED)
  expect(ASSIGNEES_EMBED).toContain('profiles(id, name, username, avatar_url)')
})

it('one person: lock and first name', () => {
  const { container } = render(<AssigneesBadge people={[person('a', 'Mia Smith')]} />)
  expect(container.textContent).toBe('Mia')
})

it('several: three avatars, then +N, and a label naming them', () => {
  const people = ['Mia', 'Leo', 'Sam', 'Ava', 'Eli'].map((n, i) => person(String(i), n))
  render(<AssigneesBadge people={people} />)
  const badge = screen.getByRole('img', { name: /Sent to 5 people/ })
  expect(badge.getAttribute('aria-label')).toBe('Sent to 5 people: Mia, Leo, Sam, Ava, Eli')
  expect(badge.textContent).toBe('MLS+2')
})

it('nobody: nothing', () => {
  const { container } = render(<AssigneesBadge people={[]} />)
  expect(container.textContent).toBe('')
})
