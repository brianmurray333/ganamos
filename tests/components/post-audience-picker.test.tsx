/**
 * @vitest-environment jsdom
 *
 * "Who can see this?" picker: one row on the form (only the choice, no
 * counts) that opens a sheet with Public, the family group once, the other
 * groups, and people with checkboxes. Public/Family/group pick and close;
 * people keep the sheet open with "Done (N)"; switching between a group and
 * people clears the other with a note; the search isn't auto-focused and an
 * older username answer is dropped.
 */
import React, { useState } from 'react'
import { it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import {
  PostAudiencePicker,
  pillLabels,
  audienceLabel,
  splitGroups,
  MAX_PEOPLE,
  type AudienceGroup,
  type AudiencePerson,
  type PostAudience,
} from '@/components/post-audience-picker'
import { audienceRequest } from '@/lib/post-audience'

const family: AudiencePerson[] = [
  { id: 'k1', name: 'Kit Rivera', username: 'kit_r', role: 'kid' },
  { id: 'k2', name: 'Pip Rivera', username: 'pip_r', role: 'kid' },
  { id: 'p2', name: 'Sam Rivera', username: 'sam_r', role: 'parent' },
]
const groups: AudienceGroup[] = [
  { id: 'fam', name: 'Rivera family', kind: 'family', memberCount: 4 },
  { id: 'g1', name: 'Soccer team', kind: 'group', memberCount: 14 },
  { id: 'g2', name: 'Neighbors', kind: 'group', memberCount: 9 },
]
const familyGroupMembers: AudiencePerson[] = [
  { id: 'me', name: 'Alex Rivera' },
  { id: 'p2', name: 'Sam Rivera' },
  { id: 'k1', name: 'Kit Rivera' },
  { id: 'k2', name: 'Pip Rivera' },
]

function Harness(props: {
  initial?: PostAudience
  searchUsers?: (q: string) => Promise<AudiencePerson[]>
  familyMembers?: AudiencePerson[]
  groups?: AudienceGroup[]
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
      groups={props.groups ?? groups}
      familyGroupMembers={familyGroupMembers}
      searchUsers={props.searchUsers ?? (async () => [])}
      excludeUserId="me"
      onCreateGroup={props.onCreateGroup}
    />
  )
}

const row = () => screen.getByTestId('audience-row')
const rowValue = () => screen.getByTestId('audience-value').textContent
const sheet = () => screen.getByRole('dialog')
const openSheet = () => {
  fireEvent.click(row())
  return sheet()
}
const radio = (name: RegExp | string) => within(sheet()).getByRole('radio', { name: new RegExp(name) })
const box = (name: RegExp | string) => within(sheet()).getByRole('checkbox', { name: new RegExp(name) })
const section = (name: string) => within(sheet()).getByRole('region', { name })

it('the row says Public with a globe, and has no text field', () => {
  render(<Harness />)
  expect(rowValue()).toBe('Public')
  expect(row().querySelector('[data-icon="public"]')).toBeTruthy()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(document.body.textContent).not.toMatch(/Everyone/)
})

it('the sheet has a centred title and the standard sheet X', () => {
  render(<Harness />)
  openSheet()
  const title = within(sheet()).getByRole('heading', { name: 'Who can see this job?' })
  expect(title.className).toContain('text-center')
  expect(within(sheet()).getByRole('button', { name: 'Close' })).toBeTruthy()
  fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('the family group shows once, in the Family card, and never under Groups', () => {
  render(<Harness />)
  openSheet()
  expect(within(sheet()).getAllByText('Rivera family')).toHaveLength(1)
  const card = within(sheet()).getByTestId('family-card')
  expect(card.textContent).toContain('Rivera family')
  expect(card.closest('button')!.querySelector('[data-icon="family"]')).toBeTruthy()
  expect(within(section('Groups')).queryByText('Rivera family')).toBeNull()
})

it('kind=group groups are listed under Groups, with a count inside the sheet', () => {
  render(<Harness />)
  openSheet()
  const g = section('Groups')
  expect(within(g).getByText('Soccer team')).toBeTruthy()
  expect(within(g).getByText('14 people')).toBeTruthy()
  expect(within(g).getByText('Neighbors')).toBeTruthy()
})

it('no family group, no Family card; two family groups still show one', () => {
  const { unmount } = render(<Harness groups={groups.filter((g) => g.kind !== 'family')} />)
  openSheet()
  expect(within(sheet()).queryByTestId('family-card')).toBeNull()
  unmount()
  const two = [...groups, { id: 'fam2', name: 'Other family', kind: 'family' as const }]
  expect(splitGroups(two).family?.id).toBe('fam')
  expect(splitGroups(two).others.map((g) => g.id)).toEqual(['g1', 'g2'])
})

it('tapping Family or a group picks it and closes; the row shows only the name', () => {
  const onValue = vi.fn()
  render(<Harness onValue={onValue} />)
  openSheet()
  fireEvent.click(radio('Rivera family'))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(rowValue()).toBe('Rivera family')
  expect(row().querySelector('[data-icon="family"]')).toBeTruthy()
  expect(row().textContent).not.toMatch(/\d|people|person/)
  // Family is an ordinary group in the request
  expect(audienceRequest(onValue.mock.lastCall![0])).toEqual({ groupId: 'fam', assignees: [] })

  openSheet()
  fireEvent.click(radio('Soccer team'))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(rowValue()).toBe('Soccer team')
  expect(row().querySelector('[data-icon="group"]')).toBeTruthy()
  expect(row().textContent).not.toMatch(/14|people/)

  openSheet()
  expect(radio('Soccer team').getAttribute('aria-checked')).toBe('true')
  fireEvent.click(radio('^Public'))
  expect(rowValue()).toBe('Public')
})

it('ticking people keeps the sheet open with Done (N); the row shows only names', () => {
  render(<Harness />)
  openSheet()
  fireEvent.click(box('Kit Rivera'))
  fireEvent.click(box('Pip Rivera'))
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(box('Kit Rivera').getAttribute('aria-checked')).toBe('true')
  fireEvent.click(within(sheet()).getByRole('button', { name: 'Done (2)' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(rowValue()).toBe('Kit, Pip')
  expect(row().textContent).not.toMatch(/2 people|people/)
})

it('people -> group clears the people and shows a note; group -> people clears the group', () => {
  const onValue = vi.fn()
  render(<Harness onValue={onValue} />)
  openSheet()
  fireEvent.click(box('Kit Rivera'))
  fireEvent.click(radio('Soccer team'))
  expect(onValue).toHaveBeenLastCalledWith({ kind: 'group', group: { id: 'g1', name: 'Soccer team', kind: 'group' } })
  // Stays open so the note is seen; nothing is disabled
  expect(within(sheet()).getByTestId('audience-note').textContent).toMatch(/^Kit removed/)
  expect(box('Kit Rivera').getAttribute('aria-checked')).toBe('false')
  expect(within(sheet()).queryAllByRole('checkbox', { hidden: false }).every((b) => !b.hasAttribute('disabled'))).toBe(true)
  fireEvent.click(within(sheet()).getByRole('button', { name: 'Done' }))
  expect(rowValue()).toBe('Soccer team')

  openSheet()
  fireEvent.click(box('Pip Rivera'))
  expect(onValue).toHaveBeenLastCalledWith({ kind: 'people', people: [family[1]] })
  expect(within(sheet()).getByTestId('audience-note').textContent).toMatch(/^Soccer team removed/)
  expect(radio('Soccer team').getAttribute('aria-checked')).toBe('false')
  expect(within(sheet()).getByRole('button', { name: 'Done (1)' })).toBeTruthy()
})

it('the search field is not focused when the sheet opens', () => {
  render(<Harness />)
  openSheet()
  const search = within(sheet()).getByRole('searchbox', { name: 'Search by username' })
  expect(document.activeElement).not.toBe(search)
  expect(search.hasAttribute('autofocus')).toBe(false)
})

it('lists co-parents before kids and never the poster', () => {
  render(<Harness familyMembers={[...family, { id: 'me', name: 'Alex Rivera', role: 'parent' }]} />)
  openSheet()
  const names = within(section('People'))
    .getAllByRole('checkbox')
    .map((b) => b.textContent)
  expect(names[0]).toContain('Sam Rivera')
  expect(names.slice(1).join()).toMatch(/Kit Rivera.*Pip Rivera/)
  expect(names.join()).not.toContain('Alex')
})

it(`caps at ${MAX_PEOPLE} people with a note, without greying anyone out`, () => {
  const many = Array.from({ length: MAX_PEOPLE + 1 }, (_, i) => ({ id: `k${i}`, name: `Kid${i}`, username: `kid${i}` }))
  const onValue = vi.fn()
  render(<Harness familyMembers={many} onValue={onValue} />)
  openSheet()
  for (let i = 0; i < MAX_PEOPLE; i++) fireEvent.click(box(`^Kid${i}\\b`))
  fireEvent.click(box(`^Kid${MAX_PEOPLE}\\b`))
  expect(onValue).toHaveBeenCalledTimes(MAX_PEOPLE)
  expect(box(`^Kid${MAX_PEOPLE}\\b`).getAttribute('aria-checked')).toBe('false')
  expect(within(sheet()).getByTestId('audience-note').textContent).toMatch(`Up to ${MAX_PEOPLE} people`)
  expect(within(sheet()).getByRole('button', { name: `Done (${MAX_PEOPLE})` })).toBeTruthy()
})

it('typing filters locally and an older username search answer is dropped', async () => {
  const pending: Record<string, (r: AudiencePerson[]) => void> = {}
  const searchUsers = vi.fn((q: string) => new Promise<AudiencePerson[]>((res) => (pending[q] = res)))
  render(<Harness searchUsers={searchUsers} />)
  openSheet()
  const search = within(sheet()).getByRole('searchbox', { name: 'Search by username' })
  fireEvent.change(search, { target: { value: 'pi' } })
  expect(within(sheet()).getByText('Pip Rivera')).toBeTruthy()
  expect(within(sheet()).queryByText('Kit Rivera')).toBeNull()
  await waitFor(() => expect(searchUsers).toHaveBeenCalledWith('pi'))
  fireEvent.change(search, { target: { value: '@jordan' } })
  await waitFor(() => expect(searchUsers).toHaveBeenCalledWith('jordan'))
  pending['jordan']([{ id: 'u2', name: 'Jordan Lee', username: 'jordanl' }])
  await within(sheet()).findByText('Jordan Lee')
  pending['pi']([{ id: 'u1', name: 'Piper Old', username: 'piper' }, { id: 'me', name: 'Me', username: 'me' }])
  await new Promise((r) => setTimeout(r, 20))
  expect(within(sheet()).queryByText('Piper Old')).toBeNull()
  fireEvent.click(box('Jordan Lee'))
  fireEvent.change(search, { target: { value: '' } })
  // Someone found by search stays listed (ticked) once the search is cleared
  expect(box('Jordan Lee').getAttribute('aria-checked')).toBe('true')
  fireEvent.click(within(sheet()).getByRole('button', { name: 'Done (1)' }))
  expect(rowValue()).toBe('Jordan')
})

it('people who share a first name show @username', () => {
  const twins = [
    { id: 'a', name: 'Kit Rivera', username: 'kit' },
    { id: 'b', name: 'Kit Jones', username: 'kitj' },
    { id: 'c', name: 'Pip Rivera', username: 'pip' },
  ]
  expect([...pillLabels(twins).values()]).toEqual(['@kit', '@kitj', 'Pip'])
  expect(audienceLabel({ kind: 'people', people: twins })).toBe('@kit, @kitj, Pip')
  expect(audienceLabel({ kind: 'people', people: [] })).toBe('Public')
})

it('"New group" closes the sheet and starts the create flow; hidden without onCreateGroup', () => {
  const onCreateGroup = vi.fn()
  const { unmount } = render(<Harness onCreateGroup={onCreateGroup} />)
  openSheet()
  fireEvent.click(within(section('Groups')).getByRole('button', { name: 'New group' }))
  expect(onCreateGroup).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog')).toBeNull()
  unmount()
  render(<Harness />)
  openSheet()
  expect(within(sheet()).queryByText('New group')).toBeNull()
})
