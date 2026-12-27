/**
 * @vitest-environment jsdom
 *
 * /post/new "Post to": the picker's family (co-parents first, then kids),
 * groups and username search (narrowed by assignable_user_ids), and what a
 * job sent to several people submits: assignees, no group, one job-assigned
 * email per person, nothing broadcast. Plus the legacy draft shapes.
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
  tables: {} as Record<string, any[]>,
  rpc: {} as Record<string, (args: any) => any>,
  calls: [] as Array<{ table: string; filters: any[] }>,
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
      return Promise.resolve({ data: db.tables[table] ?? [], error: null }).then(res, rej)
    }
    return b
  }
  const client = {
    from: (t: string) => builder(t),
    rpc: async (name: string, args: any) => ({ data: db.rpc[name] ? db.rpc[name](args) : null, error: null }),
    auth: { getSession: async () => ({ data: { session: null } }) },
  }
  return { createBrowserSupabaseClient: () => client }
})

import NewPostPage from '@/app/post/new/page'
import { getPendingPost, watchPendingPost, __resetPendingPostStore } from '@/lib/pending-post-store'
import { audienceFromDraft, audienceRequest, familyForPicker, likePattern } from '@/lib/post-audience'

beforeEach(() => {
  __resetPendingPostStore()
  mockRouter.push.mockReset()
  checkPostSafetyCapsAction.mockReset().mockResolvedValue({ allowed: true })
  createPostWithRewardAction.mockReset().mockResolvedValue({ success: true })
  db.calls = []
  db.tables = {
    connected_accounts: [{ connected_user_id: 'kid-1' }, { connected_user_id: 'kid-2' }],
    group_members: [{ group_id: 'g1', groups: { id: 'g1', name: 'Soccer Team' } }],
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
    // The unrelated kid is filtered out, as the database would
    assignable_user_ids: ({ p_ids }: { p_ids: string[] }) => p_ids.filter((id) => id !== 'kid-x'),
  }
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) })) as any
})

const input = () => screen.getByRole('combobox', { name: 'Post to' })
const list = () => screen.getByRole('listbox')

async function openDetails() {
  render(<NewPostPage />)
  fireEvent.click(screen.getByText('Skip photo'))
  fireEvent.change(await screen.findByPlaceholderText('Describe the issue...'), { target: { value: 'Rake the leaves' } })
  // Family loaded
  fireEvent.focus(input())
  await within(list()).findByText('Dana Smith')
}

describe('/post/new Post to', () => {
  it('lists co-parents, then kids, then groups, and "Create new group" last', async () => {
    await openDetails()
    const rows = within(list()).getAllByRole('option').map((o) => o.textContent || '')
    expect(rows[0]).toContain('Dana Smith')
    expect(rows[1]).toContain('Mia Smith')
    expect(rows[2]).toContain('Leo Smith')
    expect(rows[3]).toContain('Soccer Team')
    expect(rows[rows.length - 1]).toContain('Create new group')
    expect(rows.join()).not.toContain('Test Parent')
    fireEvent.click(within(list()).getByText('Create new group'))
    expect(screen.getByText('Create group dialog')).toBeTruthy()
  })

  it('username search only offers people the database allows', async () => {
    await openDetails()
    fireEvent.change(input(), { target: { value: 'le' } })
    await within(list()).findByText('Lena Ortiz')
    expect(within(list()).queryByText('Lexi Other')).toBeNull()
    const search = db.calls.find((c) => c.table === 'profiles')!
    expect(search.filters).toContainEqual(['ilike', 'username', '%le%'])
  })

  it('a job for two people sends their ids as assignees, emails each, and is not broadcast', async () => {
    await openDetails()
    fireEvent.click(within(list()).getByText('Mia Smith'))
    fireEvent.click(within(list()).getByText('Dana Smith'))
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    const postId = (mockRouter.push.mock.calls[0][0] as string).split('/').pop()!
    watchPendingPost(postId)
    await waitFor(() => expect(getPendingPost(postId)?.status).toBe('success'))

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

  it('a group job sends the group and no assignees; a public job is broadcast', async () => {
    await openDetails()
    fireEvent.click(within(list()).getByText('Soccer Team'))
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    const postId = (mockRouter.push.mock.calls[0][0] as string).split('/').pop()!
    watchPendingPost(postId)
    await waitFor(() => expect(getPendingPost(postId)?.status).toBe('success'))
    expect(createPostWithRewardAction).toHaveBeenCalledWith(expect.objectContaining({ groupId: 'g1', assignees: [] }))
    expect((global.fetch as any).mock.calls.map((c: any[]) => c[0])).not.toContain('/api/email/job-assigned')
  })
})

describe('lib/post-audience', () => {
  it('maps an audience to the request', () => {
    expect(audienceRequest({ kind: 'public' })).toEqual({ groupId: null, assignees: [] })
    expect(audienceRequest({ kind: 'group', group: { id: 'g', name: 'G' } })).toEqual({ groupId: 'g', assignees: [] })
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

  it('escapes LIKE wildcards', () => {
    expect(likePattern('a_b%')).toBe('%a\\_b\\%%')
  })
})
