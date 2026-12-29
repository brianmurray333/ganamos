/**
 * @vitest-environment jsdom
 *
 * The pet sheet: the pet's screen with its one button (a tap shows the next
 * view, a hold opens it), the status line, and Settings folded under them.
 * Saving and unpairing still go through the same calls as before.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react'

const push = vi.fn()
vi.mock('@/components/auth-provider', () => ({ useAuth: () => ({ user: { id: 'parent' }, activeUserId: 'kid' }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: vi.fn() }) }))
vi.mock('@/components/ui/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

import { PetSettingsSheet, type PetDevice } from '@/components/pet-settings-sheet'
import { HOLD_MS } from '@/components/pet-device'
import { toast } from '@/components/ui/toast'

const NOW = Date.now()
const device = (extra: Partial<PetDevice> = {}): PetDevice => ({
  id: DEVICE_A,
  pet_name: 'Biscuit',
  pet_type: 'dog',
  pairing_code: null,
  last_seen_at: new Date(NOW - 60_000).toISOString(),
  coins: 33,
  battery_pct: 82,
  battery_charging: true,
  firmware_version: '0.1.32',
  ...extra,
})

const DEVICE_A = '00000000-0000-4000-8000-000000000001'
const extras: any = {
  success: true,
  deviceId: DEVICE_A,
  telemetry: {},
  sprite: { x: 60, y: 20, w: 8, h: 1, on: 'ff', mask: '' },
  scores: [{ game: 'pickleball', name: 'Pickleball', score: 2550, rank: 3 }],
  job: { id: 'job-9', title: 'Rake the leaves', reward: 2000, done: false },
  updateWaiting: false,
}

let fetchMock: ReturnType<typeof vi.fn>
const updateBodies = () =>
  fetchMock.mock.calls.filter(([u]) => String(u) === '/api/device/update').map(([, init]) => JSON.parse(init.body))
function mockFetch(sheet: any = extras) {
  fetchMock = vi.fn(async (url: any) => {
    const u = String(url)
    if (u.startsWith('/api/device/sheet')) return { ok: true, json: async () => sheet } as any
    if (u.startsWith('/api/device/remove') || u.startsWith('/api/device/update')) return { ok: true, json: async () => ({ success: true }) } as any
    return { ok: false, json: async () => ({}) } as any
  })
  global.fetch = fetchMock as any
}

function renderSheet(props: Partial<React.ComponentProps<typeof PetSettingsSheet>> = {}) {
  const onUnpaired = vi.fn()
  const onSaved = vi.fn()
  const utils = render(
    <PetSettingsSheet
      open
      onOpenChange={vi.fn()}
      device={device()}
      onSaved={onSaved}
      onUnpaired={onUnpaired}
      balance={2400}
      btcPrice={95000}
      {...props}
    />,
  )
  return { ...utils, onUnpaired, onSaved }
}

const petButton = () => screen.getByRole('button', { name: /Pet button/ })
const screenView = () => screen.getByRole('img').getAttribute('data-view')
const tap = () => {
  fireEvent.pointerDown(petButton())
  fireEvent.pointerUp(petButton())
}

beforeEach(() => {
  push.mockClear()
  vi.mocked(toast.error).mockClear()
  mockFetch()
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as any
  HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as any
})
afterEach(() => vi.useRealTimers())

describe('pet sheet: the screen and its button', () => {
  it('a tap cycles home, best scores, latest job and back home', async () => {
    renderSheet()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/device/sheet?deviceId='), expect.anything()))
    expect(screenView()).toBe('home')
    tap()
    expect(screenView()).toBe('scores')
    tap()
    expect(screenView()).toBe('job')
    tap()
    expect(screenView()).toBe('home')
  })

  it('a hold opens the view instead of moving on; a quick press does not', async () => {
    renderSheet()
    await screen.findByRole('img', { name: /Best scores|Biscuit/ })
    await waitFor(() => expect(screen.getByRole('img', { name: /Biscuit/ })).toBeInTheDocument())
    tap() // scores
    await waitFor(() => expect(screen.getByRole('img')).toHaveAccessibleName(/Pickleball 2550, rank 3/))

    vi.useFakeTimers()
    fireEvent.pointerDown(petButton())
    act(() => vi.advanceTimersByTime(HOLD_MS - 100))
    fireEvent.pointerUp(petButton())
    expect(push).not.toHaveBeenCalled()
    expect(screenView()).toBe('job') // that was a tap

    fireEvent.pointerDown(petButton())
    act(() => vi.advanceTimersByTime(HOLD_MS + 10))
    fireEvent.pointerUp(petButton())
    expect(push).toHaveBeenCalledWith('/post/job-9')
    expect(screenView()).toBe('job') // a hold doesn't move on
  })

  it('a hold on best scores opens the leaderboard; on home it opens nothing', async () => {
    renderSheet()
    await waitFor(() => expect(screen.getByRole('img')).toHaveAccessibleName(/Biscuit/))
    vi.useFakeTimers()
    fireEvent.pointerDown(petButton())
    act(() => vi.advanceTimersByTime(HOLD_MS + 10))
    fireEvent.pointerUp(petButton())
    expect(push).not.toHaveBeenCalled()
    expect(screenView()).toBe('home')

    tap()
    fireEvent.pointerDown(petButton())
    act(() => vi.advanceTimersByTime(HOLD_MS + 10))
    fireEvent.pointerUp(petButton())
    expect(push).toHaveBeenCalledWith('/satoshi-pet/leaderboard')
  })

  it('the keyboard works the same: Enter taps, Space held opens', async () => {
    renderSheet()
    await waitFor(() => expect(screen.getByRole('img')).toHaveAccessibleName(/Biscuit/))
    vi.useFakeTimers()
    fireEvent.keyDown(petButton(), { key: 'Enter' })
    fireEvent.keyUp(petButton(), { key: 'Enter' })
    expect(screenView()).toBe('scores')
    fireEvent.keyDown(petButton(), { key: ' ' })
    fireEvent.keyDown(petButton(), { key: ' ', repeat: true })
    act(() => vi.advanceTimersByTime(HOLD_MS + 10))
    fireEvent.keyUp(petButton(), { key: ' ' })
    expect(push).toHaveBeenCalledWith('/satoshi-pet/leaderboard')
    expect(screenView()).toBe('scores')
  })

  it('a press that is cancelled (finger slides off) does nothing', () => {
    renderSheet()
    fireEvent.pointerDown(petButton())
    fireEvent.pointerCancel(petButton())
    expect(screenView()).toBe('home')
  })

  it('the button has a label that says what a hold does', () => {
    renderSheet()
    expect(petButton()).toHaveAccessibleName('Pet button: next screen')
    tap()
    expect(petButton()).toHaveAccessibleName(/hold to open the leaderboard/)
  })

  it('shows no hunger or happiness: only coins and the balance', async () => {
    renderSheet()
    await waitFor(() => expect(screen.getByRole('img')).toHaveAccessibleName('Biscuit, 33 coins, 2,400 sats'))
    expect(screen.queryByText(/hunger|happiness|H:|F:/i)).toBeNull()
  })

  it('says when the scores and job are empty', async () => {
    mockFetch({ ...extras, scores: [], job: null })
    renderSheet()
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    tap()
    await waitFor(() => expect(screen.getByRole('img')).toHaveAccessibleName('Best scores: no scores yet'))
    tap()
    expect(screen.getByRole('img')).toHaveAccessibleName('Latest job: no jobs yet')
  })
})

describe('pet sheet: the status line', () => {
  const status = () => screen.getByTestId('pet-status')

  it('online and charging, up to date', async () => {
    renderSheet()
    await waitFor(() => expect(status()).toHaveTextContent('Online·82%·Up to date'))
    expect(within(status()).getByLabelText('charging')).toBeInTheDocument()
  })

  it('an update waiting', async () => {
    mockFetch({ ...extras, updateWaiting: true })
    renderSheet()
    await waitFor(() => expect(status()).toHaveTextContent('Update waiting'))
  })

  it('offline: when it was last seen, a low battery in red, the screen dimmed', async () => {
    renderSheet({ device: device({ last_seen_at: new Date(NOW - 3 * 3600_000).toISOString(), battery_pct: 14, battery_charging: true }) })
    await waitFor(() => expect(status()).toHaveTextContent('Last seen 3 h ago·14%·Up to date'))
    expect(within(status()).getByText('14%').className).toMatch(/text-red/)
    expect(within(status()).queryByLabelText('charging')).toBeNull()
    expect(screen.getByRole('img').className).toMatch(/opacity/)
    // The button still flips views offline
    tap()
    expect(screenView()).toBe('scores')
  })

  it('hides what is unknown: battery, and the update when versions are unknown', async () => {
    mockFetch({ ...extras, updateWaiting: null })
    renderSheet({ device: device({ battery_pct: null }) })
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    await waitFor(() => expect(status()).toHaveTextContent(/^Online$/))
  })
})

describe('pet sheet: Settings', () => {
  it('is folded until tapped, and folds again', () => {
    renderSheet()
    const toggle = screen.getByRole('button', { name: /Settings/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByLabelText('Pet name')).toBeNull()
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByLabelText('Pet name')).toHaveValue('Biscuit')
    fireEvent.click(toggle)
    expect(screen.queryByLabelText('Pet name')).toBeNull()
  })

  it('shows the pet type, and the grid of nine only after Change', () => {
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: /Settings/ }))
    expect(screen.queryByRole('group', { name: 'Pet types' })).toBeNull()
    const change = screen.getByRole('button', { name: /Pet type dog Change/ })
    fireEvent.click(change)
    const grid = screen.getByRole('group', { name: 'Pet types' })
    expect(within(grid).getAllByRole('button')).toHaveLength(9)
    expect(within(grid).getByRole('button', { name: 'dog' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /Pet type dog Done/ })).toBeInTheDocument()

    fireEvent.click(within(grid).getByRole('button', { name: 'owl' }))
    expect(screen.getByRole('button', { name: /Pet type owl Done/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Pet type owl Done/ }))
    expect(screen.queryByRole('group', { name: 'Pet types' })).toBeNull()
  })

  it('"Button on the right": off by default, moves the button, saves at once through the same update call', async () => {
    const { onSaved } = renderSheet()
    const device_ = screen.getByTestId('pet-device')
    expect(device_).toHaveAttribute('data-button', 'left')
    fireEvent.click(screen.getByRole('button', { name: /Settings/ }))
    const toggle = screen.getByRole('switch', { name: 'Button on the right' })
    expect(toggle).toHaveAccessibleDescription(/For right-handed\s+cases/)
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    // There is no Save button: settings save themselves
    expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull()

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    // The preview moves the button at once (the picture reads the same way up)
    expect(screen.getByTestId('pet-device')).toHaveAttribute('data-button', 'right')
    expect(screen.getByRole('status')).toHaveTextContent('Saving…')
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ button_right: true })))
    expect(updateBodies()).toEqual([{ deviceId: device().id, petName: 'Biscuit', petType: 'dog', buttonRight: true, activeUserId: 'kid' }])
    expect(screen.getByRole('status')).toHaveTextContent('Saved')
  })

  it('starts from the saved "Button on the right"', () => {
    renderSheet({ device: device({ button_right: true }) })
    expect(screen.getByTestId('pet-device')).toHaveAttribute('data-button', 'right')
    fireEvent.click(screen.getByRole('button', { name: /Settings/ }))
    expect(screen.getByRole('switch', { name: 'Button on the right' })).toHaveAttribute('aria-checked', 'true')
  })

  it('unpair still confirms, then calls the same remove handler', async () => {
    const { onUnpaired } = renderSheet()
    fireEvent.click(screen.getByRole('button', { name: /Settings/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Unpair pet' }))
    expect(await screen.findByText('Unpair Biscuit?')).toBeInTheDocument()
    const confirm = screen.getAllByRole('button', { name: 'Unpair pet' }).at(-1)!
    fireEvent.click(confirm)
    await waitFor(() => expect(onUnpaired).toHaveBeenCalled())
    const call = fetchMock.mock.calls.find(([u]) => String(u) === '/api/device/remove')!
    expect(JSON.parse(call[1].body)).toEqual({ deviceId: device().id, activeUserId: 'kid' })
  })
})

describe('pet sheet: answers for the right pet, and fresh', () => {
  it("another pet's late answer never shows: B gets only B's sprite, scores and job", async () => {
    const DEVICE_B = '00000000-0000-4000-8000-00000000000b'
    const pending: Record<string, (v: any) => void> = {}
    global.fetch = vi.fn((url: any) => {
      const id = new URL(String(url), 'http://x').searchParams.get('deviceId')!
      return new Promise((resolve) => {
        pending[id] = (body: any) => resolve({ ok: true, json: async () => body } as any)
      })
    }) as any
    const bodyFor = (id: string, title: string, score: number) => ({
      ...extras,
      deviceId: id,
      scores: [{ game: 'flappy', name: 'Flappy Pet', score, rank: 1 }],
      job: { id: `job-${id}`, title, reward: 1, done: false },
    })

    const { rerender } = renderSheet()
    await waitFor(() => expect(pending[DEVICE_A]).toBeDefined())
    // Device B opens while A's request is still out
    const props = { open: true, onOpenChange: vi.fn(), onSaved: vi.fn(), onUnpaired: vi.fn(), balance: 0, btcPrice: null }
    rerender(<PetSettingsSheet {...props} device={device({ id: DEVICE_B, pet_name: 'Pip' })} />)
    await waitFor(() => expect(pending[DEVICE_B]).toBeDefined())
    // A answers late: ignored
    await act(async () => pending[DEVICE_A](bodyFor(DEVICE_A, 'Wash the car', 999)))
    tap()
    expect(screen.getByRole('img')).toHaveAccessibleName('Best scores, loading')
    tap()
    expect(screen.getByRole('img')).toHaveAccessibleName('Latest job, loading')
    // Holding the job screen opens nothing from A
    vi.useFakeTimers()
    fireEvent.pointerDown(petButton())
    act(() => vi.advanceTimersByTime(HOLD_MS + 10))
    fireEvent.pointerUp(petButton())
    expect(push).not.toHaveBeenCalled()
    vi.useRealTimers()
    // B's own answer shows
    await act(async () => pending[DEVICE_B](bodyFor(DEVICE_B, 'Walk the dog', 7)))
    expect(screen.getByRole('img')).toHaveAccessibleName('Latest job: Walk the dog, 1 sats')
  })

  it('an answer tagged for another pet is not used', async () => {
    mockFetch({ ...extras, deviceId: '00000000-0000-4000-8000-0000000000ff' })
    renderSheet()
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    tap()
    await waitFor(() => expect(screen.getByRole('img')).toHaveAccessibleName('Best scores, loading'))
  })

  it('status and screen use the fresh check-in, not the page\'s old snapshot', async () => {
    mockFetch({
      ...extras,
      telemetry: { last_seen_at: new Date(Date.now() - 10_000).toISOString(), battery_pct: 57, battery_charging: false, coins: 120, pet_name: 'Biscuit', pet_type: 'dog', firmware_version: '0.1.32' },
    })
    renderSheet({ device: device({ last_seen_at: new Date(Date.now() - 10 * 60_000).toISOString(), battery_pct: 90, coins: 33 }) })
    const status = screen.getByTestId('pet-status')
    expect(status).toHaveTextContent(/Last seen 10 min ago/) // until the fresh answer arrives
    await waitFor(() => expect(status).toHaveTextContent('Online·57%·Up to date'))
    expect(screen.getByRole('img')).toHaveAccessibleName('Biscuit, 120 coins, 2,400 sats')
  })
})

describe('pet sheet: settings save themselves', () => {
  /** Update calls answered by hand, in any order */
  function manualUpdates() {
    const answers: Array<(body: any) => void> = []
    fetchMock = vi.fn((url: any) => {
      const u = String(url)
      if (u.startsWith('/api/device/sheet')) return Promise.resolve({ ok: true, json: async () => extras } as any)
      return new Promise((resolve) => answers.push((body: any) => resolve({ ok: true, json: async () => body } as any)))
    })
    global.fetch = fetchMock as any
    return answers
  }
  const openSettings = () => fireEvent.click(screen.getByRole('button', { name: /Settings/ }))
  const toggle = () => screen.getByRole('switch', { name: 'Button on the right' })
  const nameField = () => screen.getByLabelText('Pet name') as HTMLInputElement

  it('the switch saves at once; a failed save puts it back, says so, and retries', async () => {
    const answers = manualUpdates()
    const { onSaved } = renderSheet()
    openSettings()
    fireEvent.click(toggle())
    expect(toggle()).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => expect(answers).toHaveLength(1))
    await act(async () => answers[0]({ success: false, error: 'Failed to update device' }))
    // Back to what the server has, with an inline error
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByTestId('pet-device')).toHaveAttribute('data-button', 'left')
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn’t save.")
    expect(screen.getByTestId('save-indicator')).toHaveTextContent('Not saved')
    expect(onSaved).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled() // the sheet is open: the inline error is enough

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(toggle()).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => expect(answers).toHaveLength(2))
    await act(async () => answers[1]({ success: true }))
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ button_right: true }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(updateBodies()[1]).toEqual({ deviceId: device().id, petName: 'Biscuit', petType: 'dog', buttonRight: true, activeUserId: 'kid' })
  })

  it('a network error puts the switch back too', async () => {
    global.fetch = fetchMock = vi.fn(async (url: any) => {
      if (String(url).startsWith('/api/device/sheet')) return { ok: true, json: async () => extras } as any
      throw new Error('offline')
    }) as any
    renderSheet()
    openSettings()
    fireEvent.click(toggle())
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
  })

  it('the pet type saves at once, with the full settings', async () => {
    const { onSaved } = renderSheet()
    openSettings()
    fireEvent.click(screen.getByRole('button', { name: /Change/ }))
    fireEvent.click(screen.getByRole('button', { name: 'dog' })) // already the type: nothing to save
    expect(updateBodies()).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'fox' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ pet_type: 'fox', pet_name: 'Biscuit' })))
    expect(updateBodies()).toEqual([{ deviceId: device().id, petName: 'Biscuit', petType: 'fox', buttonRight: false, activeUserId: 'kid' }])
  })

  it('the name saves when the field is left, only if it changed and is valid', async () => {
    const { onSaved } = renderSheet()
    openSettings()
    // Typing alone saves nothing
    fireEvent.change(nameField(), { target: { value: 'Pip' } })
    expect(updateBodies()).toHaveLength(0)
    // Unchanged (after trimming): nothing to save
    fireEvent.change(nameField(), { target: { value: '  Biscuit ' } })
    fireEvent.blur(nameField())
    expect(nameField()).toHaveValue('Biscuit')
    expect(updateBodies()).toHaveLength(0)
    // Empty: an inline error, nothing sent, the saved name stays on the pet
    fireEvent.change(nameField(), { target: { value: '   ' } })
    fireEvent.blur(nameField())
    expect(screen.getByText('Please enter a pet name.')).toBeInTheDocument()
    expect(nameField()).toHaveAttribute('aria-invalid', 'true')
    expect(nameField()).toHaveAccessibleDescription('Please enter a pet name.')
    expect(updateBodies()).toHaveLength(0)
    // Typing clears the error; leaving the field saves the trimmed name
    fireEvent.change(nameField(), { target: { value: ' Pip ' } })
    expect(screen.queryByText('Please enter a pet name.')).toBeNull()
    fireEvent.blur(nameField())
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ pet_name: 'Pip' })))
    expect(updateBodies()).toEqual([{ deviceId: device().id, petName: 'Pip', petType: 'dog', buttonRight: false, activeUserId: 'kid' }])
    // Leaving it again unchanged sends nothing more
    fireEvent.blur(nameField())
    expect(updateBodies()).toHaveLength(1)
  })

  it('Enter saves the name once', async () => {
    const { onSaved } = renderSheet()
    openSettings()
    nameField().focus()
    fireEvent.change(nameField(), { target: { value: 'Pip' } })
    fireEvent.keyDown(nameField(), { key: 'Enter' })
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ pet_name: 'Pip' })))
    expect(document.activeElement).not.toBe(nameField())
    expect(updateBodies()).toHaveLength(1)
  })

  it('saves go one at a time with the latest settings: an older answer never undoes a newer change', async () => {
    const answers = manualUpdates()
    const { onSaved } = renderSheet()
    openSettings()
    fireEvent.click(toggle()) // save 1: button right
    await waitFor(() => expect(answers).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: /Change/ }))
    fireEvent.click(screen.getByRole('button', { name: 'owl' })) // waits for save 1
    fireEvent.click(toggle()) // and back off
    expect(answers).toHaveLength(1)
    // Save 1 fails late: the newer changes stand, and go out whole next
    await act(async () => answers[0]({ success: false }))
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('button', { name: /Pet type owl/ })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    await waitFor(() => expect(answers).toHaveLength(2))
    expect(updateBodies()[1]).toEqual({ deviceId: device().id, petName: 'Biscuit', petType: 'owl', buttonRight: false, activeUserId: 'kid' })
    await act(async () => answers[1]({ success: true }))
    expect(onSaved).toHaveBeenLastCalledWith(expect.objectContaining({ pet_type: 'owl', button_right: false }))
    expect(screen.getByRole('status')).toHaveTextContent('Saved')
    expect(updateBodies()).toHaveLength(2)
  })

  it('a name being typed is kept when an earlier save comes back', async () => {
    const answers = manualUpdates()
    const onSaved = vi.fn()
    const props = { open: true, onOpenChange: vi.fn(), onUnpaired: vi.fn(), balance: 0, btcPrice: null }
    const { rerender } = render(<PetSettingsSheet {...props} device={device()} onSaved={onSaved} />)
    openSettings()
    fireEvent.click(toggle())
    fireEvent.change(nameField(), { target: { value: 'Pi' } })
    await waitFor(() => expect(answers).toHaveLength(1))
    await act(async () => answers[0]({ success: true }))
    // The page hands back the saved device, as the profile does
    rerender(<PetSettingsSheet {...props} device={{ ...device(), ...onSaved.mock.calls[0][0] }} onSaved={onSaved} />)
    expect(nameField()).toHaveValue('Pi')
    expect(toggle()).toHaveAttribute('aria-checked', 'true')
  })

  it('closing the sheet saves a name being typed', async () => {
    const onOpenChange = vi.fn()
    const { onSaved } = renderSheet({ onOpenChange })
    openSettings()
    fireEvent.change(nameField(), { target: { value: 'Pip' } })
    fireEvent.click(screen.getByRole('button', { name: /close/i }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ pet_name: 'Pip' })))
    expect(updateBodies()).toEqual([{ deviceId: device().id, petName: 'Pip', petType: 'dog', buttonRight: false, activeUserId: 'kid' }])
  })

  it('closing with an empty name sends nothing', () => {
    const onOpenChange = vi.fn()
    renderSheet({ onOpenChange })
    openSettings()
    fireEvent.change(nameField(), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: /close/i }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(updateBodies()).toHaveLength(0)
  })

  it('a save that fails after the sheet closed says so in a toast', async () => {
    const answers = manualUpdates()
    const onOpenChange = vi.fn()
    const { rerender } = renderSheet({ onOpenChange })
    openSettings()
    fireEvent.change(nameField(), { target: { value: 'Pip' } })
    fireEvent.click(screen.getByRole('button', { name: /close/i }))
    rerender(<PetSettingsSheet open={false} onOpenChange={onOpenChange} device={device()} onSaved={vi.fn()} onUnpaired={vi.fn()} />)
    await waitFor(() => expect(answers).toHaveLength(1))
    await act(async () => answers[0]({ success: false, error: 'Failed to update device' }))
    expect(toast.error).toHaveBeenCalled()
  })

  it('reopening the same pet while a save is out keeps the change (no second save of the old settings)', async () => {
    const answers = manualUpdates()
    const onSaved = vi.fn()
    const props = { onOpenChange: vi.fn(), onSaved, onUnpaired: vi.fn(), balance: 0, btcPrice: null }
    const stale = device() // the page's device, from before the save
    const { rerender } = render(<PetSettingsSheet {...props} open device={stale} />)
    openSettings()
    fireEvent.click(toggle())
    await waitFor(() => expect(answers).toHaveLength(1))
    rerender(<PetSettingsSheet {...props} open={false} device={stale} />)
    rerender(<PetSettingsSheet {...props} open device={stale} />)
    openSettings()
    expect(toggle()).toHaveAttribute('aria-checked', 'true')
    await act(async () => answers[0]({ success: true }))
    await act(async () => {})
    expect(updateBodies()).toEqual([{ deviceId: DEVICE_A, petName: 'Biscuit', petType: 'dog', buttonRight: true, activeUserId: 'kid' }])
    expect(toggle()).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('pet-device')).toHaveAttribute('data-button', 'right')
  })

  it("another pet's edits go out once the previous pet's pending save answers", async () => {
    const DEVICE_B = '00000000-0000-4000-8000-00000000000b'
    const answers = manualUpdates()
    const props = { open: true, onOpenChange: vi.fn(), onSaved: vi.fn(), onUnpaired: vi.fn(), balance: 0, btcPrice: null }
    const { rerender } = render(<PetSettingsSheet {...props} device={device()} />)
    openSettings()
    fireEvent.click(toggle()) // A's save, left pending
    await waitFor(() => expect(answers).toHaveLength(1))
    rerender(<PetSettingsSheet {...props} device={device({ id: DEVICE_B, pet_name: 'Pip', pet_type: 'owl' })} />)
    fireEvent.click(toggle()) // B's change waits for A's answer
    expect(answers).toHaveLength(1)
    await act(async () => answers[0]({ success: true }))
    await waitFor(() => expect(answers).toHaveLength(2))
    expect(updateBodies()[1]).toEqual({ deviceId: DEVICE_B, petName: 'Pip', petType: 'owl', buttonRight: true, activeUserId: 'kid' })
    await act(async () => answers[1]({ success: true }))
    expect(props.onSaved).toHaveBeenLastCalledWith(expect.objectContaining({ id: DEVICE_B, button_right: true }))
    expect(screen.getByRole('status')).toHaveTextContent('Saved')
  })

  it('"Saved" fades after a moment', async () => {
    renderSheet()
    openSettings()
    vi.useFakeTimers()
    fireEvent.click(toggle())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    const indicator = screen.getByTestId('save-indicator')
    expect(indicator).toHaveTextContent('Saved')
    expect(indicator.className).not.toMatch(/opacity-0/)
    act(() => vi.advanceTimersByTime(1600))
    expect(indicator.className).toMatch(/opacity-0/)
  })
})
