/**
 * @vitest-environment jsdom
 *
 * The first job after pairing a kid's pet: posted straight away when the
 * parent's balance covers it; otherwise an invoice for exactly the
 * difference, and the job posts by itself once it's paid.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'

const auth = vi.hoisted(() => ({
  current: { user: { id: 'parent-1' }, profile: { balance: 0, name: 'Brian Murray', avatar_url: null }, refreshProfile: vi.fn() } as any,
}))
const ln = vi.hoisted(() => ({ createDepositInvoice: vi.fn(), checkDepositStatus: vi.fn() }))
const posts = vi.hoisted(() => ({ checkPostSafetyCapsAction: vi.fn(), createPostWithRewardAction: vi.fn() }))
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth.current }))
vi.mock('@/components/ui/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
vi.mock('@/app/actions/lightning-actions', () => ln)
vi.mock('@/app/actions/post-actions', () => posts)
vi.mock('@/components/qr-code', () => ({ default: ({ data }: { data: string }) => <div data-testid="qr">{data}</div> }))

import { FirstJobStep } from '@/components/first-job-step'

beforeEach(() => {
  vi.clearAllMocks()
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ price: 100000, success: true }) })) as any
  posts.checkPostSafetyCapsAction.mockResolvedValue({ allowed: true })
  posts.createPostWithRewardAction.mockResolvedValue({ success: true })
})
afterEach(() => vi.useRealTimers())

const view = () => render(<FirstJobStep kidId="kid-9" kidName="Brynn" petName="Mochi" onDone={vi.fn()} />)

describe('FirstJobStep', () => {
  it('posts the job to the kid when the balance covers it', async () => {
    auth.current.profile.balance = 5000
    view()
    fireEvent.click(screen.getByRole('button', { name: 'Feed the dog' }))
    fireEvent.click(screen.getByRole('button', { name: '500 sats more' }))
    fireEvent.click(screen.getByRole('button', { name: '500 sats more' }))
    fireEvent.click(screen.getByRole('button', { name: 'Post job' }))

    await screen.findByText('Job sent to Brynn!')
    expect(ln.createDepositInvoice).not.toHaveBeenCalled()
    expect(posts.createPostWithRewardAction).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'parent-1', assignedTo: 'kid-9', reward: 2000, description: 'Feed the dog' }),
    )
  })

  it('asks for exactly the shortfall, then posts once it is paid', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    auth.current.profile.balance = 300
    ln.createDepositInvoice.mockResolvedValue({ success: true, paymentRequest: 'lnbc700n1test', rHash: 'abc' })
    ln.checkDepositStatus.mockResolvedValueOnce({ success: true, settled: false }).mockResolvedValue({ success: true, settled: true })
    view()
    // Starts at what they have (300); asking for more needs a top-up
    fireEvent.click(screen.getByRole('button', { name: '500 sats more' }))
    expect(screen.getByText(/You have 300 sats/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Add sats and post job' }))

    expect(await screen.findByTestId('qr')).toHaveTextContent('lnbc700n1test')
    expect(ln.createDepositInvoice).toHaveBeenCalledWith(500, 'parent-1')
    expect(posts.createPostWithRewardAction).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000) // not paid yet
      await vi.advanceTimersByTimeAsync(3000) // paid
    })
    await waitFor(() => expect(posts.createPostWithRewardAction).toHaveBeenCalledTimes(1))
    expect(posts.createPostWithRewardAction.mock.calls[0][0]).toMatchObject({ assignedTo: 'kid-9', reward: 800 })
    await screen.findByText('Job sent to Brynn!')
  })
})

describe('FirstJobStep: leaving the invoice', () => {
  it('"Change the job" stops the old invoice from posting anything', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    auth.current.profile.balance = 0
    ln.createDepositInvoice.mockResolvedValue({ success: true, paymentRequest: 'lnbc1old', rHash: 'old' })
    ln.checkDepositStatus.mockResolvedValue({ success: true, settled: true })
    view()
    fireEvent.click(screen.getByRole('button', { name: 'Add sats and post job' }))
    await screen.findByTestId('qr')
    fireEvent.click(screen.getByRole('button', { name: 'Change the job' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000)
    })
    expect(posts.createPostWithRewardAction).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Add sats and post job' })).toBeInTheDocument()
  })

  it('"Make your own" opens an empty field and posts what was typed', async () => {
    auth.current.profile.balance = 5000
    view()
    expect(screen.queryByLabelText('Your job')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Make your own' }))
    const field = screen.getByLabelText('Your job')
    expect(field).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Post job' })).toBeDisabled()
    fireEvent.change(field, { target: { value: 'Rake the leaves' } })
    fireEvent.click(screen.getByRole('button', { name: '500 sats less' }))
    fireEvent.click(screen.getByRole('button', { name: 'Post job' }))
    await screen.findByText('Job sent to Brynn!')
    expect(posts.createPostWithRewardAction).toHaveBeenCalledWith(
      expect.objectContaining({ reward: 500, description: 'Rake the leaves' }),
    )
    // 500 is the least
    expect(screen.queryByRole('button', { name: '500 sats less' })).toBeNull()
  })

  it('after posting: View job opens it, Create another job starts over', async () => {
    auth.current.profile.balance = 5000
    const onAnother = vi.fn()
    render(<FirstJobStep kidId="kid-9" kidName="Brynn" petName="Mochi" onDone={vi.fn()} onAnother={onAnother} />)
    fireEvent.click(screen.getByRole('button', { name: 'Post job' }))
    await screen.findByText('Job sent to Brynn!')
    const postId = (posts.createPostWithRewardAction as any).mock.calls.at(-1)[0].postId
    expect(screen.getByRole('link', { name: 'View job' })).toHaveAttribute('href', `/post/${postId}`)
    expect(screen.queryByText(/Add sats for more jobs/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Create another job' }))
    expect(onAnother).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Post job' })).toBeInTheDocument()
  })
})

describe('FirstJobStep: the starting reward and Later', () => {
  it('starts the reward at what the parent can already cover', async () => {
    auth.current.profile.balance = 300
    view()
    expect(screen.queryByText(/You'll add/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Post job' }))
    await screen.findByText('Job sent to Brynn!')
    expect(ln.createDepositInvoice).not.toHaveBeenCalled()
    expect(posts.createPostWithRewardAction).toHaveBeenCalledWith(expect.objectContaining({ reward: 300 }))
  })

  it('caps the starting reward at 1,000 sats', async () => {
    auth.current.profile.balance = 50000
    view()
    fireEvent.click(screen.getByRole('button', { name: 'Post job' }))
    await screen.findByText('Job sent to Brynn!')
    expect(posts.createPostWithRewardAction).toHaveBeenCalledWith(expect.objectContaining({ reward: 1000 }))
  })

  it('with an empty wallet, no invoice is made until they choose to add sats, and Later leaves', async () => {
    auth.current.profile.balance = 0
    const onLater = vi.fn()
    render(<FirstJobStep kidId="kid-9" kidName="Brynn" petName="Mochi" onDone={vi.fn()} onLater={onLater} />)
    expect(screen.getByText(/You have 0 sats. You'll add 1,000/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add sats and post job' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Later' }))
    expect(onLater).toHaveBeenCalled()
    expect(ln.createDepositInvoice).not.toHaveBeenCalled()
    expect(posts.createPostWithRewardAction).not.toHaveBeenCalled()
  })
})
