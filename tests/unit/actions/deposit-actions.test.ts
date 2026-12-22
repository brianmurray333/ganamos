import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createMockCookieStore } from '@/tests/mocks'

/**
 * Deposits (app/actions/lightning-actions.ts): createDepositInvoice and
 * checkDepositStatus against a small stateful in-memory database.
 *
 * Parent and child accounts have been attacked before, so most of this file
 * is written as attacks: forged account ids, someone else's invoice, replays
 * and races, unpaid or odd invoices, unlinked or deleted kids. The rules being
 * checked are listed at the top of lightning-actions.ts.
 *
 * Replaces deposit-invoice.test.ts, create-deposit-invoice.test.ts and
 * check-deposit-status.test.ts, which pinned the old call sequence (including
 * the "no session: trust the userId argument" path this change removes).
 */

const mockCookieStore = createMockCookieStore()
vi.mock('next/headers', () => ({ cookies: vi.fn(() => Promise.resolve(mockCookieStore)) }))
vi.mock('@/lib/lightning', () => ({ checkInvoice: vi.fn(), createInvoice: vi.fn(), payInvoice: vi.fn() }))
vi.mock('@/lib/transaction-emails', () => ({ sendBitcoinReceivedEmail: vi.fn(() => Promise.resolve({ success: true })) }))
vi.mock('@/lib/sms-alerts', () => ({ alertLargeDeposit: vi.fn(() => Promise.resolve()) }))
vi.mock('@/lib/safety-caps', () => ({ checkBalanceCap: vi.fn(), sendCapViolationEmail: vi.fn(() => Promise.resolve()) }))
vi.mock('@/lib/rate-limiter', () => ({ checkRateLimit: vi.fn(() => ({ allowed: true })) }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

import { checkDepositStatus, createDepositInvoice } from '@/app/actions/lightning-actions'
import { checkInvoice, createInvoice } from '@/lib/lightning'
import { createServerSupabaseClient } from '@/lib/supabase'
import { checkBalanceCap, sendCapViolationEmail } from '@/lib/safety-caps'
import { checkRateLimit } from '@/lib/rate-limiter'
import { sendBitcoinReceivedEmail } from '@/lib/transaction-emails'
import { revalidatePath } from 'next/cache'

const PARENT = 'parent-1'
const KID = 'kid-1'
const OTHER_PARENT = 'parent-2'
const OTHER_KID = 'kid-2'
const STRANGER = 'stranger-1'
const R_HASH = 'a1b2c3d4e5f6789012345678901234567890abcdef1234567890abcdef123456'
const TX_ID = 'tx-deposit-1'
const DEPOSIT = 1000

type Row = Record<string, any>
type Tables = Record<string, Row[]>

/**
 * Minimal stateful stand-in for the Supabase query builder: the select/eq/
 * limit/single, update and insert chains the actions use, plus credit_deposit
 * with the SQL function's semantics. Every operation yields, optionally with
 * extra latency, so concurrent calls really interleave.
 */
function createFakeDb(initial: Tables) {
  const tables: Tables = JSON.parse(JSON.stringify(initial))
  const opts = {
    sessionUser: PARENT as string | null,
    latency: (_table: string, _op: string, _columns: string) => 0,
    failCredit: false,
    // Balance limit the locked credit enforces (check_balance_cap's hard cap)
    capLimit: Infinity,
    // Kids removed by a parent (the remove-kid migration's table); null: no such table
    removedKids: null as null | Record<string, string>,
    failInsert: null as null | { message: string },
  }
  const matches = (row: Row, filters: [string, any][]) => filters.every(([c, v]) => row[c] === v)
  const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

  function builder(table: string) {
    const filters: [string, any][] = []
    let op: 'select' | 'update' | 'insert' = 'select'
    let payload: any
    let columns = '*'
    let limit = Infinity
    const run = async () => {
      await wait(opts.latency(table, op, columns))
      const rows = (tables[table] ||= [])
      if (op === 'insert') {
        if (opts.failInsert) return { data: null, error: opts.failInsert }
        rows.push(...(Array.isArray(payload) ? payload : [payload]))
        return { data: payload, error: null }
      }
      if (op === 'update') {
        rows.filter(r => matches(r, filters)).forEach(r => Object.assign(r, payload))
        return { data: null, error: null }
      }
      return { data: rows.filter(r => matches(r, filters)).slice(0, limit).map(r => ({ ...r })), error: null }
    }
    const q: any = {
      select: (cols: string = '*') => { if (op === 'select') columns = cols; return q },
      eq: (col: string, val: any) => { filters.push([col, val]); return q },
      limit: (n: number) => { limit = n; return q },
      update: (p: Row) => { op = 'update'; payload = p; return q },
      insert: (p: Row) => { op = 'insert'; payload = p; return q },
      single: async () => {
        const { data, error } = await run()
        if (error) return { data: null, error }
        return Array.isArray(data) && data.length === 1 ? { data: data[0], error: null } : { data: null, error: { code: 'PGRST116' } }
      },
      then: (resolve: any, reject: any) => run().then(resolve, reject),
    }
    return q
  }

  // Same as SQL credit_deposit: only this owner's pending deposit, flipped and
  // credited in one step (no yield between check and write). NULL if not pending.
  async function creditDeposit(a: { p_transaction_id: string; p_user_id: string; p_amount: number }) {
    await wait(opts.latency('rpc', 'credit_deposit', ''))
    if (a.p_amount == null || a.p_amount < 0) return { data: null, error: { message: 'invalid_amount' } }
    const tx = tables.transactions.find(
      t => t.id === a.p_transaction_id && t.user_id === a.p_user_id && t.type === 'deposit' && t.status === 'pending',
    )
    if (!tx) return { data: null, error: null }
    const profile = tables.profiles.find(p => p.id === a.p_user_id)
    if (!profile || opts.failCredit) return { data: null, error: { message: 'profile_not_found' } }
    tx.status = 'completed'
    tx.amount = a.p_amount
    profile.balance = (profile.balance || 0) + a.p_amount
    return { data: profile.balance, error: null }
  }

  // Same as SQL credit_deposit_checked: the owner from the row, with the owner
  // locked (one step, no yield): still pending, owner live, under the cap,
  // then credit_deposit.
  async function creditDepositChecked(a: { p_transaction_id: string; p_amount: number }) {
    await wait(opts.latency('rpc', 'credit_deposit_checked', ''))
    if (a.p_amount == null || a.p_amount <= 0) return { data: null, error: { message: 'invalid_amount' } }
    const row = tables.transactions.find(t => t.id === a.p_transaction_id)
    const owner = row && tables.profiles.find(p => p.id === row.user_id)
    if (!row || !owner || row.type !== 'deposit') return { data: { result: 'not_found' }, error: null }
    if (row.status === 'completed') return { data: { result: 'already' }, error: null }
    if (row.status !== 'pending') return { data: { result: 'not_found' }, error: null }
    const live = (p: Row | undefined) => !!p && (p.status == null || p.status === 'active') && !p.deleted_at
    let receiver = owner
    let next = (owner.balance || 0) + a.p_amount
    if (!live(owner)) {
      const parentId = opts.removedKids?.[owner.id]
      const parent = parentId ? tables.profiles.find(p => p.id === parentId) : undefined
      if (!parent || !live(parent)) return { data: { result: 'owner_inactive' }, error: null }
      receiver = parent
      next = (parent.balance || 0) + (owner.balance || 0) + a.p_amount
    }
    if (next > opts.capLimit) {
      const first = row.held_reason !== 'balance_cap'
      row.held_reason = 'balance_cap'
      return { data: { result: 'capped', first, receiver: receiver.id, attempted: next, limit: opts.capLimit }, error: null }
    }
    if (opts.failCredit) return { data: null, error: { message: 'profile_not_found' } }
    row.status = 'completed'
    row.amount = a.p_amount
    owner.balance = (owner.balance || 0) + a.p_amount
    if (receiver !== owner) {
      // credit_deposit's hand-on (remove-kid migration)
      receiver.balance = (receiver.balance || 0) + owner.balance
      owner.balance = 0
    }
    return { data: { result: 'credited', balance: owner.balance, user_id: owner.id, receiver: receiver.id }, error: null }
  }

  const client = {
    auth: {
      getUser: vi.fn(async () => ({ data: { user: opts.sessionUser ? { id: opts.sessionUser } : null }, error: null })),
      // Must never be used for deciding who is asking
      getSession: vi.fn(async () => { throw new Error('getSession must not be used') }),
    },
    from: vi.fn((table: string) => builder(table)),
    rpc: vi.fn((fn: string, args: any) =>
      fn === 'credit_deposit' ? creditDeposit(args) : fn === 'credit_deposit_checked' ? creditDepositChecked(args) : Promise.resolve({ data: null, error: { message: `unexpected rpc ${fn}` } }),
    ),
  }
  return { tables, opts, client }
}

function seed(tx: Partial<Row> = {}, extra: Partial<Tables> = {}): Tables {
  return {
    profiles: [
      { id: PARENT, balance: 5000, email: 'parent@example.com', name: 'Parent', status: 'active' },
      { id: KID, balance: 200, email: 'kid-1@ganamos.app', name: 'Kid', status: 'active' },
      { id: OTHER_PARENT, balance: 7000, email: 'other@example.com', name: 'Other', status: 'active' },
      { id: OTHER_KID, balance: 50, email: 'kid-2@ganamos.app', name: 'Kid2', status: 'active' },
      { id: STRANGER, balance: 10, email: 's@example.com', name: 'Stranger', status: null },
    ],
    connected_accounts: [
      { primary_user_id: PARENT, connected_user_id: KID },
      { primary_user_id: OTHER_PARENT, connected_user_id: OTHER_KID },
    ],
    transactions: [
      { id: TX_ID, user_id: KID, type: 'deposit', amount: DEPOSIT, status: 'pending', r_hash_str: R_HASH, created_by: PARENT, ...tx },
    ],
    activities: [],
    ...extra,
  }
}

const settled = (amountPaid: any = String(DEPOSIT), extra: Row = {}) =>
  ({ success: true, settled: true, amountPaid, state: 'SETTLED', ...extra }) as any
const unsettled = () => ({ success: true, settled: false, amountPaid: '0', state: 'OPEN' }) as any

let db: ReturnType<typeof createFakeDb>
const bal = (id: string) => db.tables.profiles.find(p => p.id === id)!.balance
const tx = () => db.tables.transactions.find(t => t.id === TX_ID)!
const activities = () => db.tables.activities.filter(a => a.type === 'deposit')
const balances = () => Object.fromEntries(db.tables.profiles.map(p => [p.id, p.balance]))
function useDb(initial: Tables, sessionUser: string | null = PARENT) {
  db = createFakeDb(initial)
  db.opts.sessionUser = sessionUser
  vi.mocked(createServerSupabaseClient).mockReturnValue(db.client as any)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  process.env.SUPABASE_SECRET_API_KEY = 'mock-secret-api-key'
  vi.mocked(checkBalanceCap).mockResolvedValue({ allowed: true, capLevel: 'none' } as any)
  vi.mocked(checkInvoice).mockResolvedValue(settled())
  vi.mocked(createInvoice).mockResolvedValue({ success: true, paymentRequest: 'lnbc1...', rHash: R_HASH } as any)
  useDb(seed())
})

describe('createDepositInvoice', () => {
  const newRows = () => db.tables.transactions.filter(t => t.id !== TX_ID)

  it('makes an invoice for your own account', async () => {
    useDb(seed({}, { transactions: [] }))
    const r = await createDepositInvoice(500, PARENT)
    expect(r).toMatchObject({ success: true, paymentRequest: 'lnbc1...', rHash: R_HASH })
    expect(db.tables.transactions).toEqual([
      expect.objectContaining({ user_id: PARENT, type: 'deposit', amount: 500, status: 'pending', r_hash_str: R_HASH, memo: 'Deposit 500 sats to Ganamos!' }),
    ])
  })

  it('makes an invoice for your active kid ("viewing as"), recorded on the kid', async () => {
    useDb(seed({}, { transactions: [] }))
    const r = await createDepositInvoice(0, KID)
    expect(r.success).toBe(true)
    // Recorded on the kid; who made it is kept, which marks it as a new-rules row
    expect(db.tables.transactions[0]).toMatchObject({ user_id: KID, amount: 0, memo: 'Deposit to Ganamos!', created_by: PARENT })
  })

  it('is rate-limited per signed-in user, before the node is asked', async () => {
    useDb(seed({}, { transactions: [] }))
    vi.mocked(checkRateLimit).mockReturnValueOnce({ allowed: false } as any)
    expect(await createDepositInvoice(100, PARENT)).toMatchObject({ success: false, error: expect.stringMatching(/Too many/) })
    expect(checkRateLimit).toHaveBeenCalledWith(`deposit-invoice:${PARENT}`, expect.anything())
    expect(createInvoice).not.toHaveBeenCalled()
    expect(db.tables.transactions).toEqual([])
  })

  it('converts a binary payment hash to hex', async () => {
    useDb(seed({}, { transactions: [] }))
    vi.mocked(createInvoice).mockResolvedValue({ success: true, paymentRequest: 'lnbc', rHash: Buffer.from(R_HASH, 'hex') } as any)
    const r = await createDepositInvoice(100, PARENT)
    expect(r).toMatchObject({ success: true, rHash: R_HASH })
  })

  describe('attacks', () => {
    it('refuses with no session, whatever userId is passed (no "trust the argument" fallback)', async () => {
      useDb(seed(), null)
      for (const id of [PARENT, KID, OTHER_KID, STRANGER]) {
        expect(await createDepositInvoice(100, id)).toMatchObject({ success: false, error: 'Not authenticated' })
      }
      expect(createInvoice).not.toHaveBeenCalled()
      expect(newRows()).toHaveLength(0)
    })

    it.each([
      ["another parent's kid", OTHER_KID],
      ['another parent', OTHER_PARENT],
      ['an unrelated adult', STRANGER],
      ['a made-up id', 'no-such-user'],
    ])('refuses an invoice for %s', async (_label, target) => {
      const r = await createDepositInvoice(100, target)
      expect(r).toMatchObject({ success: false, error: expect.stringMatching(/Unauthorized/) })
      expect(createInvoice).not.toHaveBeenCalled()
      expect(newRows()).toHaveLength(0)
    })

    it('refuses a kid making an invoice for their parent', async () => {
      useDb(seed(), KID)
      expect(await createDepositInvoice(100, PARENT)).toMatchObject({ success: false })
      expect(createInvoice).not.toHaveBeenCalled()
    })

    it.each(['deleted', 'suspended'])('refuses an invoice for a %s kid', async status => {
      db.tables.profiles.find(p => p.id === KID)!.status = status
      expect(await createDepositInvoice(100, KID)).toMatchObject({ success: false })
      expect(createInvoice).not.toHaveBeenCalled()
    })

    it('refuses when the signed-in account itself is deleted', async () => {
      db.tables.profiles.find(p => p.id === PARENT)!.status = 'deleted'
      expect(await createDepositInvoice(100, PARENT)).toMatchObject({ success: false })
      expect(await createDepositInvoice(100, KID)).toMatchObject({ success: false })
      expect(createInvoice).not.toHaveBeenCalled()
    })

    it.each([-1, 1.5, NaN, Infinity, '100' as any, null as any])('refuses an invalid amount (%s)', async amount => {
      expect(await createDepositInvoice(amount, PARENT)).toMatchObject({ success: false, error: 'Invalid amount' })
      expect(createInvoice).not.toHaveBeenCalled()
    })
  })

  it('reports a Lightning error without storing anything', async () => {
    useDb(seed({}, { transactions: [] }))
    vi.mocked(createInvoice).mockResolvedValue({ success: false, error: 'node down' } as any)
    expect(await createDepositInvoice(100, PARENT)).toMatchObject({ success: false, error: 'Failed to create invoice' })
    expect(db.tables.transactions).toHaveLength(0)
  })

  it('reports a database error', async () => {
    useDb(seed({}, { transactions: [] }))
    db.opts.failInsert = { message: 'insert failed' }
    expect(await createDepositInvoice(100, PARENT)).toMatchObject({ success: false })
  })
})

describe('checkDepositStatus', () => {
  it("credits a kid's deposit checked by their parent (the \"viewing as\" bug), to the kid only", async () => {
    const before = balances()
    const r = await checkDepositStatus(R_HASH)
    expect(r).toMatchObject({ success: true, settled: true, amount: DEPOSIT, newBalance: before[KID] + DEPOSIT })
    expect(balances()).toEqual({ ...before, [KID]: before[KID] + DEPOSIT })
    expect(tx()).toMatchObject({ status: 'completed', amount: DEPOSIT })
    expect(activities()).toEqual([expect.objectContaining({ user_id: KID, related_id: TX_ID })])
    // The owner isn't even passed: the locked credit reads it from the row
    expect(db.client.rpc).toHaveBeenCalledWith('credit_deposit_checked', { p_transaction_id: TX_ID, p_amount: DEPOSIT })
    expect(revalidatePath).toHaveBeenCalledWith('/wallet')
    // A @ganamos.app kid gets no email
    expect(sendBitcoinReceivedEmail).not.toHaveBeenCalled()
  })

  it("credits a parent's own deposit, and emails them", async () => {
    useDb(seed({ user_id: PARENT }))
    expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: true, settled: true })
    expect(bal(PARENT)).toBe(5000 + DEPOSIT)
    expect(sendBitcoinReceivedEmail).toHaveBeenCalledWith(expect.objectContaining({ toEmail: 'parent@example.com', amountSats: DEPOSIT }))
  })

  it('a kid with their own login can check their own deposit', async () => {
    useDb(seed(), KID)
    expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: true, settled: true })
    expect(bal(KID)).toBe(200 + DEPOSIT)
  })

  it('does nothing while the invoice is unpaid', async () => {
    vi.mocked(checkInvoice).mockResolvedValue(unsettled())
    const before = balances()
    expect(await checkDepositStatus(R_HASH)).toEqual({ success: true, settled: false })
    expect(balances()).toEqual(before)
    expect(tx().status).toBe('pending')
  })

  it('reports a node error without crediting', async () => {
    vi.mocked(checkInvoice).mockResolvedValue({ success: false, error: 'node down' } as any)
    const before = balances()
    expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: false, error: 'Failed to check invoice status' })
    expect(balances()).toEqual(before)
  })

  it('stops at the balance cap (on the kid): says "blocked", not received, and leaves the deposit pending', async () => {
    db.opts.capLimit = 200 + DEPOSIT - 1 // the kid's balance + this deposit is one over
    const before = balances()
    const r: any = await checkDepositStatus(R_HASH)
    expect(r).toMatchObject({ success: false, settled: false, blocked: true })
    expect(r.error).toMatch(/balance limit/)
    expect(balances()).toEqual(before)
    expect(tx().status).toBe('pending')
    // The admin is told once, not on every retry
    expect(sendCapViolationEmail).toHaveBeenCalledTimes(1)
    expect(sendCapViolationEmail).toHaveBeenCalledWith(expect.objectContaining({ userId: KID, capLevel: 'hard' }))
    await checkDepositStatus(R_HASH)
    await checkDepositStatus(R_HASH)
    expect(sendCapViolationEmail).toHaveBeenCalledTimes(1)
  })

  it('the cap is per account: the parent being near it does not block the kid', async () => {
    db.opts.capLimit = 5000 // parent is at it already; the kid is far below
    expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: true, settled: true })
    expect(bal(KID)).toBe(200 + DEPOSIT)
  })

  it('two different paid invoices checked at once cannot both pass the cap', async () => {
    const R2 = 'b'.repeat(64)
    useDb(seed({}, {}))
    db.tables.transactions.push({ id: 'tx-2', user_id: KID, type: 'deposit', amount: DEPOSIT, status: 'pending', r_hash_str: R2, created_by: PARENT })
    db.opts.capLimit = 200 + DEPOSIT // room for exactly one
    db.opts.latency = () => 1
    const results: any[] = await Promise.all([checkDepositStatus(R_HASH), checkDepositStatus(R2)])
    expect(results.filter(r => r.success && r.settled)).toHaveLength(1)
    expect(results.filter(r => r.blocked)).toHaveLength(1)
    expect(bal(KID)).toBe(200 + DEPOSIT)
  })

  it('a kid deleted between the access check and the credit is not credited (re-checked under the lock)', async () => {
    // Passed the access check; the kid is removed just as the credit starts
    db.opts.latency = (_t, op) => {
      if (op === 'credit_deposit_checked') db.tables.profiles.find(p => p.id === KID)!.status = 'deleted'
      return 0
    }
    const r: any = await checkDepositStatus(R_HASH)
    expect(checkInvoice).toHaveBeenCalled()
    expect(r.success).toBe(false)
    expect(bal(KID)).toBe(200)
    expect(tx().status).toBe('pending')
  })

  it('leaves the deposit retryable when the credit fails, then credits once', async () => {
    db.opts.failCredit = true
    expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: false, error: 'Failed to update balance' })
    expect(tx().status).toBe('pending')
    expect(activities()).toHaveLength(0)
    db.opts.failCredit = false
    expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: true, settled: true })
    await checkDepositStatus(R_HASH)
    expect(bal(KID)).toBe(200 + DEPOSIT)
    expect(activities()).toHaveLength(1)
  })

  describe('attacks', () => {
    it('refuses without a session, without asking the node', async () => {
      useDb(seed(), null)
      expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: false, error: 'Not authenticated' })
      expect(checkInvoice).not.toHaveBeenCalled()
      expect(tx().status).toBe('pending')
    })

    it.each([
      ['another parent', OTHER_PARENT],
      ["another parent's kid", OTHER_KID],
      ['an unrelated adult', STRANGER],
    ])("%s checking the kid's paid invoice: no credit anywhere, and the same answer as a missing invoice", async (_l, caller) => {
      useDb(seed(), caller)
      const before = balances()
      const theirs = await checkDepositStatus(R_HASH)
      const missing = await checkDepositStatus('f'.repeat(64))
      expect(theirs).toEqual(missing)
      expect(theirs).toEqual({ success: false, error: 'Transaction not found or already processed' })
      expect(checkInvoice).not.toHaveBeenCalled()
      expect(balances()).toEqual(before)
      expect(tx().status).toBe('pending')
    })

    it("a kid can't check their parent's invoice", async () => {
      useDb(seed({ user_id: PARENT }), KID)
      const before = balances()
      expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: false })
      expect(balances()).toEqual(before)
    })

    it("someone else's completed deposit looks the same as a missing one (no amount leaked)", async () => {
      useDb(seed({ status: 'completed' }), STRANGER)
      expect(await checkDepositStatus(R_HASH)).toEqual({ success: false, error: 'Transaction not found or already processed' })
    })

    it('rejects malformed payment hashes without touching the database or node', async () => {
      for (const h of ['', 'abc', R_HASH + '00', 'z'.repeat(64), null as any, { a: 1 } as any]) {
        expect(await checkDepositStatus(h)).toMatchObject({ success: false })
      }
      expect(db.client.from).not.toHaveBeenCalled()
      expect(checkInvoice).not.toHaveBeenCalled()
    })

    it('replay: checking a credited invoice again credits nothing more', async () => {
      await checkDepositStatus(R_HASH)
      const again = await checkDepositStatus(R_HASH)
      expect(again).toMatchObject({ success: true, settled: true, amount: DEPOSIT, newBalance: null })
      expect(bal(KID)).toBe(200 + DEPOSIT)
      expect(activities()).toHaveLength(1)
    })

    it('race: two tabs checking at once credit once', async () => {
      const results = await Promise.all([checkDepositStatus(R_HASH), checkDepositStatus(R_HASH)])
      expect(bal(KID)).toBe(200 + DEPOSIT)
      expect(activities()).toHaveLength(1)
      expect(results.filter(r => r.success && r.newBalance != null)).toHaveLength(1)
    })

    it('race: two parents checking at once (one with a slow balance read) credit once, to the kid', async () => {
      useDb(seed({}, {
        connected_accounts: [
          { primary_user_id: PARENT, connected_user_id: KID },
          { primary_user_id: OTHER_PARENT, connected_user_id: KID },
        ],
      }))
      let reads = 0
      db.opts.latency = (table, op, cols) => (table === 'profiles' && op === 'select' && cols === 'balance' && ++reads === 2 ? 25 : 0)
      const asParent = checkDepositStatus(R_HASH)
      db.opts.sessionUser = OTHER_PARENT
      const asOther = checkDepositStatus(R_HASH)
      await Promise.all([asParent, asOther])
      expect(bal(KID)).toBe(200 + DEPOSIT)
      expect(bal(PARENT)).toBe(5000)
      expect(bal(OTHER_PARENT)).toBe(7000)
      expect(activities()).toHaveLength(1)
    })

    it('credits what the node says was paid, not the amount the invoice was made for', async () => {
      vi.mocked(checkInvoice).mockResolvedValue(settled('1500'))
      await checkDepositStatus(R_HASH)
      expect(bal(KID)).toBe(200 + 1500)
      expect(tx().amount).toBe(1500)
    })

    it.each([
      ['zero', '0'],
      ['missing', undefined],
      ['negative', '-5'],
      ['not a number', 'abc'],
      ['fractional', '10.5'],
      ['huge', '99999999999999999999'],
    ])('a settled invoice with a %s paid amount is not credited (no fallback to the requested amount)', async (_l, amt) => {
      const inv = settled()
      if (amt === undefined) delete inv.amountPaid
      else inv.amountPaid = amt
      vi.mocked(checkInvoice).mockResolvedValue(inv)
      const before = balances()
      expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: false })
      expect(balances()).toEqual(before)
      expect(tx().status).toBe('pending')
    })

    it.each(['CANCELED', 'OPEN', 'ACCEPTED'])('settled=true but state %s is not credited', async state => {
      vi.mocked(checkInvoice).mockResolvedValue(settled(String(DEPOSIT), { state }))
      const before = balances()
      expect(await checkDepositStatus(R_HASH)).toEqual({ success: true, settled: false })
      expect(balances()).toEqual(before)
    })

    it.each(['failed', 'expired'])('a %s deposit row is never credited', async status => {
      useDb(seed({ status }))
      const before = balances()
      expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: false })
      expect(checkInvoice).not.toHaveBeenCalled()
      expect(balances()).toEqual(before)
    })

    it('a non-deposit row with the same hash is ignored', async () => {
      useDb(seed({ type: 'withdrawal' }))
      expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: false })
      expect(checkInvoice).not.toHaveBeenCalled()
    })

    it('two deposit rows with the same hash: refused', async () => {
      db.tables.transactions.push({ id: 'tx-dup', user_id: PARENT, type: 'deposit', amount: 5, status: 'pending', r_hash_str: R_HASH })
      const before = balances()
      expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: false })
      expect(checkInvoice).not.toHaveBeenCalled()
      expect(balances()).toEqual(before)
    })

    it('kid unlinked from the parent before the check: not credited, left pending', async () => {
      db.tables.connected_accounts = []
      const before = balances()
      expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: false })
      expect(balances()).toEqual(before)
      expect(tx().status).toBe('pending')
    })

    it('a kid with a deleted_at stamp (status still active) is not credited', async () => {
      db.tables.profiles.find(p => p.id === KID)!.deleted_at = '2026-12-22T00:00:00Z'
      const before = balances()
      expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: false })
      expect(await createDepositInvoice(100, KID)).toMatchObject({ success: false })
      expect(balances()).toEqual(before)
      expect(tx().status).toBe('pending')
    })

    it.each(['deleted', 'suspended'])('%s kid at check time: not credited, left pending for manual handling', async status => {
      db.tables.profiles.find(p => p.id === KID)!.status = status
      const before = balances()
      expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: false })
      expect(checkInvoice).not.toHaveBeenCalled()
      expect(balances()).toEqual(before)
      expect(tx().status).toBe('pending')
    })

    it("the parent checking never gets the kid's sats, even with a cap or a credit error", async () => {
      db.opts.capLimit = 0
      await checkDepositStatus(R_HASH)
      db.opts.capLimit = Infinity
      db.opts.failCredit = true
      await checkDepositStatus(R_HASH)
      expect(bal(PARENT)).toBe(5000)
      db.opts.failCredit = false
      await checkDepositStatus(R_HASH)
      expect(bal(PARENT)).toBe(5000)
      expect(bal(KID)).toBe(200 + DEPOSIT)
    })

    it('a deposit made before the new rules: the parent may not check it (no node call, no credit)', async () => {
      useDb(seed({ created_by: undefined }), PARENT)
      const before = balances()
      expect(await checkDepositStatus(R_HASH)).toEqual({ success: false, error: 'Transaction not found or already processed' })
      expect(checkInvoice).not.toHaveBeenCalled()
      expect(balances()).toEqual(before)
      expect(tx().status).toBe('pending')
    })

    it.each([undefined, null, ''])('a deposit with created_by %s counts as old (parent refused)', async created_by => {
      useDb(seed({ created_by }), PARENT)
      expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: false })
      expect(checkInvoice).not.toHaveBeenCalled()
    })

    it('a deposit made before the new rules: the account itself may still check it', async () => {
      useDb(seed({ created_by: undefined }), KID)
      expect(await checkDepositStatus(R_HASH)).toMatchObject({ success: true, settled: true })
      expect(bal(KID)).toBe(200 + DEPOSIT)
    })

    it('never uses getSession (unverified) to decide who is asking', async () => {
      await checkDepositStatus(R_HASH)
      await createDepositInvoice(100, KID)
      expect(db.client.auth.getSession).not.toHaveBeenCalled()
      expect(db.client.auth.getUser).toHaveBeenCalled()
    })
  })
})
