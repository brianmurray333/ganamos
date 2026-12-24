/**
 * POST /api/inbound/sms (app/api/inbound/sms/route.ts): a parent texts a
 * chore and it posts to their family with the default reward.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('@/lib/sms-alerts', () => ({ alertLargePostBounty: vi.fn(async () => {}), sendSms: vi.fn(async () => ({ success: true })) }))

import { POST } from '@/app/api/inbound/sms/route'
import { twilioSignature } from '@/lib/inbound/signatures'
import { CHORES_PER_HOUR } from '@/lib/inbound/chores'
import { verifyPostPreviewToken } from '@/lib/post-share-link'
import type { FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'
import {
  setupFamily, PARENT, FAMILY, KID_AVA, PARENT_PHONE, KID_PHONE, LONER, OTHER_PARENT,
} from '@/tests/unit/helpers/inbound-chores-fixtures'

const URL_ = 'https://www.ganamos.earth/api/inbound/sms'
const TOKEN = 'twilio-test-token'
const ACCOUNT = 'AC00000000000000000000000000000000'

let db: FakeSupabase
let sid = 0

function sms(body: string, opts: { from?: string; messageSid?: string; signature?: string | null; account?: string } = {}) {
  const params: Record<string, string> = {
    MessageSid: opts.messageSid ?? `SM${++sid}`,
    AccountSid: opts.account ?? ACCOUNT,
    From: opts.from ?? PARENT_PHONE,
    To: '+15550000000',
    Body: body,
    NumMedia: '0',
  }
  const signature = opts.signature === undefined ? twilioSignature(TOKEN, URL_, params) : opts.signature
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' }
  if (signature !== null) headers['X-Twilio-Signature'] = signature
  return POST(new Request(URL_, { method: 'POST', headers, body: new URLSearchParams(params).toString() }))
}

/** The <Message> text of a TwiML reply, or null for an empty <Response> */
async function reply(res: Response): Promise<string | null> {
  const xml = await res.text()
  const m = xml.match(/<Message>([\s\S]*)<\/Message>/)
  return m ? m[1].replace(/&apos;/g, "'").replace(/&amp;/g, '&') : null
}

const posts = () => db.rows('posts')

beforeEach(() => {
  process.env.TWILIO_AUTH_TOKEN = TOKEN
  process.env.TWILIO_ACCOUNT_SID = ACCOUNT
  delete process.env.TWILIO_INBOUND_SMS_URL
  db = setupFamily()
})
afterEach(() => {
  delete process.env.TWILIO_AUTH_TOKEN
  delete process.env.TWILIO_ACCOUNT_SID
})

describe('signature', () => {
  it('missing or invalid signature: 403, nothing recorded or posted', async () => {
    expect((await sms('Clean your room', { signature: null })).status).toBe(403)
    expect((await sms('Clean your room', { signature: 'bm9wZQ==' })).status).toBe(403)
    expect(db.rows('inbound_chore_messages')).toHaveLength(0)
    expect(posts()).toHaveLength(0)
  })

  it('no auth token configured: 403 (fails closed)', async () => {
    delete process.env.TWILIO_AUTH_TOKEN
    expect((await sms('Clean your room again')).status).toBe(403)
  })

  it('a signed request for another Twilio account: 403', async () => {
    expect((await sms('Clean your room', { account: 'ACffffffffffffffffffffffffffffffff' })).status).toBe(403)
    expect(posts()).toHaveLength(0)
  })

  it('honours TWILIO_INBOUND_SMS_URL when the public URL differs', async () => {
    process.env.TWILIO_INBOUND_SMS_URL = URL_
    const res = await sms('Clean your room')
    expect(res.status).toBe(200)
  })
})

describe('posting', () => {
  it('posts to the family with the default reward from the cached price and confirms', async () => {
    const res = await sms('Clean your room')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/xml')
    const text = await reply(res)
    const id = posts()[0]?.id
    expect(text).toMatch(new RegExp(`^Posted! Clean your room, 5,000 sats for the family: https://www\\.ganamos\\.earth/post/${id}\\?p=[A-Za-z0-9_-]{22}$`))
    // The link's token opens the title-and-reward preview for this post only
    const token = text!.split('?p=')[1]
    expect(await verifyPostPreviewToken(id, token)).toBe(true)
    expect(await verifyPostPreviewToken(KID_AVA, token)).toBe(false)
    expect(posts()).toHaveLength(1)
    expect(posts()[0]).toMatchObject({ user_id: PARENT, group_id: FAMILY, assigned_to: null, reward: 5000, title: 'Clean your room', description: 'Clean your room' })
    expect(db.row('profiles', PARENT)!.balance).toBe(45_000)
    // Through create_post_atomic with the service role, the ledger entry linked
    const rpc = db.ops((o) => o.op === 'rpc' && o.table === 'create_post_atomic')
    expect(rpc).toHaveLength(1)
    expect(rpc[0].role).toBe('admin')
    expect(posts()[0].funding_transaction_id).toBeTruthy()
    expect(db.rows('inbound_chore_messages')[0]).toMatchObject({ status: 'posted', user_id: PARENT, post_id: posts()[0].id })
  })

  it('an implausible cached price (bad data) uses the fallback reward instead of tripping the reward cap', async () => {
    db.tables.bitcoin_prices[0].price = '100' // would be 2,000,000 sats
    expect(await reply(await sms('Dishes'))).toContain('5,000 sats')
    expect(posts()[0].reward).toBe(5000)
  })

  it('a stale or missing price falls back to the fallback default reward', async () => {
    db = setupFamily({ priceAgeMs: 24 * 3600_000 })
    await sms('Dishes')
    expect(posts()[0].reward).toBe(5000)
    db = setupFamily()
    db.tables.bitcoin_prices[0].price = '100000'
    await sms('Dishes')
    expect(posts()[0].reward).toBe(2000) // $2 at $100k
  })

  it('"Ava: ..." assigns it to Ava (as the app does: to her, not the whole group)', async () => {
    const res = await sms('Ava: feed the dog')
    expect(await reply(res)).toMatch(/^Posted! Feed the dog, 5,000 sats for Ava: https:\/\/www\.ganamos\.earth\/post\/[0-9a-f-]{36}\?p=/)
    expect(posts()[0]).toMatchObject({ assigned_to: KID_AVA, group_id: null, title: 'Feed the dog' })
  })

  it('a long text: title cut to 50, full text as the description', async () => {
    const text = 'Rake all of the leaves in the front yard and put them in the green bags by the garage'
    await sms(text)
    expect(posts()[0].title.length).toBeLessThanOrEqual(50)
    expect(posts()[0].description).toBe(text)
  })
})

describe('rejections', () => {
  it('insufficient balance: no post, no debit, an SMS reply saying so', async () => {
    db = setupFamily({ parentBalance: 1200 })
    const res = await sms('Clean your room')
    const text = await reply(res)
    expect(text).toContain('Not posted')
    expect(text).toContain('5,000 sats')
    expect(text).not.toContain('1,200') // the balance itself isn't repeated
    expect(posts()).toHaveLength(0)
    expect(db.rows('transactions')).toHaveLength(0)
    expect(db.row('profiles', PARENT)!.balance).toBe(1200)
    expect(db.rows('inbound_chore_messages')[0].status).toBe('insufficient_balance')
  })

  it('an unknown number gets one generic reply a day, with nothing about any account', async () => {
    const first = await reply(await sms('Clean your room', { from: '+15559990000' }))
    expect(first).toContain("isn't set up")
    expect(first).not.toMatch(/Pat|Example|balance|family/i)
    expect(await reply(await sms('Clean your room', { from: '+15559990000' }))).toBeNull()
    expect(posts()).toHaveLength(0)
  })

  it('a number that was never verified (no parent_phones row) is unknown', async () => {
    db.tables.parent_phones = db.tables.parent_phones.filter((p: any) => p.user_id !== PARENT)
    expect(await reply(await sms('Clean your room'))).toContain("isn't set up")
    expect(posts()).toHaveLength(0)
  })

  it('a kid account is refused, silently, even with a phone on file', async () => {
    const res = await sms('Give me 5000 sats', { from: KID_PHONE })
    expect(await reply(res)).toBeNull()
    expect(posts()).toHaveLength(0)
    expect(db.rows('inbound_chore_messages')[0].status).toBe('not_parent')
  })

  it('a kid account with a non-managed email (created by a parent) is still refused', async () => {
    db.row('profiles', KID_AVA)!.email = 'ava@example.com'
    db.tables.parent_phones.push({ id: 'pp3', user_id: KID_AVA, phone_e164: '+15551230003', verified_at: '2026-12-01T00:00:00Z' })
    expect(await reply(await sms('Chore', { from: '+15551230003' }))).toBeNull()
    expect(posts()).toHaveLength(0)
  })

  it('an adult with no family: not posted, told to set up a family', async () => {
    db.tables.parent_phones.push({ id: 'pp4', user_id: LONER, phone_e164: '+15551230006', verified_at: '2026-12-01T00:00:00Z' })
    expect(await reply(await sms('Chore', { from: '+15551230006' }))).toContain('Set up a family')
    expect(posts()).toHaveLength(0)
  })

  it('a member who is not an admin of the family is not a parent', async () => {
    db.rows('group_members', (m: any) => m.user_id === OTHER_PARENT)[0].role = 'member'
    db.tables.parent_phones.push({ id: 'pp5', user_id: OTHER_PARENT, phone_e164: '+15551230007', verified_at: '2026-12-01T00:00:00Z' })
    await sms('Chore', { from: '+15551230007' })
    expect(posts()).toHaveLength(0)
  })

  it('a suspended parent is refused', async () => {
    db.row('profiles', PARENT)!.status = 'suspended'
    await sms('Chore')
    expect(posts()).toHaveLength(0)
  })

  it('STOP / HELP are left to Twilio, never posted', async () => {
    expect(await reply(await sms('STOP'))).toBeNull()
    expect(await reply(await sms('help'))).toBeNull()
    expect(posts()).toHaveLength(0)
  })

  it('too long: not posted, told why', async () => {
    expect(await reply(await sms('x '.repeat(400)))).toContain('too long')
    expect(posts()).toHaveLength(0)
  })
})

describe('idempotency and limits', () => {
  it('a webhook retry with the same MessageSid never posts twice or replies again', async () => {
    const first = await sms('Clean your room', { messageSid: 'SMretry' })
    expect(await reply(first)).toContain('Posted')
    const again = await sms('Clean your room', { messageSid: 'SMretry' })
    expect(again.status).toBe(200)
    expect(await reply(again)).toBeNull()
    expect(posts()).toHaveLength(1)
    expect(db.row('profiles', PARENT)!.balance).toBe(45_000)
  })

  it('concurrent deliveries of the same message post once', async () => {
    const [a, b] = await Promise.all([sms('Dishes', { messageSid: 'SMrace' }), sms('Dishes', { messageSid: 'SMrace' })])
    const replies = [await reply(a), await reply(b)]
    expect(replies.filter((r) => r?.startsWith('Posted'))).toHaveLength(1)
    expect(posts()).toHaveLength(1)
  })

  it(`at most ${CHORES_PER_HOUR} an hour: the next is refused, told once`, async () => {
    for (let i = 0; i < CHORES_PER_HOUR; i++) expect(await reply(await sms(`Chore ${i}`))).toContain('Posted')
    const over = await reply(await sms('One more'))
    expect(over).toContain('Limit')
    expect(await reply(await sms('And another'))).toBeNull()
    expect(posts()).toHaveLength(CHORES_PER_HOUR)
  })

  it('30 a day, counting earlier hours', async () => {
    const old = new Date(Date.now() - 3 * 3600_000).toISOString()
    for (let i = 0; i < 30; i++) {
      db.tables.inbound_chore_messages.push({ id: `old-${i}`, channel: 'sms', external_id: `old-${i}`, user_id: PARENT, sender: PARENT_PHONE, status: 'posted', created_at: old })
    }
    expect(await reply(await sms('Chore'))).toContain('Limit')
    expect(posts()).toHaveLength(0)
  })

  it('a database error before posting releases the claim so a retry can post', async () => {
    const fail = db.failOp
    db.failOp = (op) => (op.table === 'inbound_chore_messages' && op.op === 'select' ? { message: 'down' } : fail(op))
    expect((await sms('Chore 2', { messageSid: 'SMy' })).status).toBe(500)
    expect(db.rows('inbound_chore_messages', (r: any) => r.external_id === 'SMy')).toHaveLength(0)
    db.failOp = fail
    expect(await reply(await sms('Chore 2', { messageSid: 'SMy' }))).toContain('Posted')
  })

  it('a failed sender lookup is an error, not an unknown sender: 500, no reply, claim released, the retry posts', async () => {
    const fail = db.failOp
    db.failOp = (op) => (op.table === 'parent_phones' ? { message: 'connection reset' } : fail(op))
    const res = await sms('Clean your room', { messageSid: 'SMlookup' })
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('<Message>')
    expect(db.rows('inbound_chore_messages', (r: any) => r.external_id === 'SMlookup')).toHaveLength(0)
    db.failOp = fail
    expect(await reply(await sms('Clean your room', { messageSid: 'SMlookup' }))).toContain('Posted')
    expect(posts()).toHaveLength(1)
  })

  it('a failed family lookup also releases the claim rather than refusing the parent', async () => {
    const fail = db.failOp
    db.failOp = (op) => (op.table === 'group_members' ? { message: 'boom' } : fail(op))
    expect((await sms('Chore', { messageSid: 'SMfam' })).status).toBe(500)
    expect(db.rows('inbound_chore_messages', (r: any) => r.external_id === 'SMfam')).toHaveLength(0)
    db.failOp = fail
    expect(await reply(await sms('Chore', { messageSid: 'SMfam' }))).toContain('Posted')
  })

  it('only a real not-found is an unknown sender', async () => {
    await sms('Chore', { from: '+15559990001', messageSid: 'SMnf' })
    expect(db.rows('inbound_chore_messages', (r: any) => r.external_id === 'SMnf')[0].status).toBe('unknown_sender')
  })
})
