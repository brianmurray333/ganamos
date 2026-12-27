/**
 * POST /api/inbound/sms (app/api/inbound/sms/route.ts): a parent texts a
 * job title, gets a menu of rewards, replies 1-4, and it posts to their
 * family with that reward.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('@/lib/sms-alerts', () => ({ alertLargePostBounty: vi.fn(async () => {}), sendSms: vi.fn(async () => ({ success: true })) }))

import { POST } from '@/app/api/inbound/sms/route'
import { twilioSignature } from '@/lib/inbound/signatures'
import { CHORES_PER_HOUR, DRAFT_TTL_MS } from '@/lib/inbound/chores'
import { verifyPostPreviewToken } from '@/lib/post-share-link'
import type { FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'
import {
  setupFamily, PARENT, FAMILY, KID_AVA, PARENT_PHONE, KID_PHONE, LONER, OTHER_PARENT, CO_PARENT,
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
  return m ? m[1].replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&') : null
}

const posts = () => db.rows('posts')
const drafts = () => db.rows('inbound_chore_drafts')
const menu = (title: string) => `How many sats for "${title}"? Reply 1, 2, 3 or 4:\n1) 1k\n2) 2.5k\n3) 5k\n4) 10k`
const EXPIRED = 'That request expired. Text the job again.'

/** Text a title, then answer the menu: the reply to the answer */
async function chore(title: string, digit = '3', opts: { from?: string } = {}) {
  await sms(title, opts)
  return reply(await sms(digit, opts))
}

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

describe('asking for the reward', () => {
  it('a title posts nothing, reserves nothing, saves a draft and replies with the menu', async () => {
    const res = await sms('Take out the trash')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/xml')
    expect(await reply(res)).toBe(
      'How many sats for "Take out the trash"? Reply 1, 2, 3 or 4:\n1) 1k\n2) 2.5k\n3) 5k\n4) 10k',
    )
    expect(posts()).toHaveLength(0)
    expect(db.rows('transactions')).toHaveLength(0)
    expect(db.ops((o) => o.op === 'rpc')).toHaveLength(0)
    expect(db.row('profiles', PARENT)!.balance).toBe(50_000)
    expect(drafts()).toHaveLength(1)
    const d = drafts()[0]
    expect(d).toMatchObject({ user_id: PARENT, family_id: FAMILY, phone_e164: PARENT_PHONE, title: 'Take out the trash', assigned_to: null, claimed_at: null })
    expect(new Date(d.expires_at).getTime() - new Date(d.created_at).getTime()).toBe(DRAFT_TTL_MS)
    expect(db.rows('inbound_chore_messages')[0]).toMatchObject({ status: 'drafted', user_id: PARENT })
  })

  it('"Ava: ..." is parsed: the menu quotes the title without the name, the post goes to her', async () => {
    expect(await reply(await sms('Ava: feed the dog'))).toBe(menu('Feed the dog'))
    expect(drafts()[0]).toMatchObject({ assigned_to: KID_AVA, title: 'Feed the dog' })
    expect(await reply(await sms('2'))).toMatch(/^Posted! Feed the dog, 2,500 sats for Ava: https:\/\/www\.ganamos\.earth\/post\/[0-9a-f-]{36}\?p=/)
    expect(posts()[0]).toMatchObject({ assigned_to: KID_AVA, group_id: null, title: 'Feed the dog', reward: 2500 })
  })

  it('"... for Ava" is parsed the same way', async () => {
    expect(await reply(await sms('Feed the dog for Ava'))).toBe(menu('Feed the dog'))
  })

  it('a long title is shortened in the menu only; the post keeps the title and full text', async () => {
    const text = 'Rake all of the leaves in the front yard and put them in the green bags by the garage'
    const menuText = await reply(await sms(text))
    expect(menuText).toBe(menu('Rake all of the leaves in the front yard...'))
    await sms('1')
    expect(posts()[0].title).toBe('Rake all of the leaves in the front yard and put')
    expect(posts()[0].description).toBe(text)
  })

  it.each([
    ['1', 1_000, '1,000'],
    ['2', 2_500, '2,500'],
    ['3', 5_000, '5,000'],
    ['4', 10_000, '10,000'],
  ])('reply %s posts %i sats to the family', async (digit, amount, shown) => {
    await sms('Take out the trash')
    const res = await sms(digit)
    const text = await reply(res)
    const id = posts()[0]?.id
    expect(text).toMatch(new RegExp(`^Posted! Take out the trash, ${shown} sats for the family: https://www\\.ganamos\\.earth/post/${id}\\?p=[A-Za-z0-9_-]{22}$`))
    expect(posts()).toHaveLength(1)
    expect(posts()[0]).toMatchObject({ user_id: PARENT, group_id: FAMILY, assigned_to: null, reward: amount, title: 'Take out the trash' })
    expect(db.row('profiles', PARENT)!.balance).toBe(50_000 - amount)
    // Through create_post_atomic with the service role, the ledger entry linked
    const rpc = db.ops((o) => o.op === 'rpc' && o.table === 'create_post_atomic')
    expect(rpc).toHaveLength(1)
    expect(rpc[0].role).toBe('admin')
    expect(posts()[0].funding_transaction_id).toBeTruthy()
    // The draft is used up
    expect(drafts()).toHaveLength(0)
    expect(db.rows('inbound_chore_messages', (r: any) => r.status === 'posted')[0]).toMatchObject({ user_id: PARENT, post_id: id })
  })

  it('the share link token opens the preview for this post only', async () => {
    const text = await chore('Clean your room', '3')
    const id = posts()[0].id
    const token = text!.split('?p=')[1]
    expect(await verifyPostPreviewToken(id, token)).toBe(true)
    expect(await verifyPostPreviewToken(KID_AVA, token)).toBe(false)
  })

  it('"3)" and padded "  4  " are accepted', async () => {
    expect(await chore('Dishes', '3)')).toContain('5,000 sats')
    expect(await chore('Laundry', '  4  ')).toContain('10,000 sats')
    expect(posts().map((p: any) => p.reward)).toEqual([5000, 10000])
  })

  it('the amount comes only from the digit: anything else is a new title, never an amount', async () => {
    await sms('Take out the trash')
    for (const t of ['5', '0', '25000', '3 50000', '$1000', '1k', '1.', '11']) {
      expect(await reply(await sms(t))).toBe(menu(t))
    }
    expect(posts()).toHaveLength(0)
    expect(drafts()).toHaveLength(1)
    expect(drafts()[0].title).toBe('11')
  })

  it('a digit with no pending draft: the expired reply, nothing posted', async () => {
    expect(await reply(await sms('2'))).toBe(EXPIRED)
    expect(posts()).toHaveLength(0)
    expect(db.rows('inbound_chore_messages')[0].status).toBe('expired')
  })

  it('a digit after the draft expired: the expired reply, nothing posted', async () => {
    await sms('Take out the trash')
    drafts()[0].expires_at = new Date(Date.now() - 1000).toISOString()
    expect(await reply(await sms('3'))).toBe(EXPIRED)
    expect(posts()).toHaveLength(0)
    expect(db.row('profiles', PARENT)!.balance).toBe(50_000)
  })

  it('a draft is single use: a second digit gets the expired reply', async () => {
    expect(await chore('Take out the trash', '1')).toContain('Posted')
    expect(await reply(await sms('4'))).toBe(EXPIRED)
    expect(posts()).toHaveLength(1)
    expect(db.row('profiles', PARENT)!.balance).toBe(49_000)
  })

  it('a new title replaces the pending draft (one per parent)', async () => {
    await sms('Take out the trash')
    expect(await reply(await sms('Walk the dog'))).toBe(menu('Walk the dog'))
    expect(drafts()).toHaveLength(1)
    expect(await reply(await sms('2'))).toContain('Posted! Walk the dog, 2,500 sats')
    expect(posts()).toHaveLength(1)
    expect(posts()[0].title).toBe('Walk the dog')
    expect(await reply(await sms('2'))).toBe(EXPIRED)
  })

  it('expired drafts are swept when a new one is saved', async () => {
    db.tables.inbound_chore_drafts.push({ id: 'old', user_id: OTHER_PARENT, family_id: 'x', phone_e164: '+15551230007', title: 'Old', description: 'Old', post_id: 'p', claimed_at: null, created_at: new Date(Date.now() - 3600_000).toISOString(), expires_at: new Date(Date.now() - 1800_000).toISOString() })
    await sms('Take out the trash')
    expect(drafts().map((d: any) => d.user_id)).toEqual([PARENT])
  })
})

describe('draft ownership', () => {
  it("another parent's digit can't claim this parent's draft", async () => {
    db.tables.parent_phones.push({ id: 'pp9', user_id: OTHER_PARENT, phone_e164: '+15551230007', verified_at: '2026-12-01T00:00:00Z' })
    await sms('Take out the trash')
    expect(await reply(await sms('4', { from: '+15551230007' }))).toBe(EXPIRED)
    expect(posts()).toHaveLength(0)
    expect(drafts()[0]).toMatchObject({ user_id: PARENT, claimed_at: null })
    expect(db.row('profiles', OTHER_PARENT)!.balance).toBe(50_000)
    // Still the owner's to answer
    expect(await reply(await sms('1'))).toContain('Posted! Take out the trash, 1,000 sats')
  })

  it('a co-parent in the same family has their own drafts', async () => {
    db.tables.parent_phones.push({ id: 'pp8', user_id: CO_PARENT, phone_e164: '+15551230002', verified_at: '2026-12-01T00:00:00Z' })
    await sms('Take out the trash')
    expect(await reply(await sms('1', { from: '+15551230002' }))).toBe(EXPIRED)
    expect(posts()).toHaveLength(0)
  })

  it('a draft answered from a number that is no longer the verified one is not claimed', async () => {
    await sms('Take out the trash')
    // The parent re-verified a different number since
    db.tables.parent_phones[0].phone_e164 = '+15551239999'
    expect(await reply(await sms('2', { from: '+15551239999' }))).toBe(EXPIRED)
    expect(posts()).toHaveLength(0)
  })

  it('a spoofed (unsigned) digit is a 403 and leaves the draft alone', async () => {
    await sms('Take out the trash')
    expect((await sms('4', { signature: 'bm9wZQ==' })).status).toBe(403)
    expect(drafts()[0].claimed_at).toBeNull()
    expect(posts()).toHaveLength(0)
  })

  it('a kid account gets nothing for a title or a digit, even with a draft row for its number', async () => {
    expect(await reply(await sms('Give me sats', { from: KID_PHONE }))).toBeNull()
    db.tables.inbound_chore_drafts.push({ id: 'kd', user_id: '00000000-0000-4000-8000-000000000005', family_id: FAMILY, phone_e164: KID_PHONE, title: 'x', description: 'x', post_id: '00000000-0000-4000-8000-00000000abcd', claimed_at: null, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60_000).toISOString() })
    expect(await reply(await sms('4', { from: KID_PHONE }))).toBeNull()
    expect(posts()).toHaveLength(0)
    expect(db.rows('inbound_chore_messages').every((r: any) => r.status === 'not_parent')).toBe(true)
  })

  it('if the kid the draft was for left the family, it is not posted', async () => {
    await sms('Ava: feed the dog')
    db.tables.group_members = db.tables.group_members.filter((m: any) => m.user_id !== KID_AVA)
    expect(await reply(await sms('2'))).toBe(EXPIRED)
    expect(posts()).toHaveLength(0)
  })
})

describe('concurrency', () => {
  it('two replies to one draft at the same moment post once', async () => {
    await sms('Take out the trash')
    // Both requests reach the claim before either writes
    db.latency = db.barrier((o) => o.table === 'inbound_chore_drafts' && o.op === 'update', 2)
    const [a, b] = await Promise.all([sms('4'), sms('3')])
    const replies = [await reply(a), await reply(b)]
    expect(replies.filter((r) => r?.startsWith('Posted'))).toHaveLength(1)
    expect(replies.filter((r) => r === EXPIRED)).toHaveLength(1)
    expect(posts()).toHaveLength(1)
    expect(db.rows('transactions')).toHaveLength(1)
    expect(db.ops((o) => o.op === 'rpc' && o.table === 'create_post_atomic')).toHaveLength(1)
  })

  it("even a draft claimed twice can't post twice: its post id is fixed", async () => {
    await sms('Take out the trash')
    const draft = { ...drafts()[0] }
    expect(await reply(await sms('1'))).toContain('Posted')
    // Put the same draft back, as if a second claim had slipped through
    db.tables.inbound_chore_drafts.push({ ...draft, claimed_at: null })
    expect(await reply(await sms('4'))).not.toContain('Posted')
    expect(posts()).toHaveLength(1)
    expect(db.row('profiles', PARENT)!.balance).toBe(49_000)
  })
})

describe('rejections', () => {
  it('insufficient balance: no post, no debit, an SMS reply saying so; the draft works again after a top-up', async () => {
    db = setupFamily({ parentBalance: 1200 })
    await sms('Clean your room')
    const text = await reply(await sms('3'))
    expect(text).toBe("Not posted: 'Clean your room' needs 5,000 sats and your Ganamos balance is too low. Add sats in the app, then send it again.")
    expect(text).not.toContain('1,200') // the balance itself isn't repeated
    expect(posts()).toHaveLength(0)
    expect(db.rows('transactions')).toHaveLength(0)
    expect(db.row('profiles', PARENT)!.balance).toBe(1200)
    expect(db.rows('inbound_chore_messages', (r: any) => r.status === 'insufficient_balance')).toHaveLength(1)
    // Still pending: a smaller amount, or the same after topping up
    expect(drafts()[0].claimed_at).toBeNull()
    expect(await reply(await sms('1'))).toContain('Posted! Clean your room, 1,000 sats')
    expect(db.row('profiles', PARENT)!.balance).toBe(200)
  })

  it('a draft refused for balance three times is used up, so answers cannot be farmed for replies', async () => {
    db = setupFamily({ parentBalance: 0 })
    await sms('Clean your room')
    for (let i = 0; i < 3; i++) expect(await reply(await sms('4'))).toContain('Not posted')
    expect(drafts()).toHaveLength(0)
    db.row('profiles', PARENT)!.balance = 10_000
    expect(await reply(await sms('4'))).toBe(EXPIRED)
    expect(posts()).toHaveLength(0)
  })

  it('insufficient balance, then a top-up, then the same digit posts', async () => {
    db = setupFamily({ parentBalance: 0 })
    await sms('Clean your room')
    expect(await reply(await sms('4'))).toContain('Not posted')
    db.row('profiles', PARENT)!.balance = 10_000
    expect(await reply(await sms('4'))).toContain('Posted! Clean your room, 10,000 sats')
    expect(db.row('profiles', PARENT)!.balance).toBe(0)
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
    expect(drafts()).toHaveLength(0)
  })

  it('an unknown number replying with a digit gets the unknown-sender treatment, not a post', async () => {
    await sms('Take out the trash')
    expect(await reply(await sms('4', { from: '+15559990002' }))).toContain("isn't set up")
    expect(posts()).toHaveLength(0)
    expect(drafts()[0].claimed_at).toBeNull()
  })

  it('a kid account is refused, silently, even with a phone on file', async () => {
    const res = await sms('Give me 5000 sats', { from: KID_PHONE })
    expect(drafts()).toHaveLength(0)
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

  it('STOP / HELP are left to Twilio, never posted, and leave a pending draft alone', async () => {
    await sms('Take out the trash')
    expect(await reply(await sms('STOP'))).toBeNull()
    expect(await reply(await sms('help'))).toBeNull()
    expect(posts()).toHaveLength(0)
    expect(drafts()[0].title).toBe('Take out the trash')
  })

  it('too long: not posted, told why', async () => {
    expect(await reply(await sms('x '.repeat(400)))).toContain('too long')
    expect(posts()).toHaveLength(0)
    expect(drafts()).toHaveLength(0)
  })
})

describe('idempotency and limits', () => {
  it('a webhook retry of the digit never posts twice or replies again', async () => {
    await sms('Clean your room', { messageSid: 'SMtitle' })
    const first = await sms('4', { messageSid: 'SMretry' })
    expect(await reply(first)).toContain('Posted')
    const again = await sms('4', { messageSid: 'SMretry' })
    expect(again.status).toBe(200)
    expect(await reply(again)).toBeNull()
    expect(posts()).toHaveLength(1)
    expect(db.row('profiles', PARENT)!.balance).toBe(40_000)
  })

  it('a webhook retry of the title does nothing: no second menu, the draft is not reset', async () => {
    await sms('Clean your room', { messageSid: 'SMt' })
    await sms('Walk the dog')
    expect(await reply(await sms('Clean your room', { messageSid: 'SMt' }))).toBeNull()
    expect(drafts()[0].title).toBe('Walk the dog')
  })

  it('concurrent deliveries of the same digit post once', async () => {
    await sms('Dishes')
    const [a, b] = await Promise.all([sms('2', { messageSid: 'SMrace' }), sms('2', { messageSid: 'SMrace' })])
    const replies = [await reply(a), await reply(b)]
    expect(replies.filter((r) => r?.startsWith('Posted'))).toHaveLength(1)
    expect(replies.filter((r) => r === null)).toHaveLength(1)
    expect(posts()).toHaveLength(1)
  })

  it(`at most ${CHORES_PER_HOUR} titles an hour (menus count, answers don't): the next is refused, told once`, async () => {
    for (let i = 0; i < CHORES_PER_HOUR; i++) {
      expect(await reply(await sms(`Chore ${i}`))).toBe(menu(`Chore ${i}`))
      // The answer to the last menu still goes through at the limit
      expect(await reply(await sms('1'))).toContain('Posted')
    }
    const over = await reply(await sms('One more'))
    expect(over).toContain('Limit')
    expect(await reply(await sms('And another'))).toBeNull()
    expect(drafts()).toHaveLength(0)
    expect(posts()).toHaveLength(CHORES_PER_HOUR)
  })

  it("menus can't be farmed: unanswered titles count against the limit too", async () => {
    for (let i = 0; i < CHORES_PER_HOUR; i++) expect(await reply(await sms(`Chore ${i}`))).toContain('How many sats')
    expect(await reply(await sms('One more'))).toContain('Limit')
    // The pending draft (the last title) can still be answered
    expect(await reply(await sms('1'))).toContain(`Posted! Chore ${CHORES_PER_HOUR - 1}`)
  })

  it('stray digits with no draft count too', async () => {
    for (let i = 0; i < CHORES_PER_HOUR; i++) expect(await reply(await sms('1'))).toBe(EXPIRED)
    expect(await reply(await sms('2'))).toContain('Limit')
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
    expect(await reply(await sms('Chore 2', { messageSid: 'SMy' }))).toBe(menu('Chore 2'))
  })

  it('a failed sender lookup is an error, not an unknown sender: 500, no reply, claim released, the retry posts', async () => {
    const fail = db.failOp
    db.failOp = (op) => (op.table === 'parent_phones' ? { message: 'connection reset' } : fail(op))
    const res = await sms('Clean your room', { messageSid: 'SMlookup' })
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('<Message>')
    expect(db.rows('inbound_chore_messages', (r: any) => r.external_id === 'SMlookup')).toHaveLength(0)
    db.failOp = fail
    expect(await reply(await sms('Clean your room', { messageSid: 'SMlookup' }))).toBe(menu('Clean your room'))
  })

  it('a failed family lookup also releases the claim rather than refusing the parent', async () => {
    const fail = db.failOp
    db.failOp = (op) => (op.table === 'group_members' ? { message: 'boom' } : fail(op))
    expect((await sms('Chore', { messageSid: 'SMfam' })).status).toBe(500)
    expect(db.rows('inbound_chore_messages', (r: any) => r.external_id === 'SMfam')).toHaveLength(0)
    db.failOp = fail
    expect(await reply(await sms('Chore', { messageSid: 'SMfam' }))).toBe(menu('Chore'))
  })

  it('a failed draft save releases the claim so the retry can ask again', async () => {
    const fail = db.failOp
    db.failOp = (op) => (op.table === 'inbound_chore_drafts' && op.op === 'upsert' ? { message: 'down' } : fail(op))
    expect((await sms('Chore', { messageSid: 'SMd' })).status).toBe(500)
    expect(db.rows('inbound_chore_messages', (r: any) => r.external_id === 'SMd')).toHaveLength(0)
    db.failOp = fail
    expect(await reply(await sms('Chore', { messageSid: 'SMd' }))).toBe(menu('Chore'))
  })

  it('a failed claim (database error) is a 500; the retry of the digit posts', async () => {
    await sms('Chore')
    const fail = db.failOp
    db.failOp = (op) => (op.table === 'inbound_chore_drafts' && op.op === 'update' ? { message: 'down' } : fail(op))
    expect((await sms('3', { messageSid: 'SMc' })).status).toBe(500)
    db.failOp = fail
    expect(await reply(await sms('3', { messageSid: 'SMc' }))).toContain('Posted! Chore, 5,000 sats')
    expect(posts()).toHaveLength(1)
  })

  it("a failed kid lookup after the claim gives the draft back; the retry posts", async () => {
    await sms('Ava: feed the dog')
    const fail = db.failOp
    db.failOp = (op) => (op.table === 'group_members' && op.filters.some((f) => f[1] === 'group_id') ? { message: 'boom' } : fail(op))
    expect((await sms('2', { messageSid: 'SMk' })).status).toBe(500)
    expect(drafts()[0].claimed_at).toBeNull()
    db.failOp = fail
    expect(await reply(await sms('2', { messageSid: 'SMk' }))).toContain('Posted! Feed the dog, 2,500 sats for Ava')
  })

  it('only a real not-found is an unknown sender', async () => {
    await sms('Chore', { from: '+15559990001', messageSid: 'SMnf' })
    expect(db.rows('inbound_chore_messages', (r: any) => r.external_id === 'SMnf')[0].status).toBe('unknown_sender')
  })
})
