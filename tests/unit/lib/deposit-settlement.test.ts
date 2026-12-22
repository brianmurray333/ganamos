import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/lightning', () => ({ checkInvoice: vi.fn() }))
vi.mock('@/lib/transaction-emails', () => ({ sendBitcoinReceivedEmail: vi.fn(() => Promise.resolve({ success: true })) }))
vi.mock('@/lib/sms-alerts', () => ({ alertLargeDeposit: vi.fn(() => Promise.resolve()) }))
vi.mock('@/lib/supabase', () => ({ createServerSupabaseClient: vi.fn() }))
vi.mock('@/lib/safety-caps', () => ({ sendCapViolationEmail: vi.fn(() => Promise.resolve()) }))

import { checkInvoice } from '@/lib/lightning'
import { createServerSupabaseClient } from '@/lib/supabase'
import { settlePendingDeposits, isNewRulesDeposit } from '@/lib/deposit-settlement'
import { sendCapViolationEmail } from '@/lib/safety-caps'
import { GET } from '@/app/api/cron/settle-deposits/route'
import { NextRequest } from 'next/server'

/**
 * The settle-deposits cron: credits deposits paid after the app stopped
 * checking, to the account on the row, once; marks long-expired unpaid ones
 * failed; never touches deposits made before the cutoff.
 */

type Row = Record<string, any>
const NOW = Date.parse('2026-12-24T12:00:00Z')
const hours = (h: number) => new Date(NOW - h * 3600_000).toISOString()
const hash = (c: string) => c.repeat(64)

function fakeDb(
  tables: { transactions: Row[]; profiles: Row[]; activities: Row[] },
  opts: { capLimit: number; removedKids?: Record<string, string> } = { capLimit: Infinity },
) {
  const yieldNow = () => new Promise(r => setTimeout(r, 0))
  function builder(table: string) {
    const filters: ((r: Row) => boolean)[] = []
    let op: 'select' | 'update' | 'insert' = 'select'
    let payload: any
    let limit = Infinity
    let order: string | null = null
    const run = async () => {
      await yieldNow()
      const rows = ((tables as any)[table] ||= [])
      if (op === 'insert') { rows.push(payload); return { data: payload, error: null } }
      const hit = rows.filter((r: Row) => filters.every(f => f(r)))
      if (op === 'update') { hit.forEach((r: Row) => Object.assign(r, payload)); return { data: hit.map((r: Row) => ({ id: r.id })), error: null } }
      if (order) hit.sort((a: Row, b: Row) => (a[order!] < b[order!] ? -1 : 1))
      return { data: hit.slice(0, limit).map((r: Row) => ({ ...r })), error: null }
    }
    const q: any = {
      select: () => q,
      eq: (c: string, v: any) => { filters.push(r => r[c] === v); return q },
      gte: (c: string, v: any) => { filters.push(r => r[c] >= v); return q },
      not: (c: string, _op: string, _v: any) => { filters.push(r => r[c] != null); return q },
      or: (expr: string) => {
        // only the form the cron uses: settle_next_check_at.is.null,settle_next_check_at.lte.<iso>
        const iso = expr.split('.lte.')[1]
        filters.push(r => r.settle_next_check_at == null || r.settle_next_check_at <= iso)
        return q
      },
      order: (c: string) => { order = c; return q },
      limit: (n: number) => { limit = n; return q },
      update: (p: Row) => { op = 'update'; payload = p; return q },
      insert: (p: Row) => { op = 'insert'; payload = p; return q },
      single: async () => { const { data } = await run(); return { data: Array.isArray(data) ? data[0] ?? null : data, error: null } },
      then: (res: any, rej: any) => run().then(res, rej),
    }
    return q
  }
  const rpc = vi.fn(async (fn: string, a: any) => {
    await yieldNow()
    if (fn !== 'credit_deposit_checked') return { data: null, error: { message: 'unexpected' } }
    const row = tables.transactions.find(t => t.id === a.p_transaction_id)
    const owner = row && tables.profiles.find(p => p.id === row.user_id)
    if (!row || !owner) return { data: { result: 'not_found' }, error: null }
    if (row.status === 'completed') return { data: { result: 'already' }, error: null }
    if (row.status !== 'pending') return { data: { result: 'not_found' }, error: null }
    const live = (p: Row | undefined) => !!p && (p.status == null || p.status === 'active') && !p.deleted_at
    let receiver = owner
    if (!live(owner)) {
      const parent = tables.profiles.find(p => p.id === opts.removedKids?.[owner.id])
      if (!live(parent)) return { data: { result: 'owner_inactive' }, error: null }
      receiver = parent!
    }
    const next = receiver === owner ? owner.balance + a.p_amount : receiver.balance + owner.balance + a.p_amount
    if (next > opts.capLimit) {
      const first = row.held_reason !== 'balance_cap'
      row.held_reason = 'balance_cap'
      return { data: { result: 'capped', first, receiver: receiver.id, attempted: next, limit: opts.capLimit }, error: null }
    }
    row.status = 'completed'
    row.amount = a.p_amount
    owner.balance += a.p_amount
    if (receiver !== owner) { receiver.balance += owner.balance; owner.balance = 0 }
    return { data: { result: 'credited', balance: owner.balance, receiver: receiver.id }, error: null }
  })
  return { from: vi.fn(builder), rpc }
}

const deposit = (id: string, c: string, extra: Row = {}): Row => ({
  id, user_id: 'kid', type: 'deposit', amount: 0, status: 'pending', r_hash_str: hash(c), created_at: hours(1), created_by: 'parent', ...extra,
})
const paid = (amt = '500') => ({ success: true, settled: true, state: 'SETTLED', amountPaid: amt })
const open = () => ({ success: true, settled: false, state: 'OPEN', amountPaid: '0' })

let tables: { transactions: Row[]; profiles: Row[]; activities: Row[] }
beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  tables = {
    profiles: [
      { id: 'kid', balance: 100, status: 'active', email: 'k@ganamos.app' },
      { id: 'parent', balance: 1000, status: 'active', email: 'p@example.com' },
    ],
    transactions: [],
    activities: [],
  }
})

describe('settlePendingDeposits', () => {
  it('credits a paid deposit to the account on the row, with the node amount, once', async () => {
    tables.transactions.push(deposit('t1', 'a', { amount: 300 }))
    vi.mocked(checkInvoice).mockResolvedValue(paid('500') as any)
    const db = fakeDb(tables)
    expect(await settlePendingDeposits(db, NOW)).toMatchObject({ checked: 1, credited: 1 })
    expect(tables.profiles.find(p => p.id === 'kid')!.balance).toBe(600)
    expect(tables.profiles.find(p => p.id === 'parent')!.balance).toBe(1000)
    expect(tables.activities).toEqual([expect.objectContaining({ user_id: 'kid', related_id: 't1' })])
    // Run again: nothing left
    expect(await settlePendingDeposits(db, NOW)).toMatchObject({ checked: 0, credited: 0 })
    expect(tables.profiles.find(p => p.id === 'kid')!.balance).toBe(600)
  })

  it('two runs at once credit it once', async () => {
    tables.transactions.push(deposit('t1', 'a'))
    vi.mocked(checkInvoice).mockResolvedValue(paid('500') as any)
    const db = fakeDb(tables)
    const [a, b] = await Promise.all([settlePendingDeposits(db, NOW), settlePendingDeposits(db, NOW)])
    expect(a.credited + b.credited).toBe(1)
    expect(tables.profiles.find(p => p.id === 'kid')!.balance).toBe(600)
  })

  it('never touches deposits made by the old code (no created_by)', async () => {
    tables.transactions.push(deposit('old', 'a', { created_by: null }))
    vi.mocked(checkInvoice).mockResolvedValue(paid() as any)
    expect(await settlePendingDeposits(fakeDb(tables), NOW)).toMatchObject({ checked: 0 })
    expect(checkInvoice).not.toHaveBeenCalled()
    expect(tables.transactions[0].status).toBe('pending')
  })

  it('only looks back a week', async () => {
    tables.transactions.push(deposit('t1', 'a', { created_at: hours(8 * 24) }))
    expect(await settlePendingDeposits(fakeDb(tables), NOW)).toMatchObject({ checked: 0 })
  })

  it('leaves a paid deposit for a deleted account pending (manual handling)', async () => {
    tables.profiles[0].status = 'deleted'
    tables.transactions.push(deposit('t1', 'a'))
    vi.mocked(checkInvoice).mockResolvedValue(paid() as any)
    expect(await settlePendingDeposits(fakeDb(tables), NOW)).toMatchObject({ ownerInactive: 1, credited: 0 })
    expect(tables.transactions[0].status).toBe('pending')
    expect(tables.profiles.find(p => p.id === 'parent')!.balance).toBe(1000)
  })

  it('leaves a capped deposit pending, tells the admin once, and steps it aside', async () => {
    tables.transactions.push(deposit('t1', 'a'))
    vi.mocked(checkInvoice).mockResolvedValue(paid() as any)
    const db = fakeDb(tables, { capLimit: 200 })
    expect(await settlePendingDeposits(db, NOW)).toMatchObject({ capped: 1 })
    expect(tables.transactions[0].status).toBe('pending')
    expect(sendCapViolationEmail).toHaveBeenCalledTimes(1)
    // Not looked at again for hours
    expect(await settlePendingDeposits(db, NOW + 10 * 60_000)).toMatchObject({ checked: 0 })
    expect(await settlePendingDeposits(db, NOW + 7 * 3600_000)).toMatchObject({ checked: 1, capped: 1 })
    expect(sendCapViolationEmail).toHaveBeenCalledTimes(1)
  })

  it('held rows at the front of the queue do not stall settlement for everyone else', async () => {
    for (let i = 0; i < 60; i++) tables.transactions.push(deposit(`held${i}`, 'a', { user_id: 'gone', created_at: hours(1.9) }))
    tables.profiles.push({ id: 'gone', balance: 0, status: 'deleted' })
    tables.transactions.push(deposit('good', 'b', { created_at: hours(1) }))
    vi.mocked(checkInvoice).mockResolvedValue(paid() as any)
    const db = fakeDb(tables)
    await settlePendingDeposits(db, NOW) // 50 held rows step aside
    await settlePendingDeposits(db, NOW + 5 * 60_000) // the other 10, then the good one
    expect(tables.transactions.find(t => t.id === 'good')!.status).toBe('completed')
    expect(tables.profiles.find(p => p.id === 'kid')!.balance).toBe(600)
  })

  it("a removed kid's late deposit is handed on to the parent who removed them (cap on the parent)", async () => {
    tables.profiles[0].status = 'deleted'
    tables.transactions.push(deposit('t1', 'a'))
    vi.mocked(checkInvoice).mockResolvedValue(paid('500') as any)
    expect(await settlePendingDeposits(fakeDb(tables, { capLimit: 1500, removedKids: { kid: 'parent' } }), NOW)).toMatchObject({ capped: 1 })
    expect(await settlePendingDeposits(fakeDb(tables, { capLimit: Infinity, removedKids: { kid: 'parent' } }), NOW + 7 * 3600_000)).toMatchObject({ credited: 1 })
    expect(tables.profiles.find(p => p.id === 'parent')!.balance).toBe(1600)
    expect(tables.profiles.find(p => p.id === 'kid')!.balance).toBe(0)
    // The kid's account gets no activity or email for it
    expect(tables.activities).toEqual([])
  })

  it('marks cancelled and long-expired unpaid invoices failed; leaves fresh ones pending', async () => {
    tables.transactions.push(deposit('cancelled', 'a', { created_at: hours(1.5) }))
    tables.transactions.push(deposit('expired', 'b', { created_at: hours(3) }))
    tables.transactions.push(deposit('fresh', 'c', { created_at: hours(0.5) }))
    vi.mocked(checkInvoice).mockImplementation(async (h: string) =>
      (h === hash('a') ? { success: true, settled: false, state: 'CANCELED' } : open()) as any,
    )
    expect(await settlePendingDeposits(fakeDb(tables), NOW)).toMatchObject({ checked: 3, failed: 2, credited: 0 })
    const status = Object.fromEntries(tables.transactions.map(t => [t.id, t.status]))
    expect(status).toEqual({ cancelled: 'failed', expired: 'failed', fresh: 'pending' })
  })

  it('does not credit on ACCEPTED, odd amounts, or node errors', async () => {
    tables.transactions.push(deposit('t1', 'a'), deposit('t2', 'b'), deposit('t3', 'c'))
    vi.mocked(checkInvoice).mockImplementation(async (h: string) =>
      (h === hash('a')
        ? { success: true, settled: true, state: 'ACCEPTED', amountPaid: '500' }
        : h === hash('b')
          ? { success: true, settled: true, state: 'SETTLED', amountPaid: '-5' }
          : { success: false, error: 'down' }) as any,
    )
    await settlePendingDeposits(fakeDb(tables), NOW)
    expect(tables.transactions.every(t => t.status === 'pending')).toBe(true)
    expect(tables.profiles.find(p => p.id === 'kid')!.balance).toBe(100)
  })

  it('ignores non-deposit rows and rows without a usable hash', async () => {
    tables.transactions.push(deposit('w', 'a', { type: 'withdrawal' }), deposit('h', 'b', { r_hash_str: 'nope' }))
    vi.mocked(checkInvoice).mockResolvedValue(paid() as any)
    await settlePendingDeposits(fakeDb(tables), NOW)
    expect(checkInvoice).not.toHaveBeenCalled()
  })
})

describe('isNewRulesDeposit', () => {
  it('only rows the new code made (created_by set); fails closed', () => {
    expect(isNewRulesDeposit({ created_by: 'parent' })).toBe(true)
    for (const v of [undefined, null, '', 123]) expect(isNewRulesDeposit({ created_by: v })).toBe(false)
    expect(isNewRulesDeposit(null)).toBe(false)
  })
})

describe('GET /api/cron/settle-deposits', () => {
  it('needs the cron secret', async () => {
    process.env.CRON_SECRET = 'secret'
    const res = await GET(new NextRequest('http://x/api/cron/settle-deposits', { headers: { authorization: 'Bearer nope' } }))
    expect(res.status).toBe(401)
    expect(createServerSupabaseClient).not.toHaveBeenCalled()
  })

  it('runs with it', async () => {
    process.env.CRON_SECRET = 'secret'
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://db'
    process.env.SUPABASE_SECRET_API_KEY = 'k'
    vi.mocked(createServerSupabaseClient).mockReturnValue(fakeDb(tables) as any)
    const res = await GET(new NextRequest('http://x/api/cron/settle-deposits', { headers: { authorization: 'Bearer secret' } }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true, checked: 0 })
  })
})
