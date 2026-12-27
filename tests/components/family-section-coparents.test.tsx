/**
 * @vitest-environment jsdom
 *
 * The Family card shows the family's other parents (co-parents) in your own
 * view: after your kids, before your quick contacts, with their balance, and
 * with no kid-only actions.
 */
import React from 'react'
import { it, expect, vi, beforeEach } from 'vitest'
import { render, screen, act, fireEvent } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('next/image', () => ({ default: () => null }))
vi.mock('@/components/send-sats-sheet', () => ({ openSendSats: vi.fn() }))
const sheet = vi.hoisted(() => ({ props: null as any }))
vi.mock('@/components/favorite-person-sheet', () => ({
  FavoritePersonSheet: (props: any) => {
    sheet.props = props
    return null
  },
}))
const db = vi.hoisted(() => ({
  favorites: [] as any[],
  myProfiles: [] as any[],
  publicProfiles: [] as any[],
  rpcCalls: [] as any[],
  profileSelects: [] as string[],
}))
vi.mock('@/lib/supabase', () => {
  const client = {
    rpc: async (name: string, args: any) => {
      db.rpcCalls.push({ name, args })
      return { data: db.myProfiles.filter((p) => !args?.p_ids || args.p_ids.includes(p.id)), error: null }
    },
    from: (table: string) => ({
      select: (cols: string) => {
        if (table === 'profiles') db.profileSelects.push(cols)
        return {
          eq: async () => ({ data: table === 'family_members' ? db.favorites : [], error: null }),
          in: async (_c: string, ids: string[]) => ({
            data: db.publicProfiles.filter((p) => ids.includes(p.id)),
            error: null,
          }),
        }
      },
    }),
  }
  return { createBrowserSupabaseClient: () => client }
})
const auth = vi.hoisted(() => ({ value: {} as any }))
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth.value }))

import { FamilySection } from '@/components/family-section'
import { PUBLIC_PROFILE_COLUMNS } from '@/lib/my-profiles'

const person = (id: string, name: string, balance = 0) => ({ id, name, username: id, avatar_url: null, balance })
let roles: any[] = []
let kidView: any[] = []

beforeEach(() => {
  sheet.props = null
  db.favorites = []
  db.myProfiles = []
  db.publicProfiles = []
  db.rpcCalls = []
  db.profileSelects = []
  roles = [
    { id: 'me', role: 'parent' },
    { id: 'cp', role: 'parent' },
    { id: 'k1', role: 'kid' },
  ]
  kidView = []
  auth.value = {
    user: { id: 'me' },
    activeUserId: null,
    isConnectedAccount: false,
    connectedAccounts: [person('k1', 'Kid One', 500)],
    fetchConnectedAccounts: vi.fn(async () => {}),
  }
  global.fetch = vi.fn(async (url: any) => ({
    ok: true,
    json: async () => ({ family: { members: String(url).includes('only=roles') ? roles : kidView } }),
  })) as any
})
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
const tileNames = () => screen.getAllByRole('button').map((b) => b.textContent)

it('shows a co-parent with their balance, first, before the kids and the quick contacts', async () => {
  db.myProfiles = [person('me', 'Me Myself', 1), person('cp', 'Pat Parent', 2500)]
  db.favorites = [{ member_id: 'f1', profiles: { id: 'f1', username: 'f1', name: 'Fran Friend', avatar_url: null } }]
  render(<FamilySection onAddAccount={vi.fn()} />)
  await settle()
  expect(tileNames()).toEqual(['Pat2k', 'Kid500', 'Fran', 'Add'])
  // Balance came through get_my_profiles, only for the other parents
  expect(db.rpcCalls).toEqual([{ name: 'get_my_profiles', args: { p_ids: ['cp'] } }])
  // Nothing private was read from the table
  expect(db.profileSelects).toEqual([])
})

it('a co-parent who is also a quick contact appears once, with their balance', async () => {
  db.myProfiles = [person('cp', 'Pat Parent', 300)]
  db.favorites = [{ member_id: 'cp', profiles: { id: 'cp', username: 'cp', name: 'Pat Parent', avatar_url: null } }]
  render(<FamilySection onAddAccount={vi.fn()} />)
  await settle()
  expect(tileNames()).toEqual(['Pat300', 'Kid500', 'Add'])
})

it('a co-parent tile opens send sats only: no switch, no remove', async () => {
  db.myProfiles = [person('cp', 'Pat Parent', 300)]
  db.favorites = [{ member_id: 'cp', profiles: { id: 'cp', username: 'cp', name: 'Pat Parent', avatar_url: null } }]
  // Even when linked as an account too
  auth.value.connectedAccounts = [person('k1', 'Kid One', 500), person('cp', 'Pat Parent', 300)]
  render(<FamilySection onAddAccount={vi.fn()} />)
  await settle()
  fireEvent.click(screen.getByText('Pat'))
  expect(sheet.props.person).toMatchObject({ id: 'cp', balance: 300 })
  expect(sheet.props.canSwitch).toBe(false)
  expect(sheet.props.canRemove).toBe(false)
  // A kid's tile still offers the switch
  fireEvent.click(screen.getByText('Kid'))
  expect(sheet.props.person).toMatchObject({ id: 'k1' })
  expect(sheet.props.canSwitch).toBe(true)
})

it('a parent get_my_profiles does not return shows public fields, no balance', async () => {
  db.publicProfiles = [{ id: 'cp', name: 'Pat Parent', username: 'cp', avatar_url: null }]
  render(<FamilySection onAddAccount={vi.fn()} />)
  await settle()
  expect(tileNames()).toEqual(['Pat', 'Kid500', 'Add'])
  expect(db.profileSelects).toEqual([PUBLIC_PROFILE_COLUMNS])
})

it('viewing as a kid is unchanged: the kid family only, no co-parent lookups', async () => {
  auth.value = { ...auth.value, activeUserId: 'k1', isConnectedAccount: true }
  kidView = [
    { id: 'k1', name: 'Kid One', role: 'kid', isYou: true, balance: 500 },
    { id: 'me', name: 'Me Myself', role: 'parent' },
    { id: 'cp', name: 'Pat Parent', role: 'parent' },
    { id: 'k2', name: 'Sib Ling', role: 'kid', balance: 40 },
  ]
  db.myProfiles = [person('cp', 'Pat Parent', 300)]
  render(<FamilySection onAddAccount={vi.fn()} />)
  await settle()
  expect(tileNames()).toEqual(['Me', 'Pat', 'Sib40'])
  expect(db.rpcCalls).toEqual([])
  expect((global.fetch as any).mock.calls.map((c: any[]) => String(c[0]))).toEqual(['/api/family?as=k1'])
})
