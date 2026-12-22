/**
 * @vitest-environment jsdom
 *
 * Signing in or up from a pet's QR code (/pet/CODE) or a family invite
 * (/groups/join/CODE) brings the parent back there, whichever way they sign
 * in: phone code, forgot password, a new account, or Google. Targets that
 * aren't on the allow-list (other sites) always go home instead.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

const nav = vi.hoisted(() => {
  const push = vi.fn()
  const replace = vi.fn()
  return { push, replace, router: { push, replace }, search: '', params: null as URLSearchParams | null }
})
vi.mock('next/navigation', () => ({
  // Stable between renders, like Next's
  useRouter: () => nav.router,
  useSearchParams: () => (nav.params ??= new URLSearchParams(nav.search)),
  useParams: () => ({}),
}))

const sb = vi.hoisted(() => ({
  auth: {
    signInWithOtp: vi.fn(),
    verifyOtp: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    exchangeCodeForSession: vi.fn(),
    getSession: vi.fn(),
    updateUser: vi.fn(),
  },
  rpc: vi.fn(),
  from: vi.fn(),
}))
vi.mock('@/lib/supabase', () => ({ createBrowserSupabaseClient: () => sb }))

const auth = vi.hoisted(() => ({ current: {} as any }))
vi.mock('@/components/auth-provider', () => ({ useAuth: () => auth.current }))
vi.mock('@/components/ui/toast', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))
// The phone input is a third-party widget; a plain input is enough here
vi.mock('@/components/ui/phone-input', () => ({
  PhoneInput: ({ value, onChange }: any) => (
    <input aria-label="phone" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))

import { PhoneAuthForm } from '@/components/phone-auth-form'
import LoginPage from '@/app/auth/login/page'
import ForgotPasswordPage from '@/app/auth/forgot-password/page'
import RegisterPage from '@/app/auth/register/page'
import AuthCallbackPage from '@/app/auth/callback/page'
import JoinGroupPage from '@/app/groups/join/[code]/page'
import { REDIRECT_STORAGE_KEY } from '@/lib/safe-redirect'

/** Put the browser on `url` (what the pages read from window.location) */
function at(url: string) {
  window.history.replaceState({}, '', url)
  nav.search = new URL(url, 'https://www.ganamos.earth').search
  nav.params = null
}

beforeEach(() => {
  nav.push.mockReset()
  nav.replace.mockReset()
  for (const fn of Object.values(sb.auth)) fn.mockReset()
  sb.rpc.mockReset()
  localStorage.clear()
  auth.current = { signInWithGoogle: vi.fn(), signInWithEmail: vi.fn(), signUpWithEmail: vi.fn(), mockLogin: vi.fn() }
})

describe('phone sign-in', () => {
  async function signInByPhone() {
    sb.auth.signInWithOtp.mockResolvedValue({ data: {}, error: null })
    sb.auth.verifyOtp.mockResolvedValue({ data: { user: { id: 'u' } }, error: null })
    render(<PhoneAuthForm />)
    fireEvent.change(screen.getByLabelText('phone'), { target: { value: '+15555550100' } })
    fireEvent.click(screen.getByRole('button', { name: /send verification code/i }))
    fireEvent.change(await screen.findByLabelText(/verification code/i), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: /verify code/i }))
    await waitFor(() => expect(nav.replace).toHaveBeenCalled())
  }

  it('goes back to the pet after the code is checked', async () => {
    at('/auth/phone?redirect=%2Fpet%2FAB12CD')
    await signInByPhone()
    expect(nav.replace).toHaveBeenCalledWith('/pet/AB12CD')
  })

  it('goes home for a target on another site', async () => {
    at('/auth/phone?redirect=%2F%2Fevil.example')
    await signInByPhone()
    expect(nav.replace).toHaveBeenCalledWith('/')
  })
})

describe('login page', () => {
  it('keeps the pet on "Forgot password?" and "Sign in with Phone"', () => {
    at('/auth/login?redirect=%2Fpet%2FAB12CD')
    render(<LoginPage />)
    fireEvent.click(screen.getByTestId('phone-signin-button'))
    expect(nav.push).toHaveBeenCalledWith('/auth/phone?redirect=%2Fpet%2FAB12CD')
    fireEvent.click(screen.getByTestId('email-signin-button'))
    expect(screen.getByRole('link', { name: /forgot password/i })).toHaveAttribute(
      'href',
      '/auth/forgot-password?redirect=%2Fpet%2FAB12CD',
    )
  })

  it('remembers the pet (with a time) before Google sign-in, and nothing for other sites', async () => {
    at('/auth/login?redirect=%2Fpet%2FAB12CD')
    const { unmount } = render(<LoginPage />)
    fireEvent.click(screen.getByTestId('google-signin-button'))
    await waitFor(() => expect(auth.current.signInWithGoogle).toHaveBeenCalled())
    const saved = JSON.parse(localStorage.getItem(REDIRECT_STORAGE_KEY)!)
    expect(saved.path).toBe('/pet/AB12CD')
    expect(typeof saved.at).toBe('number')
    unmount()

    localStorage.clear()
    at('/auth/login?redirect=https%3A%2F%2Fevil.example')
    render(<LoginPage />)
    fireEvent.click(screen.getByTestId('google-signin-button'))
    await waitFor(() => expect(auth.current.signInWithGoogle).toHaveBeenCalledTimes(2))
    expect(localStorage.getItem(REDIRECT_STORAGE_KEY)).toBeNull()
  })
})

describe('forgot password', () => {
  it('puts the pet in the reset link', async () => {
    at('/auth/forgot-password?redirect=%2Fpet%2FAB12CD')
    sb.auth.resetPasswordForEmail.mockResolvedValue({ error: null })
    render(<ForgotPasswordPage />)
    fireEvent.change(screen.getByLabelText(/email address/i), { target: { value: 'mom@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }))
    await waitFor(() => expect(sb.auth.resetPasswordForEmail).toHaveBeenCalled())
    expect(sb.auth.resetPasswordForEmail).toHaveBeenCalledWith('mom@example.com', {
      redirectTo: `${window.location.origin}/auth/reset-password?redirect=%2Fpet%2FAB12CD`,
    })
  })

  it('never puts another site in the reset link', async () => {
    at('/auth/forgot-password?redirect=%2F%5Cevil.example')
    sb.auth.resetPasswordForEmail.mockResolvedValue({ error: null })
    render(<ForgotPasswordPage />)
    fireEvent.change(screen.getByLabelText(/email address/i), { target: { value: 'mom@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }))
    await waitFor(() => expect(sb.auth.resetPasswordForEmail).toHaveBeenCalled())
    expect(sb.auth.resetPasswordForEmail.mock.calls[0][1].redirectTo).toBe(
      `${window.location.origin}/auth/reset-password`,
    )
  })
})

describe('reset password', () => {
  it('lands on the pet after saving the new password', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      at('/auth/reset-password?redirect=%2Fpet%2FAB12CD')
      sb.auth.getSession.mockResolvedValue({ data: { session: { user: { email: 'mom@example.com' } } } })
      sb.auth.updateUser.mockResolvedValue({ error: null })
      const { default: ResetPasswordPage } = await import('@/app/auth/reset-password/page')
      render(<ResetPasswordPage />)
      fireEvent.change(await screen.findByLabelText('New password'), { target: { value: 'hunter22' } })
      fireEvent.change(screen.getByLabelText(/confirm new password/i), { target: { value: 'hunter22' } })
      fireEvent.click(screen.getByRole('button', { name: /update password/i }))
      expect(await screen.findByRole('link', { name: /continue/i })).toHaveAttribute('href', '/pet/AB12CD')
      vi.advanceTimersByTime(2500)
      await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/pet/AB12CD'))
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('sign up', () => {
  async function signUp() {
    global.fetch = vi.fn(async () => ({ json: async () => ({ enabled: true }) })) as any
    render(<RegisterPage />)
    fireEvent.click(await screen.findByRole('button', { name: /sign up with email/i }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Mom' } })
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'mom@example.com' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'hunter222' } })
    fireEvent.click(screen.getByRole('button', { name: /create account/i }))
    await waitFor(() => expect(auth.current.signUpWithEmail).toHaveBeenCalled())
  }

  it('passes the pet along for the confirmation link, then asks them to check their email', async () => {
    at('/auth/register?redirect=%2Fpet%2FAB12CD')
    auth.current.signUpWithEmail.mockResolvedValue({ session: null, alreadyRegistered: false })
    await signUp()
    expect(auth.current.signUpWithEmail).toHaveBeenCalledWith('mom@example.com', 'hunter222', 'Mom', '/pet/AB12CD')
    await waitFor(() =>
      expect(nav.push).toHaveBeenCalledWith('/auth/confirm-email?email=mom%40example.com&redirect=%2Fpet%2FAB12CD'),
    )
  })

  it('goes straight to the pet when signed in right away', async () => {
    at('/auth/register?redirect=%2Fpet%2FAB12CD')
    auth.current.signUpWithEmail.mockResolvedValue({ session: { user: { id: 'u' } }, alreadyRegistered: false })
    await signUp()
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/pet/AB12CD'))
    expect(nav.push).not.toHaveBeenCalled()
  })

  it('offers Sign in / Reset password when the email already has an account', async () => {
    at('/auth/register?redirect=%2Fpet%2FAB12CD')
    auth.current.signUpWithEmail.mockResolvedValue({ session: null, alreadyRegistered: true })
    await signUp()
    expect(await screen.findByText(/you already have an account with mom@example.com/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/auth/login?redirect=%2Fpet%2FAB12CD')
    expect(screen.getByRole('link', { name: 'Reset password' })).toHaveAttribute(
      'href',
      '/auth/forgot-password?redirect=%2Fpet%2FAB12CD',
    )
    // No "check your email" for an email that will never come
    expect(nav.push).not.toHaveBeenCalled()
  })
})

describe('auth callback', () => {
  const session = { user: { email: 'mom@example.com' }, expires_at: 9999999999 }
  beforeEach(() => {
    sb.auth.exchangeCodeForSession.mockResolvedValue({ data: { session }, error: null })
    sb.auth.getSession.mockResolvedValue({ data: { session } })
  })

  it("follows the confirmation link's ?redirect=", async () => {
    at('/auth/callback?code=c1&redirect=%2Fpet%2FAB12CD')
    render(<AuthCallbackPage />)
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/pet/AB12CD'), { timeout: 3000 })
  })

  it('follows a fresh remembered redirect (Google sign-in)', async () => {
    localStorage.setItem(REDIRECT_STORAGE_KEY, JSON.stringify({ path: '/pet/AB12CD', at: Date.now() - 60_000 }))
    at('/auth/callback?code=c1')
    render(<AuthCallbackPage />)
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/pet/AB12CD'), { timeout: 3000 })
    expect(nav.push).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(REDIRECT_STORAGE_KEY)).toBeNull()
  })

  it('ignores (and clears) a remembered redirect from hours ago', async () => {
    localStorage.setItem(
      REDIRECT_STORAGE_KEY,
      JSON.stringify({ path: '/pet/AB12CD', at: Date.now() - 3 * 60 * 60_000 }),
    )
    at('/auth/callback?code=c1')
    render(<AuthCallbackPage />)
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/'), { timeout: 3000 })
    expect(localStorage.getItem(REDIRECT_STORAGE_KEY)).toBeNull()
  })

  it('goes home for a target on another site', async () => {
    at('/auth/callback?code=c1&redirect=%2F%2Fevil.example')
    render(<AuthCallbackPage />)
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/'), { timeout: 3000 })
  })

  it('keeps the pet when the link fails, so signing in still gets them there', async () => {
    sb.auth.exchangeCodeForSession.mockResolvedValue({ data: {}, error: { message: 'bad code' } })
    at('/auth/callback?code=c1&redirect=%2Fpet%2FAB12CD')
    render(<AuthCallbackPage />)
    await waitFor(() =>
      expect(nav.push).toHaveBeenCalledWith('/auth/login?error=bad%20code&redirect=%2Fpet%2FAB12CD'),
    )
  })
})

describe('family invite link, signed out', () => {
  it('comes back to the invite after sign-in or sign-up', async () => {
    at('/groups/join/ABC123')
    auth.current = { user: null, loading: false, activeUserId: null }
    sb.rpc.mockResolvedValue({ data: [{ id: 'g1', name: 'The Smiths', description: null }], error: null })
    render(<JoinGroupPage params={{ code: 'ABC123' }} />)
    fireEvent.click(await screen.findByRole('button', { name: /log in to continue/i }))
    expect(nav.push).toHaveBeenCalledWith('/auth/login?redirect=%2Fgroups%2Fjoin%2FABC123')
    fireEvent.click(screen.getByRole('button', { name: /create account/i }))
    expect(nav.push).toHaveBeenCalledWith('/auth/register?redirect=%2Fgroups%2Fjoin%2FABC123')
    expect(localStorage.getItem('redirectAfterLogin')).toBeNull()
  })
})
