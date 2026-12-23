/**
 * @vitest-environment jsdom
 *
 * Pet setup opened from the QR code on the pet's screen (/pet/CODE): the
 * code is filled in, the parent says who the pet is for, and the pet pairs
 * to that account without anyone typing the code.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'

const auth = vi.hoisted(() => ({
  current: {
    user: { id: 'parent-1' },
    activeUserId: null as string | null,
    accountResolved: true,
    connectedAccounts: [] as any[],
    fetchConnectedAccounts: () => Promise.resolve(),
  },
}))
const push = vi.hoisted(() => vi.fn())
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth.current }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: vi.fn() }) }))
vi.mock('@/components/ui/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
vi.mock('@/app/actions/lightning-actions', () => ({ createDepositInvoice: vi.fn(), checkDepositStatus: vi.fn() }))
vi.mock('@/app/actions/post-actions', () => ({ checkPostSafetyCapsAction: vi.fn(), createPostWithRewardAction: vi.fn() }))

import { PetSetupSheet } from '@/components/pet-setup-sheet'

let calls: Array<{ url: string; body: any }>
function mockFetch(responses: Record<string, { status?: number; body: any }>) {
  calls = []
  global.fetch = vi.fn(async (url: any, init?: any) => {
    const u = String(url)
    calls.push({ url: u, body: init?.body ? JSON.parse(init.body) : null })
    const key = Object.keys(responses).find((k) => u.includes(k))
    const r = key ? responses[key] : { body: {} }
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.body } as any
  }) as any
}

// What the sheet asked for, leaving out the family lookup and the "setting
// up" heartbeat to the pet (tested on their own)
const actions = () => calls.filter((c) => !c.url.startsWith('/api/family') && c.url !== '/api/device/scanned')

beforeEach(() => {
  localStorage.clear()
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as any
  push.mockReset()
  auth.current.activeUserId = null
  auth.current.connectedAccounts = []
})

const clickButton = (name: RegExp | string) => fireEvent.click(screen.getByRole('button', { name }))

async function nameAndHatch(name: string) {
  clickButton('Continue') // choose: keep the cat
  fireEvent.change(await screen.findByLabelText('Pet name'), { target: { value: name } })
  clickButton(`Hatch ${name}`)
}

describe('PetSetupSheet from the pet QR code', () => {
  it('makes a new kid by first name and pairs the pet to them', async () => {
    mockFetch({
      '/api/child-account': { body: { profile: { id: 'kid-9', name: 'Brynn' } } },
      '/api/device/register': { body: { success: true, message: 'ok' } },
    })
    const onPaired = vi.fn()
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="ab12cd" onPaired={onPaired} />)

    expect(screen.getByText("Who's this pet for?")).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('radio', { name: /My kid/ }))
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText("Your kid's first name"), { target: { value: 'Brynn' } })
    clickButton('Continue')
    await nameAndHatch('Mochi')

    await screen.findByText('Mochi hatched!')
    expect(actions().map((c) => c.url)).toEqual(['/api/child-account', '/api/device/register'])
    expect(calls.find((c) => c.url.includes('register'))?.body).toMatchObject({ deviceCode: 'AB12CD', petName: 'Mochi', petType: 'cat', targetUserId: 'kid-9' })
    expect(onPaired).toHaveBeenCalled()

    clickButton(/Give Brynn a job/)
    expect(await screen.findByText("Create Brynn's first job")).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Make your bed' })).toBeInTheDocument()
  })

  it('pairs to a kid already in the family without making another', async () => {
    auth.current.connectedAccounts = [{ id: 'kid-2', name: 'Marlowe Murray', username: 'marlowe' }]
    mockFetch({ '/api/device/register': { body: { success: true } } })
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)

    fireEvent.click(await screen.findByRole('radio', { name: /Marlowe/ }))
    clickButton('Continue')
    await nameAndHatch('Pip')

    await screen.findByText('Pip hatched!')
    // (plus a look at whether Marlowe has a pet already)
    expect(actions().map((c) => c.url).filter((u) => !u.startsWith('/api/device/list'))).toEqual(['/api/device/register'])
    expect(calls.find((c) => c.url.includes('register'))?.body.targetUserId).toBe('kid-2')
  })

  it('"Me" pairs to the parent and closes', async () => {
    mockFetch({ '/api/device/register': { body: { success: true } } })
    const onOpenChange = vi.fn()
    render(<PetSetupSheet open onOpenChange={onOpenChange} pairCode="AB12CD" onPaired={vi.fn()} />)

    // Never a parent by default: with no kids, "My kid" starts picked
    await waitFor(() => expect(screen.getByRole('radio', { name: /My kid/ })).toHaveAttribute('aria-checked', 'true'))
    fireEvent.click(screen.getByRole('radio', { name: /^Me/ }))
    clickButton('Continue')
    await nameAndHatch('Rex')

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(calls.find((c) => c.url.includes('register'))?.body.targetUserId).toBe('parent-1')
  })

  it('viewing as a kid skips the question and pairs to that kid', async () => {
    auth.current.activeUserId = 'kid-3'
    mockFetch({ '/api/device/register': { body: { success: true } } })
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)

    expect(screen.queryByText("Who's this pet for?")).toBeNull()
    await nameAndHatch('Bo')
    await waitFor(() => expect(actions().length).toBe(1))
    expect(actions()[0].body.targetUserId).toBe('kid-3')
  })

  it('starts on the kid the parent was viewing', async () => {
    mockFetch({ '/api/device/register': { body: { success: true, message: 'ok' } } })
    ;(auth.current as any).profile = { id: 'parent-1', avatar_url: '/me.png' }
    auth.current.connectedAccounts = [
      { id: 'kid-1', name: 'Kittle', avatar_url: '/kittle.png' },
      { id: 'kid-2', name: 'Marlowe', avatar_url: '/marlowe.png' },
    ]
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="ab12cd" forUserId="kid-2" onPaired={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('radio', { name: /Marlowe/ })).toHaveAttribute('aria-checked', 'true'))
    expect(screen.getByRole('radio', { name: /^Me/ })).toHaveAttribute('aria-checked', 'false')
    clickButton('Continue')
    await nameAndHatch('Pip')
    await waitFor(() => expect(calls.at(-1)?.body.targetUserId).toBe('kid-2'))
    delete (auth.current as any).profile
  })

  it('rocks the egg until the pet checks in after pairing, then hatches', async () => {
    auth.current.connectedAccounts = [{ id: 'kid-2', name: 'Marlowe' }]
    const pairedAt = '2026-12-20T10:00:00.000Z'
    let lastSeen = pairedAt
    mockFetch({
      '/api/device/register': { body: { success: true, deviceId: 'dev-1', pairedAt } },
    })
    const base = global.fetch as any
    global.fetch = vi.fn(async (url: any, init?: any) => {
      if (String(url).includes('/api/device/list')) {
        return { ok: true, status: 200, json: async () => ({ devices: [{ id: 'dev-1', last_seen_at: lastSeen }] }) } as any
      }
      return base(url, init)
    }) as any
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    fireEvent.click(await screen.findByRole('radio', { name: /Marlowe/ }))
    clickButton('Continue')
    await nameAndHatch('Pip')
    await screen.findByText(/Pip is hatching on Marlowe's pet/)
    expect(screen.getByText((_, el) => el?.tagName === 'H2' && el.textContent === 'Hatching...')).toBeInTheDocument()
    lastSeen = '2026-12-20T10:00:07.000Z'  // the pet checked in: its hatch starts
    await new Promise((r) => setTimeout(r, 3500))
    expect(screen.getByText((_, el) => el?.tagName === 'H2' && el.textContent === 'Hatching...')).toBeInTheDocument()
    lastSeen = '2026-12-20T10:00:13.000Z'  // checked in again once the hatch played
    await screen.findByText('Pip hatched!', undefined, { timeout: 5000 })
  }, 15000)

  it('goes straight to the egg on Hatch, with no job buttons until it has hatched', async () => {
    auth.current.connectedAccounts = [{ id: 'kid-2', name: 'Charlotte' }]
    let answer: (v: any) => void = () => {}
    mockFetch({})
    const base = global.fetch as any
    global.fetch = vi.fn((url: any, init?: any) => {
      if (String(url).includes('/api/device/register')) return new Promise((r) => { answer = r }) as any
      return base(url, init)
    }) as any
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    fireEvent.click(await screen.findByRole('radio', { name: /Charlotte/ }))
    clickButton('Continue')
    await nameAndHatch('Mooshoo')
    // The pairing hasn't answered yet, and the egg is already showing
    await screen.findByText(/Mooshoo is hatching on Charlotte's pet/)
    expect(screen.queryByLabelText('Pet name')).toBeNull()
    expect(screen.queryByRole('button', { name: /Give Charlotte a job/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull()
    answer({ ok: true, status: 200, json: async () => ({ success: true }) })
    // No device id to watch: counts as hatched, and the buttons appear
    await screen.findByText('Mooshoo hatched!')
    expect(screen.getByRole('button', { name: /Give Charlotte a job/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull()  // the X closes the sheet
  })

  it('goes back to the name step when the hatch fails', async () => {
    auth.current.connectedAccounts = [{ id: 'kid-2', name: 'Charlotte' }]
    mockFetch({ '/api/device/register': { status: 500, body: { success: false, error: 'Boom' } } })
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    fireEvent.click(await screen.findByRole('radio', { name: /Charlotte/ }))
    clickButton('Continue')
    await nameAndHatch('Mooshoo')
    expect(await screen.findByLabelText('Pet name')).toHaveValue('Mooshoo')
    expect(screen.queryByText(/is hatching on/)).toBeNull()
  })

  it('puts kids first and parents at the bottom; with two kids and no pets, nobody is picked for them', async () => {
    auth.current.connectedAccounts = [
      { id: 'annie', name: 'Annie' },
      { id: 'kid-b', name: 'Brynn' },
      { id: 'kid-c', name: 'Charlotte' },
    ]
    mockFetch({ '/api/family': { body: { family: { members: [{ id: 'annie', role: 'parent' }, { id: 'kid-b', role: 'kid' }, { id: 'kid-c', role: 'kid' }] } } } })
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByRole('radio').map((r) => r.textContent?.trim())).toEqual(['Brynn', 'Charlotte', 'Another kid', 'Me', 'Annie']))
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.getAllByRole('radio').filter((r) => r.getAttribute('aria-checked') === 'true')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    fireEvent.click(screen.getByRole('radio', { name: /Charlotte/ }))
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()
    // They have kids here: no "ask the other parent" line
    expect(screen.queryByText(/already on Ganamos with another parent/)).toBeNull()
  })

  it("waits for the family before showing the list, and a tap isn't undone", async () => {
    auth.current.connectedAccounts = [
      { id: 'annie', name: 'Annie' },
      { id: 'kid-b', name: 'Brynn' },
      { id: 'kid-m', name: 'Marlowe' },
    ]
    let answer: (v: any) => void = () => {}
    global.fetch = vi.fn((url: any) => {
      if (String(url).includes('/api/family')) {
        return new Promise((r) => { answer = r }) as any
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) }) as any
    }) as any
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    expect(screen.queryByRole('radio')).toBeNull()  // loading, nothing to tap yet
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()  // and no skipping past it
    answer({ ok: true, status: 200, json: async () => ({ family: { members: [{ id: 'annie', role: 'parent' }] } }) })
    await screen.findByRole('radio', { name: /Brynn/ })
    fireEvent.click(screen.getByRole('radio', { name: /Marlowe/ }))
    // The accounts list refreshing doesn't move the pick back
    auth.current.connectedAccounts = [...auth.current.connectedAccounts]
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.getByRole('radio', { name: /Marlowe/ })).toHaveAttribute('aria-checked', 'true')
  })

  it('goes on to hatching when the reply is lost but the pet was paired', async () => {
    auth.current.connectedAccounts = [{ id: 'kid-2', name: 'Brynn' }]
    const now = new Date().toISOString()
    calls = []
    global.fetch = vi.fn(async (url: any, init?: any) => {
      const u = String(url)
      calls.push({ url: u, body: init?.body ? JSON.parse(init.body) : null })
      if (u.includes('/api/device/register')) throw new TypeError('Load failed')
      if (u.includes('/api/device/list')) {
        return { ok: true, status: 200, json: async () => ({ devices: [{ id: 'dev-7', pet_name: 'Skippy', status: 'paired', created_at: now, last_seen_at: now, pairing_code: 'USED-ABC' }] }) } as any
      }
      return { ok: true, status: 200, json: async () => ({}) } as any
    }) as any
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="MQU5DN" onPaired={vi.fn()} />)
    fireEvent.click(await screen.findByRole('radio', { name: /Brynn/ }))
    clickButton('Continue')
    await nameAndHatch('Skippy')
    await screen.findByText(/Skippy is hatching on Brynn's pet/)
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByLabelText('Pet name')).toBeNull()
    expect(calls.some((c) => c.url.includes('/api/device/list?activeUserId=kid-2'))).toBe(true)
  })

  it('still says it failed when the reply is lost and no new pet is there', async () => {
    auth.current.connectedAccounts = [{ id: 'kid-2', name: 'Brynn' }]
    const old = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    global.fetch = vi.fn(async (url: any) => {
      const u = String(url)
      if (u.includes('/api/device/register')) throw new TypeError('Load failed')
      if (u.includes('/api/device/list')) {
        // A pet of the same name from before: not this tap's
        return { ok: true, status: 200, json: async () => ({ devices: [{ id: 'dev-1', pet_name: 'Skippy', status: 'paired', created_at: old, pairing_code: 'USED-OLD' }, { id: 'dev-2', pet_name: 'Skippy', status: 'paired', created_at: new Date().toISOString(), pairing_code: 'ZZ99ZZ' }] }) } as any
      }
      return { ok: true, status: 200, json: async () => ({}) } as any
    }) as any
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="MQU5DN" onPaired={vi.fn()} />)
    fireEvent.click(await screen.findByRole('radio', { name: /Brynn/ }))
    clickButton('Continue')
    await nameAndHatch('Skippy')
    expect(await screen.findByLabelText('Pet name')).toBeInTheDocument()
  })

  it('recognises the pet by its linked code too', async () => {
    auth.current.connectedAccounts = [{ id: 'kid-2', name: 'Brynn' }]
    const earlier = new Date(Date.now() - 5 * 60 * 1000).toISOString()
    global.fetch = vi.fn(async (url: any) => {
      const u = String(url)
      if (u.includes('/api/device/register')) throw new TypeError('Load failed')
      if (u.includes('/api/device/list')) {
        return { ok: true, status: 200, json: async () => ({ devices: [{ id: 'dev-8', pet_name: 'Skippy', status: 'paired', created_at: earlier, pairing_code: 'LINK-da1d585faf98f39b955f70ae5c7c999086de7e667c6168edb031dfdab76185b9' }] }) } as any
      }
      return { ok: true, status: 200, json: async () => ({}) } as any
    }) as any
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="MQU5DN" onPaired={vi.fn()} />)
    fireEvent.click(await screen.findByRole('radio', { name: /Brynn/ }))
    clickButton('Continue')
    await nameAndHatch('Skippy')
    await screen.findByText(/Skippy is hatching on Brynn's pet/)
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByLabelText('Pet name')).toBeNull()
  })

  it("with no kids listed, asks whether the kid is already on another parent's account, and keeps My kid usable", async () => {
    mockFetch({})
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    expect(await screen.findByText('Kid already on Ganamos? Ask the other parent for a family invite.')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('radio', { name: /My kid/ })).toHaveAttribute('aria-checked', 'true'))
    fireEvent.change(screen.getByLabelText("Your kid's first name"), { target: { value: 'Ava' } })
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()
  })
})

describe('PetSetupSheet: kids who already have a pet', () => {
  /** /api/device/list answers per kid; register answers with `register` */
  type Reply = { status?: number; body: any }
  function petsFetch(pets: Record<string, any>, register: Reply | ((body: any) => Reply | Promise<Reply>)) {
    calls = []
    global.fetch = vi.fn(async (url: any, init?: any) => {
      const u = String(url)
      const body = init?.body ? JSON.parse(init.body) : null
      calls.push({ url: u, body })
      if (u.includes('/api/device/list')) {
        const id = new URL(u, 'http://x').searchParams.get('activeUserId') || ''
        return { ok: true, status: 200, json: async () => ({ success: true, devices: pets[id] ? [pets[id]] : [] }) } as any
      }
      if (u.includes('/api/device/register')) {
        const r = typeof register === 'function' ? await register(body) : register
        return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.body } as any
      }
      return { ok: true, status: 200, json: async () => ({}) } as any
    }) as any
  }
  const recent = () => new Date(Date.now() - 60 * 1000).toISOString()

  it("shows each kid's pet and starts on the kid without one", async () => {
    auth.current.connectedAccounts = [
      { id: 'kid-a', name: 'Ava' },
      { id: 'kid-b', name: 'Ben' },
    ]
    petsFetch({ 'kid-a': { id: 'dev-1', pet_name: 'Skippy', last_seen_at: recent() } }, { body: { success: true } })
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    expect(await screen.findByText('Has Skippy')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('radio', { name: /Ben/ })).toHaveAttribute('aria-checked', 'true'))
    expect(screen.getByRole('radio', { name: /Ava/ })).toHaveAttribute('aria-checked', 'false')
    // Only asked about this family's own kids
    expect(calls.filter((c) => c.url.startsWith('/api/device/list')).map((c) => c.url).sort()).toEqual([
      '/api/device/list?activeUserId=kid-a',
      '/api/device/list?activeUserId=kid-b',
    ])
  })

  it('names the kid when replacing, without flashing the egg, and Cancel goes back to who it is for', async () => {
    auth.current.connectedAccounts = [{ id: 'kid-a', name: 'Ava Murray' }]
    let answer: () => void = () => {}
    petsFetch(
      { 'kid-a': { id: 'dev-1', pet_name: 'Skippy', last_seen_at: recent() } },
      () =>
        new Promise<Reply>((r) => {
          answer = () => r({ status: 409, body: { success: false, code: 'HAS_PET', existingPetName: 'Skippy', existingPetType: 'rabbit', existingLastSeenAt: recent() } })
        }),
    )
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    await screen.findByText('Has Skippy')
    fireEvent.click(screen.getByRole('radio', { name: /Ava/ }))
    clickButton('Continue')
    await nameAndHatch('Biscuit')
    // While it's asking, no egg: Ava already has a pet, so this may need a question first
    await waitFor(() => expect(calls.some((c) => c.url.includes('register'))).toBe(true))
    expect(screen.queryByText(/is hatching on/)).toBeNull()
    answer()
    expect(await screen.findByText('Ava already has Skippy')).toBeInTheDocument()
    expect(screen.getByText('Replace it with Biscuit?')).toBeInTheDocument()
    expect(screen.queryByText(/is hatching on/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Replace with Biscuit' })).toBeInTheDocument()
    clickButton('Cancel')
    expect(await screen.findByText("Who's this pet for?")).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Ava already has Skippy')).toBeNull())
  })

  it('replaces when confirmed', async () => {
    auth.current.connectedAccounts = [{ id: 'kid-a', name: 'Ava' }]
    petsFetch({ 'kid-a': { id: 'dev-1', pet_name: 'Skippy', last_seen_at: recent() } }, (body) =>
      body.replace
        ? { body: { success: true } }
        : { status: 409, body: { success: false, code: 'HAS_PET', existingPetName: 'Skippy', existingLastSeenAt: recent() } },
    )
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    await screen.findByText('Has Skippy')
    fireEvent.click(screen.getByRole('radio', { name: /Ava/ }))
    clickButton('Continue')
    await nameAndHatch('Biscuit')
    fireEvent.click(await screen.findByRole('button', { name: 'Replace with Biscuit' }))
    await screen.findByText('Biscuit hatched!')
    expect(calls.filter((c) => c.url.includes('register')).at(-1)?.body).toMatchObject({ replace: true, petName: 'Biscuit', targetUserId: 'kid-a' })
  })

  it("offers to set a pet that went quiet up again, keeping its name and animal", async () => {
    auth.current.connectedAccounts = [{ id: 'kid-a', name: 'Ava' }]
    const quiet = '2026-12-03T18:00:00.000Z'
    petsFetch({ 'kid-a': { id: 'dev-1', pet_name: 'Skippy', last_seen_at: quiet } }, (body) =>
      body.replace
        ? { body: { success: true } }
        : { status: 409, body: { success: false, code: 'HAS_PET', existingPetName: 'Skippy', existingPetType: 'rabbit', existingLastSeenAt: quiet } },
    )
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    await screen.findByText('Has Skippy')
    fireEvent.click(screen.getByRole('radio', { name: /Ava/ }))
    clickButton('Continue')
    await nameAndHatch('Biscuit')
    expect(await screen.findByText('Setting Skippy up again?')).toBeInTheDocument()
    expect(screen.getByText(/Last seen Dec 3\./)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Replace with Biscuit' })).toBeInTheDocument()
    clickButton('Set up Skippy again')
    await screen.findByText('Skippy hatched!')
    expect(calls.filter((c) => c.url.includes('register')).at(-1)?.body).toMatchObject({ replace: true, petName: 'Skippy', petType: 'rabbit', targetUserId: 'kid-a' })
  })
})

describe('PetSetupSheet: a pet that does not hatch', () => {
  afterEach(() => vi.useRealTimers())

  it('after a minute says it is connected and lets the parent move on', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    auth.current.connectedAccounts = [{ id: 'kid-2', name: 'Ava' }]
    const pairedAt = new Date().toISOString()
    mockFetch({ '/api/device/register': { body: { success: true, deviceId: 'dev-1', pairedAt } } })
    const base = global.fetch as any
    global.fetch = vi.fn(async (url: any, init?: any) => {
      if (String(url).includes('/api/device/list')) {
        // Never checks in after pairing
        return { ok: true, status: 200, json: async () => ({ devices: [{ id: 'dev-1', last_seen_at: pairedAt }] }) } as any
      }
      return base(url, init)
    }) as any
    const onOpenChange = vi.fn()
    render(<PetSetupSheet open onOpenChange={onOpenChange} pairCode="AB12CD" onPaired={vi.fn()} />)
    fireEvent.click(await screen.findByRole('radio', { name: /Ava/ }))
    clickButton('Continue')
    await nameAndHatch('Biscuit')
    await screen.findByText(/Biscuit is hatching on Ava's pet/)
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000)
    })
    expect(await screen.findByText('Biscuit will hatch when the pet is back online.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Give Ava a job/ })).toBeInTheDocument()
    clickButton('Done')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

describe('PetSetupSheet: getting to "Who\'s this pet for?" fast', () => {
  it('asks the family only for roles (the light lookup)', async () => {
    mockFetch({ '/api/family': { body: { success: true, family: { members: [] } } } })
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    await screen.findByRole('radio', { name: /My kid/ })
    expect(calls.filter((c) => c.url.startsWith('/api/family')).map((c) => c.url)).toEqual(['/api/family?only=roles'])
  })

  it("shows the list at once from last time's family, before the family answers", async () => {
    localStorage.setItem('ganamos_family_parents_parent-1', JSON.stringify(['annie']))
    auth.current.connectedAccounts = [
      { id: 'annie', name: 'Annie' },
      { id: 'kid-b', name: 'Brynn' },
    ]
    global.fetch = vi.fn((url: any) =>
      String(url).includes('/api/family')
        ? (new Promise(() => {}) as any) // never answers
        : (Promise.resolve({ ok: true, status: 200, json: async () => ({}) }) as any),
    ) as any
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    const radios = screen.getAllByRole('radio').map((r) => r.textContent)
    expect(radios).toEqual(['Brynn', 'Another kid', 'Me', 'Annie'])
  })

  it("remembers the family's parents for next time", async () => {
    mockFetch({ '/api/family': { body: { success: true, family: { members: [{ id: 'annie', role: 'parent' }, { id: 'kid-b', role: 'kid' }] } } } })
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    await screen.findByRole('radio', { name: /Me/ })
    await waitFor(() => expect(JSON.parse(localStorage.getItem('ganamos_family_parents_parent-1')!)).toEqual(['annie']))
  })

  it("waits for the linked accounts too, so a kid isn't missing from the list", async () => {
    ;(auth.current as any).connectedAccountsLoaded = false
    mockFetch({ '/api/family': { body: { success: true, family: { members: [] } } } })
    const { rerender } = render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByText(/Kid already on Ganamos/)).toBeNull()
    ;(auth.current as any).connectedAccountsLoaded = true
    auth.current.connectedAccounts = [{ id: 'kid-b', name: 'Brynn' }]
    rerender(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    await screen.findByRole('radio', { name: /Brynn/ })
    delete (auth.current as any).connectedAccountsLoaded
  })
})

describe("PetSetupSheet: the kid's name field", () => {
  it("isn't focused on its own; tapping My kid focuses it, right under My kid", async () => {
    mockFetch({ '/api/family': { body: { success: true, family: { members: [] } } } })
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    // No kids: My kid starts picked, and its field shows, but no keyboard yet
    await waitFor(() => expect(screen.getByRole('radio', { name: /My kid/ })).toHaveAttribute('aria-checked', 'true'))
    const field = screen.getByLabelText("Your kid's first name")
    expect(document.activeElement).not.toBe(field)
    // Under "My kid" and above "Me", not below the whole list
    const myKid = screen.getByRole('radio', { name: /My kid/ })
    const me = screen.getByRole('radio', { name: /^Me/ })
    expect(myKid.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(field.compareDocumentPosition(me) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // No contact-card AutoFill (iOS keys it off "name" and autocomplete)
    expect(field).toHaveAttribute('autocomplete', 'off')
    expect(field.getAttribute('name')).not.toMatch(/name/i)
    expect(field.id).not.toMatch(/name/i)

    fireEvent.click(me)
    expect(screen.queryByLabelText("Your kid's first name")).toBeNull()
    fireEvent.click(myKid)
    expect(document.activeElement).toBe(screen.getByLabelText("Your kid's first name"))
  })

  it('Enter with a name goes on', async () => {
    mockFetch({ '/api/family': { body: { success: true, family: { members: [] } } } })
    render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="AB12CD" onPaired={vi.fn()} />)
    const field = await screen.findByLabelText("Your kid's first name")
    fireEvent.change(field, { target: { value: 'Katie' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(await screen.findByText('Choose your pet')).toBeInTheDocument()
  })
})

describe('PetSetupSheet: the pet shows its egg only while setup is open', () => {
  it('marks the code while open and clears it on close', async () => {
    mockFetch({ '/api/family': { body: { success: true, family: { members: [] } } } })
    const beacons: any[] = []
    ;(navigator as any).sendBeacon = vi.fn((_u: string, b: Blob) => {
      beacons.push(b)
      return true
    })
    const { rerender } = render(<PetSetupSheet open onOpenChange={vi.fn()} pairCode="ab12cd" onPaired={vi.fn()} />)
    await waitFor(() => expect(calls.find((c) => c.url === '/api/device/scanned')?.body).toEqual({ code: 'AB12CD', open: true }))
    rerender(<PetSetupSheet open={false} onOpenChange={vi.fn()} pairCode="ab12cd" onPaired={vi.fn()} />)
    expect(beacons).toHaveLength(1)
    const text = await new Promise<string>((r) => { const fr = new FileReader(); fr.onload = () => r(String(fr.result)); fr.readAsText(beacons[0]) })
    expect(JSON.parse(text)).toEqual({ code: 'AB12CD', open: false })
    delete (navigator as any).sendBeacon
  })

  it('without a code from the pet, sends nothing', async () => {
    mockFetch({})
    render(<PetSetupSheet open onOpenChange={vi.fn()} onPaired={vi.fn()} />)
    await new Promise((r) => setTimeout(r, 20))
    expect(calls.some((c) => c.url === '/api/device/scanned')).toBe(false)
  })
})
