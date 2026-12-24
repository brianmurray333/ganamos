/**
 * Verifying a parent's phone for texted chores: lib/phone-verification.ts and
 * GET/POST/DELETE /api/user/phone.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const routeClient = vi.hoisted(() => ({ current: null as any }))
vi.mock('@supabase/auth-helpers-nextjs', () => ({ createRouteHandlerClient: vi.fn(() => routeClient.current) }))
vi.mock('next/headers', () => ({ cookies: vi.fn(() => ({})) }))
vi.mock('@/lib/sms-alerts', () => ({ sendSms: vi.fn(async () => ({ success: true })), alertLargePostBounty: vi.fn() }))

import { GET, POST, DELETE } from '@/app/api/user/phone/route'
import { sendSms } from '@/lib/sms-alerts'
import {
  confirmPhoneVerification, startPhoneVerification, MAX_CODE_ATTEMPTS,
  SENDS_PER_USER_HOUR, SENDS_PER_USER_DAY, SENDS_PER_PHONE_DAY,
} from '@/lib/phone-verification'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

let k = 0
const uid = () => `00000000-0000-4000-9000-${String(++k).padStart(12, '0')}`
let PARENT: string, OTHER: string, KID: string
let db: FakeSupabase

function setup() {
  ;[PARENT, OTHER, KID] = [uid(), uid(), uid()]
  db = createFakeSupabase({
    profiles: [
      { id: PARENT, email: 'parent@example.com', status: 'active' },
      { id: OTHER, email: 'other@example.com', status: 'active' },
      { id: KID, email: 'child-9@ganamos.app', status: 'active' },
    ],
    connected_accounts: [{ id: 'c1', primary_user_id: PARENT, connected_user_id: KID, via_family: null }],
    parent_phones: [],
    phone_verifications: [],
  }).install()
  routeClient.current = db.sessionClient
  db.user = { id: PARENT }
  // reserve_phone_verification, as in the migration: service role only;
  // limits and insert with no await in between (the SQL holds advisory locks)
  db.rpcHandlers.reserve_phone_verification = (args: any, role) => {
    if (role !== 'admin') return { data: null, error: { code: '42501', message: 'permission denied for function reserve_phone_verification' } }
    if (!/^[0-9a-f]{64}$/.test(args.p_code_hash)) return { data: null, error: { code: '22023', message: 'Invalid code hash' } }
    const now = Date.now()
    const recent = db.rows('phone_verifications', (r: any) => now - new Date(r.created_at).getTime() < 24 * 3600_000)
    const userDay = recent.filter((r: any) => r.user_id === args.p_user_id)
    const userHour = userDay.filter((r: any) => now - new Date(r.created_at).getTime() < 3600_000)
    const phoneDay = recent.filter((r: any) => r.phone_e164 === args.p_phone)
    if (userHour.length >= SENDS_PER_USER_HOUR || userDay.length >= SENDS_PER_USER_DAY || phoneDay.length >= SENDS_PER_PHONE_DAY) {
      return { data: { ok: false, reason: 'rate_limited' }, error: null }
    }
    db.tables.phone_verifications.push({
      id: args.p_id, user_id: args.p_user_id, phone_e164: args.p_phone, code_hash: args.p_code_hash,
      attempts: 0, expires_at: args.p_expires_at, consumed_at: null, created_at: new Date(now).toISOString(),
    })
    return { data: { ok: true, id: args.p_id }, error: null }
  }
}

const req = (method: string, body?: unknown) =>
  new Request('https://www.ganamos.earth/api/user/phone', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })

/** The code from the last SMS sent */
const lastCode = () => {
  const calls = vi.mocked(sendSms).mock.calls
  return String(calls[calls.length - 1][1]).match(/\b(\d{6})\b/)![1]
}

beforeEach(setup)

describe('/api/user/phone', () => {
  it('requires a signed-in user', async () => {
    db.user = null
    expect((await GET(req('GET'))).status).toBe(401)
    expect((await POST(req('POST', { action: 'start', phone: '5551230001' }))).status).toBe(401)
  })

  it('start -> code by SMS -> confirm saves the verified number (hashed code stored, never the code)', async () => {
    const start = await POST(req('POST', { action: 'start', phone: '(555) 123-0001' }))
    expect(start.status).toBe(200)
    expect(vi.mocked(sendSms)).toHaveBeenCalledWith('+15551230001', expect.stringContaining('Ganamos code'))
    const code = lastCode()
    const row = db.rows('phone_verifications')[0]
    expect(row.code_hash).not.toContain(code)
    expect(JSON.stringify(row)).not.toContain(`"${code}"`)
    expect(db.rows('parent_phones')).toHaveLength(0) // not before the code

    const confirm = await POST(req('POST', { action: 'confirm', code }))
    expect(confirm.status).toBe(200)
    expect(db.rows('parent_phones')).toEqual([expect.objectContaining({ user_id: PARENT, phone_e164: '+15551230001' })])
    const status = await (await GET(req('GET'))).json()
    expect(status).toMatchObject({ eligible: true, phone: '+15551230001' })
  })

  it('the user is always the session user; a user id in the body is ignored', async () => {
    await POST(req('POST', { action: 'start', phone: '5551230001', userId: OTHER }))
    await POST(req('POST', { action: 'confirm', code: lastCode(), userId: OTHER }))
    expect(db.rows('parent_phones')[0].user_id).toBe(PARENT)
  })

  it('a kid account cannot add a number', async () => {
    db.user = { id: KID }
    expect((await POST(req('POST', { action: 'start', phone: '5551230009' }))).status).toBe(403)
    expect(vi.mocked(sendSms)).not.toHaveBeenCalled()
    expect((await (await GET(req('GET'))).json()).eligible).toBe(false)
  })

  it('DELETE removes the number', async () => {
    db.tables.parent_phones.push({ user_id: PARENT, phone_e164: '+15551230001', verified_at: 'x' })
    expect((await DELETE(req('DELETE'))).status).toBe(200)
    expect(db.rows('parent_phones')).toHaveLength(0)
  })
})

describe('verification rules', () => {
  const send = vi.fn(async () => ({ success: true }))
  const codeFrom = () => String((send.mock.calls as any[])[send.mock.calls.length - 1][1]).match(/\b(\d{6})\b/)![1]

  it('rejects bad and international numbers (SMS pumping)', async () => {
    expect(await startPhoneVerification(db.adminClient, PARENT, '123', { send })).toMatchObject({ ok: false, status: 400 })
    expect(await startPhoneVerification(db.adminClient, PARENT, '+447700900123', { send })).toMatchObject({ ok: false, status: 400 })
    expect(send).not.toHaveBeenCalled()
  })

  it('limits sends per user (3 an hour) and per number (5 a day, across users)', async () => {
    for (let i = 0; i < 3; i++) expect((await startPhoneVerification(db.adminClient, PARENT, '5551230001', { send })).ok).toBe(true)
    expect(await startPhoneVerification(db.adminClient, PARENT, '5551230001', { send })).toMatchObject({ ok: false, status: 429 })

    // Someone else hammering a victim's number
    const others = [uid(), uid()]
    for (const o of others) db.tables.profiles.push({ id: o, email: `${o}@example.com`, status: 'active' })
    expect((await startPhoneVerification(db.adminClient, OTHER, '5551230001', { send })).ok).toBe(true)
    expect((await startPhoneVerification(db.adminClient, others[0], '5551230001', { send })).ok).toBe(true)
    expect(await startPhoneVerification(db.adminClient, others[1], '5551230001', { send })).toMatchObject({ ok: false, status: 429 })
  })

  it('wrong codes count; after 5 tries even the right code is refused', async () => {
    await startPhoneVerification(db.adminClient, PARENT, '5551230001', { send })
    const code = codeFrom()
    const wrong = code === '000000' ? '111111' : '000000'
    for (let i = 0; i < MAX_CODE_ATTEMPTS; i++) {
      expect((await confirmPhoneVerification(db.adminClient, PARENT, wrong)).ok).toBe(false)
    }
    expect(await confirmPhoneVerification(db.adminClient, PARENT, code)).toMatchObject({ ok: false, status: 429 })
    expect(db.rows('parent_phones')).toHaveLength(0)
  })

  it('an expired code is refused', async () => {
    await startPhoneVerification(db.adminClient, PARENT, '5551230001', { send })
    expect(await confirmPhoneVerification(db.adminClient, PARENT, codeFrom(), { now: Date.now() + 11 * 60_000 })).toMatchObject({ ok: false, status: 400 })
  })

  it('the quota is reserved and the row written by reserve_phone_verification (service role), before any SMS', async () => {
    const order: string[] = []
    const rpc = db.adminClient.rpc
    db.beforeOp = (op) => { if (op.op === 'rpc') order.push(op.table) }
    const sendLogged = vi.fn(async () => { order.push('sms'); return { success: true } })
    expect((await startPhoneVerification(db.adminClient, PARENT, '5551230001', { send: sendLogged })).ok).toBe(true)
    expect(order).toEqual(['reserve_phone_verification', 'sms'])
    expect(vi.mocked(rpc).mock.calls[0][1]).toMatchObject({ p_user_id: PARENT, p_phone: '+15551230001' })
    // No direct inserts into the table from the app
    expect(db.ops((o) => o.table === 'phone_verifications' && o.op === 'insert')).toHaveLength(0)
  })

  it('a failed or refused reservation sends no SMS', async () => {
    db.failOp = (op) => (op.op === 'rpc' ? { message: 'db down' } : null)
    expect(await startPhoneVerification(db.adminClient, PARENT, '5551230001', { send })).toMatchObject({ ok: false, status: 500 })
    db.failOp = () => null
    db.rpcHandlers.reserve_phone_verification = () => ({ data: { ok: false, reason: 'rate_limited' }, error: null })
    expect(await startPhoneVerification(db.adminClient, PARENT, '5551230001', { send })).toMatchObject({ ok: false, status: 429 })
    expect(send).not.toHaveBeenCalled()
  })

  it('parallel requests send no more codes than the limit allows', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => startPhoneVerification(db.adminClient, PARENT, '5551230001', { send })))
    expect(results.filter((r) => r.ok)).toHaveLength(SENDS_PER_USER_HOUR)
    expect(send).toHaveBeenCalledTimes(SENDS_PER_USER_HOUR)
    expect(db.rows('phone_verifications')).toHaveLength(SENDS_PER_USER_HOUR)
  })

  it("a code works once, and only for the user it was sent to", async () => {
    await startPhoneVerification(db.adminClient, PARENT, '5551230001', { send })
    const code = codeFrom()
    expect((await confirmPhoneVerification(db.adminClient, OTHER, code)).ok).toBe(false)
    expect((await confirmPhoneVerification(db.adminClient, PARENT, code)).ok).toBe(true)
    expect((await confirmPhoneVerification(db.adminClient, PARENT, code)).ok).toBe(false)
  })

  it('proving a number moves it from whoever had it', async () => {
    db.tables.parent_phones.push({ user_id: OTHER, phone_e164: '+15551230001', verified_at: '2026-01-01' })
    await startPhoneVerification(db.adminClient, PARENT, '5551230001', { send })
    expect((await confirmPhoneVerification(db.adminClient, PARENT, codeFrom())).ok).toBe(true)
    expect(db.rows('parent_phones')).toEqual([expect.objectContaining({ user_id: PARENT, phone_e164: '+15551230001' })])
  })

  it('concurrent guesses cannot exceed the try limit', async () => {
    await startPhoneVerification(db.adminClient, PARENT, '5551230001', { send })
    const code = codeFrom()
    const wrong = Array.from({ length: 20 }, (_, i) => String((Number(code) + i + 1) % 1_000_000).padStart(6, '0'))
    await Promise.all(wrong.map((c) => confirmPhoneVerification(db.adminClient, PARENT, c)))
    expect(db.rows('phone_verifications')[0].attempts).toBeLessThanOrEqual(MAX_CODE_ATTEMPTS)
  })
})
