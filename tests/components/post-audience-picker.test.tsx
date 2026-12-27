/**
 * @vitest-environment jsdom
 *
 * "Post to" picker: pills for people, one exclusive group pill, Backspace
 * removal, the 10-person cap, and stale username results being dropped.
 */
import React, { useState } from 'react'
import { it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import {
  PostAudiencePicker,
  pillLabels,
  MAX_PEOPLE,
  type AudiencePerson,
  type PostAudience,
} from '@/components/post-audience-picker'

const family: AudiencePerson[] = [
  { id: 'k1', name: 'Mia Smith', username: 'mia', role: 'kid' },
  { id: 'k2', name: 'Leo Smith', username: 'leo', role: 'kid' },
  { id: 'p2', name: 'Dana Smith', username: 'dana', role: 'parent' },
]
const groups = [
  { id: 'g1', name: 'Smith Family' },
  { id: 'g2', name: 'Soccer Team' },
]

function Harness(props: {
  initial?: PostAudience
  searchUsers?: (q: string) => Promise<AudiencePerson[]>
  familyMembers?: AudiencePerson[]
  onValue?: (v: PostAudience) => void
  onCreateGroup?: () => void
}) {
  const [value, setValue] = useState<PostAudience>(props.initial ?? { kind: 'public' })
  return (
    <PostAudiencePicker
      value={value}
      onChange={(v) => {
        setValue(v)
        props.onValue?.(v)
      }}
      familyMembers={props.familyMembers ?? family}
      groups={groups}
      searchUsers={props.searchUsers ?? (async () => [])}
      excludeUserId="me"
      onCreateGroup={props.onCreateGroup}
    />
  )
}

const input = () => screen.getByRole('combobox', { name: 'Post to' }) as HTMLInputElement
const list = () => screen.getByRole('listbox')
const option = (name: RegExp | string) => within(list()).getByRole('option', { name: new RegExp(name) })

it('empty is Public; focusing lists family (co-parent first) then groups', () => {
  render(<Harness />)
  expect(input().placeholder).toBe('Public · anyone can see this job')
  fireEvent.focus(input())
  const names = within(list()).getAllByRole('option').map((o) => o.textContent)
  expect(names[0]).toContain('Dana Smith')
  expect(names.slice(1, 3).join()).toMatch(/Mia Smith.*Leo Smith/)
  expect(names[3]).toContain('Smith Family')
  expect(names[3]).toContain('Group members only')
})

it('adds people as pills, hides groups, and removes a pill with ×', () => {
  render(<Harness />)
  fireEvent.focus(input())
  fireEvent.click(option('Mia Smith'))
  fireEvent.click(option('Leo Smith'))
  expect(screen.getByRole('button', { name: 'Remove Mia' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Remove Leo' })).toBeTruthy()
  // Picked people leave the list; groups are hidden while people are picked
  expect(within(list()).queryByText('Mia Smith')).toBeNull()
  expect(within(list()).queryByText('Soccer Team')).toBeNull()
  // No "Visible to…" line
  expect(document.body.textContent).not.toMatch(/Visible to/)
  fireEvent.click(screen.getByRole('button', { name: 'Remove Mia' }))
  expect(screen.queryByRole('button', { name: 'Remove Mia' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Remove Leo' }))
  expect(input().placeholder).toBe('Public · anyone can see this job')
})

it('Backspace on an empty input removes the last pill, not while typing', () => {
  const onValue = vi.fn()
  render(<Harness onValue={onValue} />)
  fireEvent.focus(input())
  fireEvent.click(option('Mia Smith'))
  fireEvent.click(option('Leo Smith'))
  fireEvent.change(input(), { target: { value: 'x' } })
  fireEvent.keyDown(input(), { key: 'Backspace' })
  expect(screen.getByRole('button', { name: 'Remove Leo' })).toBeTruthy()
  fireEvent.change(input(), { target: { value: '' } })
  fireEvent.keyDown(input(), { key: 'Backspace' })
  expect(screen.queryByRole('button', { name: 'Remove Leo' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Remove Mia' })).toBeTruthy()
  fireEvent.keyDown(input(), { key: 'Backspace' })
  expect(onValue).toHaveBeenLastCalledWith({ kind: 'public' })
})

it('a group is the only pill: people are disabled with a hint, another group replaces it', () => {
  const onValue = vi.fn()
  render(<Harness onValue={onValue} />)
  fireEvent.focus(input())
  fireEvent.click(option('Smith Family'))
  expect(screen.getByRole('button', { name: 'Remove Smith Family' })).toBeTruthy()
  expect(within(list()).getByText('Remove the group to pick people.')).toBeTruthy()
  const mia = option('Mia Smith')
  expect(mia.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(mia)
  expect(onValue).toHaveBeenCalledTimes(1)
  fireEvent.click(option('Soccer Team'))
  expect(onValue).toHaveBeenLastCalledWith({ kind: 'group', group: groups[1] })
  expect(screen.queryByRole('button', { name: 'Remove Smith Family' })).toBeNull()
  fireEvent.keyDown(input(), { key: 'Backspace' })
  expect(onValue).toHaveBeenLastCalledWith({ kind: 'public' })
})

it(`caps at ${MAX_PEOPLE} people: the input is disabled with a hint`, () => {
  const many = Array.from({ length: MAX_PEOPLE + 1 }, (_, i) => ({ id: `k${i}`, name: `Kid${i}`, username: `kid${i}` }))
  render(<Harness familyMembers={many} />)
  fireEvent.focus(input())
  for (let i = 0; i < MAX_PEOPLE; i++) fireEvent.click(option(`^Kid${i}\\b`))
  expect(input().disabled).toBe(true)
  expect(screen.getByTestId('audience-hint').textContent).toBe(`Up to ${MAX_PEOPLE} people.`)
  expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(MAX_PEOPLE)
})

it('typing filters locally and an older username search answer is dropped', async () => {
  const pending: Record<string, (r: AudiencePerson[]) => void> = {}
  const searchUsers = vi.fn((q: string) => new Promise<AudiencePerson[]>((res) => (pending[q] = res)))
  render(<Harness searchUsers={searchUsers} />)
  fireEvent.focus(input())
  fireEvent.change(input(), { target: { value: 'le' } })
  // Local filter is instant
  expect(within(list()).getByText('Leo Smith')).toBeTruthy()
  expect(within(list()).queryByText('Mia Smith')).toBeNull()
  await waitFor(() => expect(searchUsers).toHaveBeenCalledWith('le'))
  fireEvent.change(input(), { target: { value: '@leon' } })
  await waitFor(() => expect(searchUsers).toHaveBeenCalledWith('leon'))
  // Newer answer first, then the stale one arrives
  pending['leon']([{ id: 'u2', name: 'Leon Park', username: 'leonp' }])
  await within(list()).findByText('Leon Park')
  pending['le']([{ id: 'u1', name: 'Lexi Old', username: 'lexi' }, { id: 'me', name: 'Me', username: 'me' }])
  await new Promise((r) => setTimeout(r, 20))
  expect(within(list()).queryByText('Lexi Old')).toBeNull()
  expect(within(list()).getByText('Leon Park')).toBeTruthy()
  fireEvent.click(option('Leon Park'))
  expect(screen.getByRole('button', { name: 'Remove Leon' })).toBeTruthy()
  expect(input().value).toBe('')
})

it('pills that share a first name show @username instead', () => {
  const twins = [
    { id: 'a', name: 'Mia Smith', username: 'mia' },
    { id: 'b', name: 'Mia Jones', username: 'miaj' },
    { id: 'c', name: 'Leo Smith', username: 'leo' },
  ]
  expect([...pillLabels(twins).values()]).toEqual(['@mia', '@miaj', 'Leo'])
  render(<Harness familyMembers={twins} />)
  fireEvent.focus(input())
  fireEvent.click(option('Mia Smith'))
  expect(screen.getByRole('button', { name: 'Remove Mia' })).toBeTruthy()
  fireEvent.click(option('Mia Jones'))
  expect(screen.getByRole('button', { name: 'Remove @mia' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Remove @miaj' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Remove @miaj' }))
  expect(screen.getByRole('button', { name: 'Remove Mia' })).toBeTruthy()
})

it('"Create new group" is the last suggestion, hidden once people are picked', () => {
  const onCreateGroup = vi.fn()
  render(<Harness onCreateGroup={onCreateGroup} />)
  fireEvent.focus(input())
  const opts = within(list()).getAllByRole('option')
  expect(opts[opts.length - 1].textContent).toContain('Create new group')
  fireEvent.click(option('Mia Smith'))
  expect(within(list()).queryByText('Create new group')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Remove Mia' }))
  fireEvent.click(option('Create new group'))
  expect(onCreateGroup).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('listbox')).toBeNull()
})

it('without onCreateGroup there is no "Create new group" row', () => {
  render(<Harness />)
  fireEvent.focus(input())
  expect(within(list()).queryByText('Create new group')).toBeNull()
})
