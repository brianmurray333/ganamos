/**
 * Integration: deposits made while a parent is "viewing as" their kid credit
 * the kid, against the real database (credit_deposit, profiles, links). Only
 * the Lightning node and the session are faked.
 *
 * Written as attacks too: someone else checking a kid's paid invoice, a forged
 * owner on create, replays and races, unlinked and deleted kids. See the rules
 * at the top of app/actions/lightning-actions.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { seedUser, seedConnectedAccount, queryOne, queryDB } from './helpers/test-isolation'
import { getServiceClient } from './helpers/db-client'

const state = vi.hoisted(() => ({
  userId: null as string | null,
  // atOnce(): told when a call has read its session
  onGetUser: null as null | (() => void),
  // atOnce(): holds each credit_deposit_checked call until all have arrived
  rpcGate: null as null | (() => Promise<void>),
}))

vi.mock('@/lib/supabase', async () => {
  const { getServiceClient } = await import('./helpers/db-client')
  return {
    createServerSupabaseClient: vi.fn((opts?: { supabaseKey?: string }) => {
      const service = getServiceClient()
      if (opts?.supabaseKey) {
        // The admin client, with atOnce()'s gate in front of the crediting step
        const admin = Object.create(service)
        admin.rpc = (fn: string, ...args: any[]) =>
          state.rpcGate && fn === 'credit_deposit_checked'
            ? state.rpcGate().then(() => (service.rpc as any)(fn, ...args))
            : (service.rpc as any)(fn, ...args)
        return admin
      }
      // The cookie client: only its verified user matters to these actions
      const c = Object.create(service)
      c.auth = {
        getUser: async () => {
          const id = state.userId
          state.onGetUser?.()
          return { data: { user: id ? { id } : null }, error: null }
        },
        getSession: async () => { throw new Error('getSession must not be used') },
      }
      return c
    }),
  }
})
vi.mock('next/headers', () => ({ cookies: vi.fn(async () => ({})) }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/transaction-emails', () => ({ sendBitcoinReceivedEmail: vi.fn(async () => ({ success: true })) }))
vi.mock('@/lib/sms-alerts', () => ({ alertLargeDeposit: vi.fn(async () => {}) }))
vi.mock('@/lib/lightning', () => ({ createInvoice: vi.fn(), checkInvoice: vi.fn(), payInvoice: vi.fn() }))

import { createDepositInvoice, checkDepositStatus } from '@/app/actions/lightning-actions'
import { createInvoice, checkInvoice } from '@/lib/lightning'
import { settlePendingDeposits } from '@/lib/deposit-settlement'
import { getAnonClient, getAuthenticatedClient } from './helpers/db-client'
import { getPool } from '../setup-db'

const hash = () => crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '')
const balance = async (id: string) => Number((await queryOne<{ balance: number }>('SELECT balance FROM profiles WHERE id = $1', [id]))!.balance)
const paid = (amount: number) =>
  vi.mocked(checkInvoice).mockResolvedValue({ success: true, settled: true, amountPaid: String(amount), state: 'SETTLED' } as any)

async function family() {
  const parent = await seedUser({ balance: 5000 })
  const kid = await seedUser({ balance: 200 })
  await seedConnectedAccount(parent.id, kid.id)
  return { parent, kid }
}

/** The parent, viewing as the kid, makes an invoice for the kid. */
async function kidInvoice(parentId: string, kidId: string, amount = 1000) {
  const rHash = hash()
  vi.mocked(createInvoice).mockResolvedValue({ success: true, paymentRequest: 'lnbc' + rHash.slice(0, 8), rHash } as any)
  state.userId = parentId
  const r = await createDepositInvoice(amount, kidId)
  expect(r).toMatchObject({ success: true, rHash })
  return rHash
}

/**
 * Several deposit checks whose crediting steps (credit_deposit_checked) reach
 * the database at the same moment, each as its own signed-in user.
 *
 * The calls start one at a time: each waits until the one before has read its
 * session. Started together, vitest can hand one of them the real next/headers
 * instead of the mock (its module mocker shares one import stack between
 * concurrent dynamic import()s of the same module), and that call fails closed
 * as "Not authenticated" before it reaches the database. Then they are held at
 * credit_deposit_checked until all have arrived, and let go together.
 * Returns the results and whether all of them did arrive at the gate.
 */
async function atOnce(calls: Array<{ userId: string; rHash: string }>) {
  let arrived = 0
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  // A call that never gets there must not hang the test: its result shows why
  const timer = setTimeout(release, 5000)
  state.rpcGate = () => {
    if (++arrived === calls.length) release()
    return gate
  }
  try {
    const pending: Promise<any>[] = []
    for (const c of calls) {
      state.userId = c.userId
      const signedIn = new Promise<void>(r => { state.onGetUser = r })
      const p = checkDepositStatus(c.rHash)
      pending.push(p)
      await Promise.race([signedIn, p])
    }
    const results: any[] = await Promise.all(pending)
    return { results, allAtGate: arrived === calls.length }
  } finally {
    clearTimeout(timer)
    state.rpcGate = null
    state.onGetUser = null
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  state.userId = null
  state.onGetUser = null
  state.rpcGate = null
})

describe('deposits while viewing as a kid (real database)', () => {
  it("credits the kid, not the parent, exactly once", async () => {
    const { parent, kid } = await family()
    const rHash = await kidInvoice(parent.id, kid.id)
    paid(1000)

    const r = await checkDepositStatus(rHash)
    expect(r).toMatchObject({ success: true, settled: true, amount: 1000, newBalance: 1200 })
    expect(await balance(kid.id)).toBe(1200)
    expect(await balance(parent.id)).toBe(5000)
    const tx = await queryOne<any>('SELECT user_id, status, amount FROM transactions WHERE r_hash_str = $1', [rHash])
    expect(tx).toMatchObject({ user_id: kid.id, status: 'completed', amount: 1000 })

    // Replay
    expect(await checkDepositStatus(rHash)).toMatchObject({ success: true, settled: true, newBalance: null })
    expect(await balance(kid.id)).toBe(1200)
  })

  it('two parents checking at the same moment credit once', async () => {
    const { parent, kid } = await family()
    const other = await seedUser({ balance: 0 })
    await seedConnectedAccount(other.id, kid.id)
    const rHash = await kidInvoice(parent.id, kid.id)
    paid(1000)

    const { results, allAtGate } = await atOnce([
      { userId: parent.id, rHash },
      { userId: other.id, rHash },
    ])
    expect(allAtGate).toBe(true)
    // Both are told it's received; only one of them credited it
    expect(results).toEqual(expect.arrayContaining([
      { success: true, settled: true, amount: 1000, newBalance: 1200 },
      { success: true, settled: true, amount: 1000, newBalance: null },
    ]))

    expect(await balance(kid.id)).toBe(1200)
    expect(await balance(parent.id)).toBe(5000)
    expect(await balance(other.id)).toBe(0)
    const rows = await queryDB<any>("SELECT id FROM activities WHERE user_id = $1 AND type = 'deposit'", [kid.id])
    expect(rows).toHaveLength(1)
  })

  it('credits what the node says was paid', async () => {
    const { parent, kid } = await family()
    const rHash = await kidInvoice(parent.id, kid.id, 0)
    paid(321)
    await checkDepositStatus(rHash)
    expect(await balance(kid.id)).toBe(200 + 321)
  })

  it("someone else checking the kid's paid invoice: nothing credited, nothing revealed", async () => {
    const { parent, kid } = await family()
    const stranger = await seedUser({ balance: 0 })
    const rHash = await kidInvoice(parent.id, kid.id)
    paid(1000)

    state.userId = stranger.id
    expect(await checkDepositStatus(rHash)).toEqual({ success: false, error: 'Transaction not found or already processed' })
    expect(checkInvoice).not.toHaveBeenCalled()
    expect(await balance(kid.id)).toBe(200)
    expect(await balance(stranger.id)).toBe(0)
  })

  it("can't make an invoice for someone else's kid", async () => {
    const { kid } = await family()
    const stranger = await seedUser()
    state.userId = stranger.id
    expect(await createDepositInvoice(1000, kid.id)).toMatchObject({ success: false })
    state.userId = null
    expect(await createDepositInvoice(1000, kid.id)).toMatchObject({ success: false, error: 'Not authenticated' })
    expect(createInvoice).not.toHaveBeenCalled()
    const rows = await queryDB<any>("SELECT id FROM transactions WHERE user_id = $1 AND type = 'deposit'", [kid.id])
    expect(rows).toHaveLength(0)
  })

  it('a kid unlinked before the check is not credited; the deposit stays pending', async () => {
    const { parent, kid } = await family()
    const rHash = await kidInvoice(parent.id, kid.id)
    paid(1000)
    await queryDB('DELETE FROM connected_accounts WHERE primary_user_id = $1 AND connected_user_id = $2', [parent.id, kid.id])
    expect(await queryDB('SELECT 1 FROM connected_accounts WHERE primary_user_id = $1 AND connected_user_id = $2', [parent.id, kid.id])).toHaveLength(0)

    expect(await checkDepositStatus(rHash)).toMatchObject({ success: false })
    expect(await balance(kid.id)).toBe(200)
    const tx = await queryOne<any>('SELECT status FROM transactions WHERE r_hash_str = $1', [rHash])
    expect(tx!.status).toBe('pending')
  })

  it('a deleted kid is not credited; the deposit stays pending', async () => {
    const { parent, kid } = await family()
    const rHash = await kidInvoice(parent.id, kid.id)
    paid(1000)
    // As the service role: a plain postgres UPDATE is silently undone by the
    // prevent_status_self_update trigger, which would leave the kid active
    const { error } = await getServiceClient().from('profiles').update({ status: 'deleted' }).eq('id', kid.id)
    expect(error).toBeNull()
    expect((await queryOne<any>('SELECT status FROM profiles WHERE id = $1', [kid.id])).status).toBe('deleted')

    expect(await checkDepositStatus(rHash)).toMatchObject({ success: false })
    expect(checkInvoice).not.toHaveBeenCalled()
    const tx = await queryOne<any>('SELECT status FROM transactions WHERE r_hash_str = $1', [rHash])
    expect(tx!.status).toBe('pending')
    expect(await balance(kid.id)).toBe(200)
    expect(await balance(parent.id)).toBe(5000)
  })

  it("a parent's own deposits still work", async () => {
    const { parent } = await family()
    const rHash = hash()
    vi.mocked(createInvoice).mockResolvedValue({ success: true, paymentRequest: 'lnbc', rHash } as any)
    state.userId = parent.id
    expect(await createDepositInvoice(500, parent.id)).toMatchObject({ success: true })
    paid(500)
    expect(await checkDepositStatus(rHash)).toMatchObject({ success: true, settled: true })
    expect(await balance(parent.id)).toBe(5500)
  })

  it('a deposit made before the new rules: the parent may not check it; the kid still may', async () => {
    const { parent, kid } = await family()
    const rHash = await kidInvoice(parent.id, kid.id)
    // As the old code left it: no created_by
    await queryDB(`UPDATE transactions SET created_by = NULL WHERE r_hash_str = $1`, [rHash])
    paid(1000)

    state.userId = parent.id
    expect(await checkDepositStatus(rHash)).toMatchObject({ success: false })
    expect(checkInvoice).not.toHaveBeenCalled()
    expect(await balance(kid.id)).toBe(200)

    state.userId = kid.id
    expect(await checkDepositStatus(rHash)).toMatchObject({ success: true, settled: true })
    expect(await balance(kid.id)).toBe(1200)
    expect(await balance(parent.id)).toBe(5000)
  })

  it('over the balance cap: "blocked", not received; the deposit stays pending', async () => {
    const parent = await seedUser({ balance: 5000 })
    const kid = await seedUser({ balance: 39_500 })
    await seedConnectedAccount(parent.id, kid.id)
    const rHash = await kidInvoice(parent.id, kid.id)
    paid(1000)
    const r: any = await checkDepositStatus(rHash)
    expect(r).toMatchObject({ success: false, settled: false, blocked: true })
    expect(await balance(kid.id)).toBe(39_500)
    expect((await queryOne<any>('SELECT status FROM transactions WHERE r_hash_str = $1', [rHash]))!.status).toBe('pending')
  })

  it('two paid invoices checked at once cannot both pass the cap (locked in the database)', async () => {
    const parent = await seedUser({ balance: 5000 })
    const kid = await seedUser({ balance: 38_500 })
    await seedConnectedAccount(parent.id, kid.id)
    const a = await kidInvoice(parent.id, kid.id)
    const b = await kidInvoice(parent.id, kid.id)
    paid(1000)
    const { results, allAtGate } = await atOnce([
      { userId: parent.id, rHash: a },
      { userId: parent.id, rHash: b },
    ])
    // Both crediting steps were in the database together
    expect(allAtGate).toBe(true)
    // One is received; the other is "blocked", not received and not an error
    const won = results.findIndex(r => r.success && r.settled)
    expect(won).toBeGreaterThanOrEqual(0)
    expect(results[won]).toEqual({ success: true, settled: true, amount: 1000, newBalance: 39_500 })
    expect(results[1 - won]).toMatchObject({ success: false, settled: false, blocked: true })
    expect(await balance(kid.id)).toBe(39_500)
    // The winner's deposit is completed; the other is not credited and stays
    // pending, held back by the cap
    const tx = async (h: string) => (await queryOne<any>('SELECT status, held_reason FROM transactions WHERE r_hash_str = $1', [h]))!
    expect(await tx([a, b][won])).toMatchObject({ status: 'completed' })
    expect(await tx([a, b][1 - won])).toEqual({ status: 'pending', held_reason: 'balance_cap' })
  })

  it('credit_deposit_checked is server-only', async () => {
    // The grants themselves
    const privs = await queryOne<any>(
      `SELECT has_function_privilege('anon', 'public.credit_deposit_checked(uuid,integer)', 'execute') AS anon,
              has_function_privilege('authenticated', 'public.credit_deposit_checked(uuid,integer)', 'execute') AS authd,
              has_function_privilege('service_role', 'public.credit_deposit_checked(uuid,integer)', 'execute') AS service,
              has_function_privilege('anon', 'public.credit_deposit(uuid,uuid,integer)', 'execute') AS anon_old,
              (SELECT proacl::text FROM pg_proc WHERE proname = 'credit_deposit_checked') AS acl`,
    )
    console.log('[credit_deposit_checked grants]', privs)
    expect(privs).toMatchObject({ anon: false, authd: false, service: true, anon_old: false })

    // And through the API, as a signed-in user and with no session
    const { parent, kid } = await family()
    const rHash = await kidInvoice(parent.id, kid.id)
    const txId = (await queryOne<any>('SELECT id FROM transactions WHERE r_hash_str = $1', [rHash]))!.id
    const asUser = await getAuthenticatedClient(parent.id).rpc('credit_deposit_checked' as any, { p_transaction_id: txId, p_amount: 1 })
    const asAnon = await getAnonClient().rpc('credit_deposit_checked' as any, { p_transaction_id: txId, p_amount: 1 })
    console.log('[credit_deposit_checked via API]', { asUser, asAnon })
    expect(asUser.error).not.toBeNull()
    expect(asAnon.error).not.toBeNull()
    expect((await queryOne<any>('SELECT status FROM transactions WHERE id = $1', [txId]))!.status).toBe('pending')
    expect(await balance(kid.id)).toBe(200)
  })

  it('the cron credits a deposit paid after the screen closed, to the kid, once', async () => {
    const { parent, kid } = await family()
    const rHash = await kidInvoice(parent.id, kid.id)
    // Only this invoice is paid; anything else pending in the test DB is open
    vi.mocked(checkInvoice).mockImplementation(async (h: string) =>
      (h === rHash
        ? { success: true, settled: true, amountPaid: '1000', state: 'SETTLED' }
        : { success: true, settled: false, amountPaid: '0', state: 'OPEN' }) as any,
    )
    await settlePendingDeposits(getServiceClient())
    await settlePendingDeposits(getServiceClient())
    expect(await balance(kid.id)).toBe(1200)
    expect(await balance(parent.id)).toBe(5000)
    expect((await queryOne<any>('SELECT status FROM transactions WHERE r_hash_str = $1', [rHash]))!.status).toBe('completed')
  })

  it("a removed kid's deposit: refused without removed_kids; with it, routed to the parent and capped on the parent", async () => {
    const { parent, kid } = await family()
    const rHash = await kidInvoice(parent.id, kid.id)
    const txId = (await queryOne<any>('SELECT id FROM transactions WHERE r_hash_str = $1', [rHash]))!.id
    const { error } = await getServiceClient().from('profiles').update({ status: 'deleted' }).eq('id', kid.id)
    expect(error).toBeNull()

    // This branch has no removed_kids table (the remove-kid migration adds it): refused
    const plain = await getServiceClient().rpc('credit_deposit_checked' as any, { p_transaction_id: txId, p_amount: 1000 })
    expect(plain.data).toEqual({ result: 'owner_inactive' })

    // With the table and a removal on record, inside a transaction that's rolled back
    const client = await getPool().connect()
    try {
      await client.query('BEGIN')
      await client.query(`CREATE TABLE IF NOT EXISTS public.removed_kids (kid_id uuid PRIMARY KEY, parent_id uuid NOT NULL, removed_at timestamptz NOT NULL DEFAULT now())`)
      await client.query('INSERT INTO public.removed_kids (kid_id, parent_id) VALUES ($1, $2)', [kid.id, parent.id])
      // The parent (5000) is the one checked against the 40,000 cap
      await client.query('UPDATE profiles SET balance = 39500 WHERE id = $1', [parent.id])
      const capped = await client.query('SELECT public.credit_deposit_checked($1, 1000) AS r', [txId])
      expect(capped.rows[0].r).toMatchObject({ result: 'capped', receiver: parent.id, first: true })
      await client.query('UPDATE profiles SET balance = 5000 WHERE id = $1', [parent.id])
      const ok = await client.query('SELECT public.credit_deposit_checked($1, 1000) AS r', [txId])
      expect(ok.rows[0].r).toMatchObject({ result: 'credited', receiver: parent.id, user_id: kid.id })
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
    expect((await queryOne<any>('SELECT status FROM transactions WHERE id = $1', [txId]))!.status).toBe('pending')
  })
})
