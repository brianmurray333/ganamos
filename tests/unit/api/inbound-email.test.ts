/**
 * POST /api/inbound/email (app/api/inbound/email/route.ts): a parent emails a
 * chore to the inbound address; Resend posts an `email.received` webhook.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('@/lib/sms-alerts', () => ({ alertLargePostBounty: vi.fn(async () => {}) }))
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn(async () => ({ success: true, messageId: 'out-1' })) }))

import { POST } from '@/app/api/inbound/email/route'
import { sendEmail } from '@/lib/email'
import { svixSignature } from '@/lib/inbound/signatures'
import type { FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'
import { setupFamily, PARENT, FAMILY, KID_BEN, PARENT_EMAIL, LONER } from '@/tests/unit/helpers/inbound-chores-fixtures'

const SECRET = 'whsec_' + Buffer.from('resend-inbound-test-secret-32byt').toString('base64')
const INBOUND = 'chores@in.example.com'
const AUTH_OK = 'amazonses.com; spf=pass smtp.mailfrom=example.com; dkim=pass header.d=example.com; dmarc=pass header.from=example.com'

let db: FakeSupabase
let n = 0
const sent = () => vi.mocked(sendEmail).mock.calls

function email(over: Record<string, any> = {}, opts: { signature?: string | null; secret?: string; ts?: number; svixId?: string } = {}) {
  const emailId = over.email_id ?? `email-${++n}`
  const body = JSON.stringify({
    type: over.type ?? 'email.received',
    created_at: new Date().toISOString(),
    data: {
      email_id: emailId,
      from: 'Pat Example <Parent@Example.com>',
      to: [INBOUND],
      subject: 'Clean your room',
      text: '',
      message_id: '<abc@mail.example.com>',
      headers: { 'Authentication-Results': AUTH_OK },
      ...over,
    },
  })
  const svixId = opts.svixId ?? `msg_${n}`
  const ts = String(opts.ts ?? Math.floor(Date.now() / 1000))
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'svix-id': svixId, 'svix-timestamp': ts }
  const signature = opts.signature === undefined ? `v1,${svixSignature(opts.secret ?? SECRET, svixId, ts, body)}` : opts.signature
  if (signature !== null) headers['svix-signature'] = signature
  return POST(new Request('https://www.ganamos.earth/api/inbound/email', { method: 'POST', headers, body }))
}

const posts = () => db.rows('posts')

beforeEach(() => {
  process.env.RESEND_INBOUND_WEBHOOK_SECRET = SECRET
  process.env.INBOUND_CHORES_EMAIL = INBOUND
  process.env.INBOUND_EMAIL_AUTHSERV_ID = 'amazonses.com'
  db = setupFamily()
})
afterEach(() => {
  delete process.env.RESEND_INBOUND_WEBHOOK_SECRET
  delete process.env.INBOUND_CHORES_EMAIL
  delete process.env.INBOUND_EMAIL_AUTHSERV_ID
  vi.unstubAllGlobals()
})

describe('signature', () => {
  it('missing, invalid, wrong-secret or stale signatures: 401, nothing recorded', async () => {
    expect((await email({}, { signature: null })).status).toBe(401)
    expect((await email({}, { signature: 'v1,bm9wZQ==' })).status).toBe(401)
    expect((await email({}, { secret: 'whsec_' + Buffer.from('another-secret-another-secret!!!').toString('base64') })).status).toBe(401)
    expect((await email({}, { ts: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(401)
    delete process.env.RESEND_INBOUND_WEBHOOK_SECRET
    expect((await email()).status).toBe(401)
    expect(db.rows('inbound_chore_messages')).toHaveLength(0)
    expect(posts()).toHaveLength(0)
  })

  it('other event types are acknowledged and ignored', async () => {
    const res = await email({ type: 'email.delivered' })
    expect(res.status).toBe(200)
    expect(posts()).toHaveLength(0)
  })
})

describe('posting', () => {
  it('posts the subject to the family with the default reward and emails the parent a confirmation', async () => {
    const res = await email()
    expect(res.status).toBe(200)
    expect(posts()).toHaveLength(1)
    expect(posts()[0]).toMatchObject({ user_id: PARENT, group_id: FAMILY, reward: 5000, title: 'Clean your room' })
    expect(sent()).toHaveLength(1)
    const [to, subject, html, options] = sent()[0] as any[]
    expect(to).toBe(PARENT_EMAIL)
    // A reply in the same thread (Gmail needs the same subject as well as the headers)
    expect(subject).toBe('Re: Clean your room')
    expect(html).toContain('Your chore was posted')
    expect(html).toContain('Clean your room')
    expect(html).toContain('5,000 sats (~$2.00)')
    expect(html).toContain('The whole family')
    expect(html).toContain(`href="https://www.ganamos.earth/post/${posts()[0].id}"`)
    expect(html).toContain('View job')
    expect(html).toContain('email-btn-table') // full width on phones
    expect(options.headers['In-Reply-To']).toBe('<abc@mail.example.com>')
    expect(options.headers['Auto-Submitted']).toBe('auto-replied')
  })

  it('email is unchanged by the SMS reward menu: posts right away at the default reward, no draft', async () => {
    await email({ subject: 'Take out the trash' })
    expect(posts()).toHaveLength(1)
    expect(posts()[0]).toMatchObject({ title: 'Take out the trash', reward: 5000 })
    expect(db.rows('inbound_chore_drafts')).toHaveLength(0)
    expect((sent()[0] as any[])[2]).not.toContain('How many sats')
    // A digit by email is a chore titled "4", not a menu answer
    await email({ subject: '4' })
    expect(posts()).toHaveLength(2)
    expect(posts()[1]).toMatchObject({ title: '4', reward: 5000 })
  })

  it('subject + body; "for Ben" in the subject assigns it', async () => {
    await email({ subject: 'Take out the trash for Ben', text: 'Both cans please\n\n-- \nPat' })
    expect(posts()[0]).toMatchObject({ assigned_to: KID_BEN, group_id: null, title: 'Take out the trash' })
    expect(posts()[0].description).toBe('Take out the trash\nBoth cans please')
  })

  it('fetches the body from the Resend API when the webhook has only metadata', async () => {
    process.env.RESEND_API_KEY = 're_test'
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      id: 'meta-1', from: 'parent@example.com', to: [INBOUND], subject: 'Water the plants', text: 'Water the plants',
      headers: [{ name: 'Authentication-Results', value: AUTH_OK }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await email({ email_id: 'meta-1', subject: undefined, text: undefined, headers: undefined })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String((fetchMock.mock.calls[0] as any[])[0])).toBe('https://api.resend.com/emails/receiving/meta-1')
    expect(posts()[0]).toMatchObject({ title: 'Water the plants' })
    delete process.env.RESEND_API_KEY
  })

  it('a failed fetch is a 500 (Resend retries) and claims nothing', async () => {
    process.env.RESEND_API_KEY = 're_test'
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 503 })))
    const res = await email({ email_id: 'meta-2', subject: undefined, text: undefined, headers: undefined })
    expect(res.status).toBe(500)
    expect(db.rows('inbound_chore_messages')).toHaveLength(0)
    delete process.env.RESEND_API_KEY
  })
})

describe('rejections', () => {
  it('insufficient balance: no post, an email reply to the parent', async () => {
    db = setupFamily({ parentBalance: 100 })
    await email()
    expect(posts()).toHaveLength(0)
    expect(db.row('profiles', PARENT)!.balance).toBe(100)
    expect(sent()).toHaveLength(1)
    const [to, subject, html] = sent()[0] as any[]
    expect(to).toBe(PARENT_EMAIL)
    expect(subject).toBe('Re: Clean your room')
    expect(html).toContain('Chore not posted')
    expect(html).toContain('5,000 sats (~$2.00)')
    expect(html).toContain('href="https://www.ganamos.earth/wallet/deposit"')
    expect(html).toContain('Add sats')
  })

  it('without the inbound Message-ID the subject says what happened', async () => {
    await email({ message_id: undefined, subject: 'Rake the leaves for Ben' })
    const [, subject, html, options] = sent()[0] as any[]
    expect(subject).toBe('Posted: Rake the leaves')
    expect(options.headers['In-Reply-To']).toBeUndefined()
    expect(html).toContain('Ben')
  })

  it('a From that failed (or lacks trustworthy) authentication: not posted, no reply', async () => {
    await email({ headers: { 'Authentication-Results': 'amazonses.com; spf=fail smtp.mailfrom=evil.test; dkim=none; dmarc=fail' } })
    await email({ headers: { 'Authentication-Results': 'evil.test; dmarc=pass' } }) // forged header, untrusted id
    await email({ headers: {} })
    delete process.env.INBOUND_EMAIL_AUTHSERV_ID
    await email() // nothing trusted configured: fails closed
    expect(posts()).toHaveLength(0)
    expect(sent()).toHaveLength(0)
    expect(db.rows('inbound_chore_messages').map((r: any) => r.status)).toEqual(['auth_failed', 'auth_failed', 'auth_failed', 'auth_failed'])
  })

  it('a structured DMARC pass from Resend is accepted', async () => {
    delete process.env.INBOUND_EMAIL_AUTHSERV_ID
    await email({ headers: {}, dmarc: { result: 'pass' } })
    expect(posts()).toHaveLength(1)
  })

  it('unknown senders get no reply (no backscatter) and nothing posts', async () => {
    await email({ from: 'stranger@example.com' })
    expect(posts()).toHaveLength(0)
    expect(sent()).toHaveLength(0)
    expect(db.rows('inbound_chore_messages')[0].status).toBe('unknown_sender')
  })

  it('a look-alike address (wildcards, plus-tags) does not match the parent', async () => {
    await email({ from: 'parent%@example.com' })
    await email({ from: 'parent+x@example.com' })
    await email({ from: 'p_rent@example.com' })
    expect(posts()).toHaveLength(0)
  })

  it('an unconfirmed login email does not count', async () => {
    db.row('profiles', PARENT)!.unconfirmed = true
    await email()
    expect(posts()).toHaveLength(0)
    expect(sent()).toHaveLength(0)
  })

  it('a kid account (@ganamos.app) is refused without a reply', async () => {
    await email({ from: 'child-3@ganamos.app' })
    expect(posts()).toHaveLength(0)
    expect(sent()).toHaveLength(0)
  })

  it('replies go to the account email, never to a Reply-To the message claims', async () => {
    await email({ reply_to: ['attacker@evil.test'], headers: { 'Authentication-Results': AUTH_OK, 'Reply-To': 'attacker@evil.test' } })
    expect((sent()[0] as any[])[0]).toBe(PARENT_EMAIL)
  })

  it('auto-replies and mail not addressed to the chores address are ignored', async () => {
    await email({ headers: { 'Authentication-Results': AUTH_OK, 'Auto-Submitted': 'auto-replied' } })
    await email({ to: ['someone-else@in.example.com'] })
    expect(posts()).toHaveLength(0)
    expect(sent()).toHaveLength(0)
  })

  it('an adult with no family is told to set one up', async () => {
    await email({ from: 'loner@example.com', headers: { 'Authentication-Results': 'amazonses.com; dmarc=pass' } })
    expect(posts()).toHaveLength(0)
    expect((sent()[0] as any[])[0]).toBe('loner@example.com')
    expect(db.rows('inbound_chore_messages')[0]).toMatchObject({ user_id: LONER, status: 'not_parent' })
  })
})

describe('lookup failures', () => {
  it('a database error looking up the sender: 500 (Resend retries), no reply, claim released', async () => {
    const fail = db.failOp
    db.failOp = (op) => (op.table === 'profiles' && op.op === 'select' ? { message: 'timeout' } : fail(op))
    expect((await email({ email_id: 'lk-1' })).status).toBe(500)
    expect(sent()).toHaveLength(0)
    expect(db.rows('inbound_chore_messages')).toHaveLength(0)
    db.failOp = fail
    expect((await email({ email_id: 'lk-1' })).status).toBe(200)
    expect(posts()).toHaveLength(1)
  })

  it('an auth lookup failure throws; a missing login is just not found', async () => {
    const admin = (db.adminClient.auth as any).admin
    admin.getUserById.mockResolvedValueOnce({ data: { user: null }, error: { status: 500, message: 'upstream error' } })
    expect((await email({ email_id: 'lk-2' })).status).toBe(500)
    expect(db.rows('inbound_chore_messages')).toHaveLength(0)
    admin.getUserById.mockResolvedValueOnce({ data: { user: null }, error: { status: 404, message: 'User not found' } })
    expect((await email({ email_id: 'lk-3' })).status).toBe(200)
    expect(db.rows('inbound_chore_messages')[0]).toMatchObject({ external_id: 'lk-3', status: 'unknown_sender' })
    expect(posts()).toHaveLength(0)
  })
})

describe('idempotency', () => {
  it('the same email delivered twice posts and replies once', async () => {
    await email({ email_id: 'dup-1' })
    await email({ email_id: 'dup-1' }, { svixId: 'msg_other' })
    expect(posts()).toHaveLength(1)
    expect(sent()).toHaveLength(1)
    expect(db.row('profiles', PARENT)!.balance).toBe(45_000)
  })
})
