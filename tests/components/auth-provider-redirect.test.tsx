/**
 * @vitest-environment jsdom
 *
 * AuthProvider: signing in on a sign-in page goes to the page's ?redirect=
 * (allow-listed only), and email sign-up sends the confirmation link back
 * through /auth/callback to where the parent was headed.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, act, waitFor } from '@testing-library/react'

const nav = vi.hoisted(() => {
  const push = vi.fn()
  const replace = vi.fn()
  return { push, replace, router: { push, replace, refresh: vi.fn() } }
})
vi.mock('next/navigation', () => ({ useRouter: () => nav.router }))

/** Any query (from().select().eq()... or channel().on().subscribe()) resolves to nothing */
function chain(): any {
  const result = { data: null, error: null }
  const p: any = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === 'then') return (res: any, rej: any) => Promise.resolve(result).then(res, rej)
      return () => p
    },
    apply: () => p,
  })
  return p
}

const sb = vi.hoisted(() => ({
  listener: null as null | ((event: string, session: any) => Promise<void>),
  auth: {
    getSession: vi.fn(),
    getUser: vi.fn(),
    onAuthStateChange: vi.fn(),
    signUp: vi.fn(),
    signOut: vi.fn(),
  },
}))
vi.mock('@/lib/supabase', () => ({
  createBrowserSupabaseClient: () => ({
    auth: sb.auth,
    from: () => chain(),
    rpc: () => chain(),
    channel: () => chain(),
    removeChannel: () => {},
  }),
}))
vi.mock('@/components/ui/toast', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))

import { AuthProvider, useAuth } from '@/components/auth-provider'

let ctx: ReturnType<typeof useAuth>
function Grab() {
  ctx = useAuth()
  return null
}

function at(url: string) {
  window.history.replaceState({}, '', url)
}

async function mount() {
  render(
    <AuthProvider>
      <Grab />
    </AuthProvider>,
  )
  await waitFor(() => expect(sb.listener).not.toBeNull())
  await waitFor(() => expect(ctx.sessionLoaded).toBe(true))
}

async function signIn() {
  await act(async () => {
    await sb.listener!('SIGNED_IN', { user: { id: 'parent', email: 'mom@example.com' } })
  })
}

beforeEach(() => {
  nav.push.mockReset()
  nav.replace.mockReset()
  sb.listener = null
  localStorage.clear()
  sb.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
  sb.auth.getUser.mockResolvedValue({ data: { user: null }, error: null })
  sb.auth.signOut.mockResolvedValue({ error: null })
  sb.auth.onAuthStateChange.mockImplementation((cb: any) => {
    sb.listener = cb
    return { data: { subscription: { unsubscribe: () => {} } } }
  })
  sb.auth.signUp.mockReset()
})

describe('after sign-in on a sign-in page', () => {
  it('goes back to the pet', async () => {
    at('/auth/login?redirect=%2Fpet%2FAB12CD')
    await mount()
    await signIn()
    expect(nav.replace).toHaveBeenCalledWith('/pet/AB12CD')
  })

  it('goes back to a family invite', async () => {
    at('/auth/register?redirect=%2Fgroups%2Fjoin%2FABC123')
    await mount()
    await signIn()
    expect(nav.replace).toHaveBeenCalledWith('/groups/join/ABC123')
  })

  it('goes home for other sites and unlisted pages', async () => {
    at('/auth/login')
    await mount()
    for (const bad of ['%2F%2Fevil.example', 'https%3A%2F%2Fevil.example', '%2F%5Cevil.example', '%2Fadmin']) {
      nav.replace.mockReset()
      at(`/auth/phone?redirect=${bad}`)
      await signIn()
      expect(nav.replace).toHaveBeenCalledWith('/')
    }
  })

  it('leaves /auth/callback to finish and navigate on its own', async () => {
    at('/auth/callback?code=c1')
    await mount()
    await signIn()
    expect(nav.replace).not.toHaveBeenCalled()
    expect(nav.push).not.toHaveBeenCalled()
  })

  it("doesn't move someone who signed in on a normal page", async () => {
    at('/pet/AB12CD')
    await mount()
    await signIn()
    expect(nav.replace).not.toHaveBeenCalled()
  })
})

describe('signUpWithEmail', () => {
  it('sends the confirmation link back through /auth/callback to the pet', async () => {
    at('/auth/register?redirect=%2Fpet%2FAB12CD')
    sb.auth.signUp.mockResolvedValue({ data: { user: { id: 'u', identities: [{ id: 'i' }] }, session: null }, error: null })
    await mount()
    let result: any
    await act(async () => {
      result = await ctx.signUpWithEmail('mom@example.com', 'hunter222', 'Mom', '/pet/AB12CD')
    })
    expect(sb.auth.signUp).toHaveBeenCalledWith({
      email: 'mom@example.com',
      password: 'hunter222',
      options: {
        data: { name: 'Mom' },
        emailRedirectTo: `${window.location.origin}/auth/callback?redirect=%2Fpet%2FAB12CD`,
      },
    })
    expect(result).toEqual({ session: null, alreadyRegistered: false })
  })

  it('never puts another site in the confirmation link', async () => {
    sb.auth.signUp.mockResolvedValue({ data: { user: { id: 'u', identities: [{ id: 'i' }] }, session: null }, error: null })
    at('/auth/register')
    await mount()
    await act(async () => {
      await ctx.signUpWithEmail('mom@example.com', 'hunter222', 'Mom', '//evil.example')
    })
    expect(sb.auth.signUp.mock.calls[0][0].options.emailRedirectTo).toBe(`${window.location.origin}/auth/callback`)
  })

  it('reports an email that already has an account (no identities, no email sent)', async () => {
    sb.auth.signUp.mockResolvedValue({ data: { user: { id: 'u', identities: [] }, session: null }, error: null })
    at('/auth/register')
    await mount()
    let result: any
    await act(async () => {
      result = await ctx.signUpWithEmail('mom@example.com', 'hunter222', 'Mom')
    })
    expect(result).toEqual({ session: null, alreadyRegistered: true })
  })

  it('returns the session when there is no email to confirm', async () => {
    const session = { user: { id: 'u' } }
    sb.auth.signUp.mockResolvedValue({ data: { user: { id: 'u', identities: [{ id: 'i' }] }, session }, error: null })
    at('/auth/register')
    await mount()
    let result: any
    await act(async () => {
      result = await ctx.signUpWithEmail('mom@example.com', 'hunter222', 'Mom')
    })
    expect(result).toEqual({ session, alreadyRegistered: false })
  })
})
