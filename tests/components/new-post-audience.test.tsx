/**
 * @vitest-environment jsdom
 *
 * /post/new "Who can see this?": the row and its sheet with the page's data
 * (the family group once, from groups.kind, with member counts and avatars;
 * co-parents first, then kids; username search narrowed by
 * assignable_user_ids), and what each choice submits: a job for several
 * people sends assignees, no group, one job-assigned email per person,
 * nothing broadcast; the family is just a group. Plus the legacy draft shapes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

const mockRouter = { push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }
vi.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/post/new',
}))
vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
  default: (props: any) => <img {...props} />,
}))
vi.mock('next/dynamic', () => ({
  default: () => (props: any) => (
    <button type="button" onClick={props.onSkip}>
      Skip photo
    </button>
  ),
}))
vi.mock('@/components/ui/toast', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}))

const mockAuth = {
  user: { id: 'parent-1' },
  profile: { name: 'Test Parent', avatar_url: null, balance: 10000, email: 'parent@example.com' },
  activeUserId: 'parent-1',
  accountResolved: true,
  isConnectedAccount: false,
  updateBalance: vi.fn(),
  refreshProfile: vi.fn(),
}
vi.mock('@/components/auth-provider', () => ({ useAuth: () => mockAuth }))

const checkPostSafetyCapsAction = vi.fn()
const createPostWithRewardAction = vi.fn()
vi.mock('@/app/actions/post-actions', () => ({
  checkPostSafetyCapsAction: (...args: any[]) => checkPostSafetyCapsAction(...args),
  createPostWithRewardAction: (...args: any[]) => createPostWithRewardAction(...args),
  createPostFundingInvoiceAction: vi.fn(),
  checkPostFundingStatusAction: vi.fn(),
  createFundedAnonymousPostAction: vi.fn(),
}))
vi.mock('@/lib/storage', () => ({
  uploadImage: vi.fn(async () => ({ url: 'https://cdn/img.jpg', error: null })),
  deleteImage: vi.fn(async () => ({ success: true, error: null })),
  generateImagePath: vi.fn(() => 'posts/x.jpg'),
  isBase64Image: (s: string) => s.startsWith('data:image'),
}))
vi.mock('@/lib/geocoding', () => ({
  getCurrentLocationWithName: vi.fn(async () => null),
  getPlaceLabel: vi.fn(async () => 'Somewhere'),
}))
vi.mock('@/lib/google-maps-loader', () => ({ loadGoogleMaps: vi.fn(async () => {}) }))
vi.mock('@/components/location-editor-modal', () => ({ LocationEditorModal: () => null }))
vi.mock('@/components/create-group-dialog', () => ({
  CreateGroupDialog: (p: any) => (p.open ? <div>Create group dialog</div> : null),
}))
vi.mock('@/components/share-group-modal', () => ({ ShareGroupModal: () => null }))
vi.mock('@/components/qr-code', () => ({ default: () => null }))

// A tiny Supabase stand-in: each table/RPC answers from `db`
const db = vi.hoisted(() => ({
  tables: {} as Record<string, any[] | ((filters: any[]) => any[])>,
  rpc: {} as Record<string, (args: any) => any>,
  calls: [] as Array<{ table: string; filters: any[] }>,
  rpcCalls: [] as Array<{ name: string; args: any }>,
  rpcError: {} as Record<string, boolean>,
}))
vi.mock('@/lib/supabase', () => {
  const builder = (table: string) => {
    const filters: any[] = []
    const b: any = {}
    for (const m of ['select', 'eq', 'neq', 'in', 'ilike', 'is', 'order', 'limit', 'or', 'not', 'gt', 'lt'])
      b[m] = (...args: any[]) => {
        filters.push([m, ...args])
        return b
      }
    b.then = (res: any, rej: any) => {
      db.calls.push({ table, filters })
      const t = db.tables[table]
      const data = typeof t === 'function' ? t(filters) : t ?? []
      return Promise.resolve({ data, error: null }).then(res, rej)
    }
    return b
  }
  const client = {
    from: (t: string) => builder(t),
    rpc: async (name: string, args: any) => {
      db.rpcCalls.push({ name, args })
      if (db.rpcError[name]) return { data: null, error: { message: 'boom' } }
      return { data: db.rpc[name] ? db.rpc[name](args) : null, error: null }
    },
    auth: { getSession: async () => ({ data: { session: null } }) },
  }
  return { createBrowserSupabaseClient: () => client }
})

import NewPostPage from '@/app/post/new/page'
import { getPendingPost, watchPendingPost, __resetPendingPostStore } from '@/lib/pending-post-store'
import {
  audienceFromDraft,
  audienceRequest,
  familyForPicker,
  familyGroupPeople,
  audienceCounts,
  likePattern,
} from '@/lib/post-audience'

beforeEach(() => {
  __resetPendingPostStore()
  mockRouter.push.mockReset()
  checkPostSafetyCapsAction.mockReset().mockResolvedValue({ allowed: true })
  createPostWithRewardAction.mockReset().mockResolvedValue({ success: true })
  db.calls = []
  db.rpcCalls = []
  db.rpcError = {}
  db.tables = {
    connected_accounts: [{ connected_user_id: 'kid-1' }, { connected_user_id: 'kid-2' }],
    // The poster's groups (eq user_id), then the family group's members
    // (eq group_id, bounded): only some rows, as RLS may show a parent
    group_members: (filters: any[]) =>
      filters.some((f) => f[0] === 'eq' && f[1] === 'group_id')
        ? [
            { group_id: 'fam', user_id: 'parent-1', profile: { id: 'parent-1', name: 'Test Parent' } },
            { group_id: 'fam', user_id: 'kid-1', profile: { id: 'kid-1', name: 'Mia Smith' } },
          ]
        : [
            { group_id: 'fam', groups: { id: 'fam', name: 'Smith family', kind: 'family' } },
            { group_id: 'g1', groups: { id: 'g1', name: 'Soccer Team', kind: 'group' } },
            { group_id: 'g2', groups: { id: 'g2', name: 'Book Club', kind: 'group' } },
          ],
    profiles: [
      { id: 'adult-9', name: 'Lena Ortiz', username: 'lena_o' },
      { id: 'kid-x', name: 'Lexi Other', username: 'lexi' },
    ],
  }
  db.rpc = {
    get_my_profiles: () => [
      { id: 'parent-1', name: 'Test Parent', username: 'tp' },
      { id: 'kid-1', name: 'Mia Smith', username: 'mia' },
      { id: 'kid-2', name: 'Leo Smith', username: 'leo' },
      { id: 'coparent-1', name: 'Dana Smith', username: 'dana' },
    ],
    // Exact counts from the database; Book Club gets no answer
    get_audience_group_counts: () => [
      { group_id: 'fam', member_count: 4 },
      { group_id: 'g1', member_count: 37 },
    ],
    // The unrelated kid is filtered out, as the database would
    assignable_user_ids: ({ p_ids }: { p_ids: string[] }) => p_ids.filter((id) => id !== 'kid-x'),
  }
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) })) as any
})

const row = () => screen.getByTestId('audience-row')
const sheet = () => screen.getByRole('dialog')
const radio = (name: string) => within(sheet()).getByRole('radio', { name: new RegExp(name) })
const box = (name: string) => within(sheet()).getByRole('checkbox', { name: new RegExp(name) })

async function openDetails() {
  render(<NewPostPage />)
  fireEvent.click(screen.getByText('Skip photo'))
  fireEvent.change(await screen.findByPlaceholderText('Describe the issue...'), { target: { value: 'Rake the leaves' } })
  fireEvent.click(row())
  // Family and groups loaded
  await within(sheet()).findByText('Dana Smith')
  await within(sheet()).findByText('Soccer Team')
}

async function post() {
  fireEvent.click(screen.getByRole('button', { name: 'Post' }))
  const postId = (mockRouter.push.mock.calls[0][0] as string).split('/').pop()!
  watchPendingPost(postId)
  await waitFor(() => expect(getPendingPost(postId)?.status).toBe('success'))
  return postId
}

describe('/post/new Who can see this?', () => {
  it('one row, Public by default, no text field on the form', async () => {
    render(<NewPostPage />)
    fireEvent.click(screen.getByText('Skip photo'))
    await screen.findByPlaceholderText('Describe the issue...')
    expect(screen.getByTestId('audience-value').textContent).toBe('Public')
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('selects groups with kind; counts come exact from the database; the family shows once with its avatars', async () => {
    await openDetails()
    const groupsQuery = db.calls.find((c) => c.table === 'group_members' && c.filters.some((f) => f[0] === 'eq' && f[1] === 'user_id'))!
    expect(String(groupsQuery.filters.find((f) => f[0] === 'select')[1])).toMatch(/\bkind\b/)
    expect(db.rpcCalls).toContainEqual({ name: 'get_audience_group_counts', args: { p_group_ids: ['fam', 'g1', 'g2'] } })
    // The family's avatars: that group only, bounded; no roster-wide query
    const familyQuery = db.calls.find((c) => c.table === 'group_members' && c.filters.some((f) => f[1] === 'group_id'))!
    expect(familyQuery.filters).toContainEqual(['eq', 'group_id', 'fam'])
    expect(familyQuery.filters).toContainEqual(['eq', 'status', 'approved'])
    expect(familyQuery.filters).toContainEqual(['limit', 50])
    expect(db.calls.some((c) => c.table === 'group_members' && c.filters.some((f) => f[0] === 'in'))).toBe(false)

    expect(within(sheet()).getAllByText('Smith family')).toHaveLength(1)
    const card = within(sheet()).getByTestId('family-card')
    // The database's count, not the 2 rows readable here
    expect(card.textContent).toContain('4 people')
    const groups = within(sheet()).getByRole('region', { name: 'Groups' })
    expect(within(groups).queryByText('Smith family')).toBeNull()
    expect(within(groups).getByText('37 people')).toBeTruthy()
    // No answer for Book Club: no count rather than a wrong one
    expect(within(groups).getByRole('radio', { name: /Book Club/ }).textContent).not.toMatch(/\d|people|person/)
  })

  it('when the counts call fails, no group shows a count', async () => {
    db.rpcError = { get_audience_group_counts: true }
    await openDetails()
    expect(within(sheet()).getByTestId('family-card').textContent).not.toMatch(/\d|people|person/)
    expect(within(within(sheet()).getByRole('region', { name: 'Groups' })).queryByText(/people|person/)).toBeNull()
  })

  it('lists co-parents, then kids, never the poster; "New group" opens the create dialog', async () => {
    await openDetails()
    const people = within(within(sheet()).getByRole('region', { name: 'People' }))
      .getAllByRole('checkbox')
      .map((o) => o.textContent || '')
    expect(people[0]).toContain('Dana Smith')
    expect(people[1]).toContain('Mia Smith')
    expect(people[2]).toContain('Leo Smith')
    expect(people.join()).not.toContain('Test Parent')
    fireEvent.click(within(sheet()).getByRole('button', { name: 'New group' }))
    expect(screen.getByText('Create group dialog')).toBeTruthy()
  })

  it('username search only offers people the database allows', async () => {
    await openDetails()
    fireEvent.change(within(sheet()).getByRole('searchbox', { name: 'Search by username' }), { target: { value: 'le' } })
    await within(sheet()).findByText('Lena Ortiz')
    expect(within(sheet()).queryByText('Lexi Other')).toBeNull()
    const search = db.calls.find((c) => c.table === 'profiles')!
    expect(search.filters).toContainEqual(['ilike', 'username', '%le%'])
  })

  it('a job for two people sends their ids as assignees, emails each, and is not broadcast', async () => {
    await openDetails()
    fireEvent.click(box('Mia Smith'))
    fireEvent.click(box('Dana Smith'))
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Done (2)' }))
    expect(screen.getByTestId('audience-value').textContent).toBe('Mia, Dana')
    const postId = await post()

    expect(createPostWithRewardAction).toHaveBeenCalledWith(
      expect.objectContaining({ postId, userId: 'parent-1', groupId: null, assignees: ['kid-1', 'coparent-1'] }),
    )
    expect(createPostWithRewardAction.mock.calls[0][0]).not.toHaveProperty('assignedTo')
    const urls = (global.fetch as any).mock.calls.map((c: any[]) => c[0])
    const emails = (global.fetch as any).mock.calls.filter((c: any[]) => c[0] === '/api/email/job-assigned')
    expect(emails.map((c: any[]) => JSON.parse(c[1].body).assignedToUserId)).toEqual(['kid-1', 'coparent-1'])
    expect(urls).not.toContain('/api/nostr/publish-post')
    expect(urls).not.toContain('/api/sphinx/publish-post')
  })

  it('a group job sends the group and no assignees', async () => {
    await openDetails()
    fireEvent.click(radio('Soccer Team'))
    expect(screen.getByTestId('audience-value').textContent).toBe('Soccer Team')
    await post()
    expect(createPostWithRewardAction).toHaveBeenCalledWith(expect.objectContaining({ groupId: 'g1', assignees: [] }))
    expect((global.fetch as any).mock.calls.map((c: any[]) => c[0])).not.toContain('/api/email/job-assigned')
  })

  it('the family is just a group in the request', async () => {
    await openDetails()
    fireEvent.click(radio('Smith family'))
    expect(screen.getByTestId('audience-value').textContent).toBe('Smith family')
    await post()
    expect(createPostWithRewardAction).toHaveBeenCalledWith(expect.objectContaining({ groupId: 'fam', assignees: [] }))
  })
})

describe('lib/post-audience', () => {
  it('maps an audience to the request', () => {
    expect(audienceRequest({ kind: 'public' })).toEqual({ groupId: null, assignees: [] })
    expect(audienceRequest({ kind: 'group', group: { id: 'g', name: 'G' } })).toEqual({ groupId: 'g', assignees: [] })
    expect(audienceRequest({ kind: 'group', group: { id: 'f', name: 'F', kind: 'family', memberCount: 4 } })).toEqual({
      groupId: 'f',
      assignees: [],
    })
    expect(audienceRequest({ kind: 'people', people: [{ id: 'a' }, { id: 'b' }] })).toEqual({ groupId: null, assignees: ['a', 'b'] })
  })

  it('reads drafts saved before multi-assign', () => {
    const base = { description: 'x', reward: 1, image: null, location: null }
    const person = { id: 'k', name: 'Mia', username: 'mia' }
    expect(audienceFromDraft({ ...base, selectedGroupId: null, assignedTo: 'k', assignedToProfile: person }).audience).toEqual({
      kind: 'people',
      people: [person],
    })
    expect(audienceFromDraft({ ...base, selectedGroupId: 'g1', assignedTo: null, assignedToProfile: null })).toEqual({
      audience: { kind: 'public' },
      groupId: 'g1',
    })
    const audience = { kind: 'people' as const, people: [person] }
    expect(audienceFromDraft({ ...base, audience }).audience).toBe(audience)
    expect(audienceFromDraft(null).audience).toEqual({ kind: 'public' })
  })

  it('family: co-parents first, no self, no deleted accounts', () => {
    const fam = familyForPicker(
      [
        { id: 'me', name: 'Me' },
        { id: 'k1', name: 'Kid' },
        { id: 'k2', name: 'Gone', status: 'deleted' },
        { id: 'cp', name: 'Co' },
      ],
      ['k1', 'k2'],
      'me',
    )
    expect(fam.map((p) => [p.id, p.role])).toEqual([
      ['cp', 'parent'],
      ['k1', 'kid'],
    ])
  })

  it('reads the database counts and lists the family group\'s people', () => {
    expect(Object.fromEntries(audienceCounts([
      { group_id: 'f', member_count: '4' },
      { group_id: 'g', member_count: 0 },
      { group_id: 'x', member_count: null },
    ]))).toEqual({ f: 4, g: 0 })
    const rows = [
      { group_id: 'f', user_id: 'a', profile: { name: 'Alex Rivera', username: 'alexr' } },
      { group_id: 'f', user_id: 'b', profile: null },
      { group_id: 'f', user_id: 'b', profile: null },
      { group_id: 'g', user_id: 'a' },
    ]
    expect(familyGroupPeople(rows, 'f')).toEqual([
      { id: 'a', name: 'Alex Rivera', username: 'alexr', avatar_url: null },
      { id: 'b', name: null, username: null, avatar_url: null },
    ])
  })

  it('escapes LIKE wildcards', () => {
    expect(likePattern('a_b%')).toBe('%a\\_b\\%%')
  })
})
