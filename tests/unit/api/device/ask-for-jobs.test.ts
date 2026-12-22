/**
 * POST /api/device/ask-for-jobs (app/api/device/ask-for-jobs/route.ts)
 *
 * A kid's pet asks the kid's linked parents for more jobs by email. Only a
 * paired pet whose owner is an active kid with an active linked parent may
 * ask; the one-an-hour limit comes from record_job_ask.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const sendJobAskEmail = vi.hoisted(() => vi.fn(async () => ({ success: true })))
vi.mock('@/lib/transaction-emails', () => ({ sendJobAskEmail }))

import { POST } from '@/app/api/device/ask-for-jobs/route'
import { askRecipientsLabel } from '@/lib/job-asks'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

// A new pet id per test keeps the in-memory per-minute guard out of the way
let DEVICE = 'device-0'
let deviceN = 0
const KID = 'kid-1'
const MOM = 'mom-1'
const DAD = 'dad-1'

let db: FakeSupabase
let lastAsk: number | null

function setup({
  owner = KID,
  parents = [MOM, DAD] as string[],
  kidStatus = 'active',
  momStatus = 'active',
  deviceStatus = 'paired',
  coins = 40,
} = {}) {
  DEVICE = `device-${++deviceN}`
  db = createFakeSupabase({
    devices: [{ id: DEVICE, user_id: owner, status: deviceStatus, pet_type: 'rabbit', pet_name: 'Biscuit' }],
    connected_accounts: parents.map((p, i) => ({ id: `c${i}`, primary_user_id: p, connected_user_id: KID })),
    profiles: [
      { id: KID, name: 'Brynn Murray', email: 'kid@example.com', status: kidStatus, pet_coins: coins },
      { id: MOM, name: 'Annie Murray', email: 'annie@example.com', status: momStatus },
      { id: DAD, name: 'Brian Murray', email: 'brian@example.com', status: 'active' },
    ],
    job_asks: [],
  }).install()
  lastAsk = null
  db.rpcHandlers.record_job_ask = ({ p_child_id }: any) => {
    expect(p_child_id).toBe(owner)
    const now = Date.now()
    if (lastAsk !== null && now - lastAsk < 3600_000) {
      return { data: { ok: false, reason: 'too_soon', next_allowed_at: new Date(lastAsk + 3600_000).toISOString() }, error: null }
    }
    lastAsk = now
    db.tables.job_asks.push({ id: 'ask-1', child_id: p_child_id })
    return { data: { ok: true, id: 'ask-1' }, error: null }
  }
}

const ask = async (body: Record<string, unknown> = {}) => {
  const res = await POST(
    new Request('http://localhost:3000/api/device/ask-for-jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': DEVICE },
      body: JSON.stringify({ deviceId: DEVICE, openJobs: 0, ...body }),
    }) as any,
  )
  return { status: res.status, body: await res.json() }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('POST /api/device/ask-for-jobs', () => {
  it('emails each active parent and names them for the pet', async () => {
    setup()
    const { status, body } = await ask({ openJobs: 2 })
    expect(status).toBe(200)
    expect(body).toEqual({ success: true, sentTo: 'Annie & Brian' })
    const to = sendJobAskEmail.mock.calls.map((c: any) => c[0].toEmail).sort()
    expect(to).toEqual(['annie@example.com', 'brian@example.com'])
    expect((sendJobAskEmail.mock.calls[0] as any)[0]).toMatchObject({ childName: 'Brynn Murray', openJobs: 2 })
  })

  it('allows one ask an hour', async () => {
    setup()
    expect((await ask()).status).toBe(200)
    const again = await ask()
    expect(again.status).toBe(429)
    expect(again.body.reason).toBe('too_soon')
    expect(sendJobAskEmail).toHaveBeenCalledTimes(2) // only the first ask's two emails
  })

  it('refuses a pet whose owner has no linked parent', async () => {
    setup({ parents: [] })
    const { status, body } = await ask()
    expect(status).toBe(403)
    expect(body.reason).toBe('no_parent')
    expect(sendJobAskEmail).not.toHaveBeenCalled()
  })

  it('skips an inactive parent and refuses an inactive kid', async () => {
    setup({ momStatus: 'deleted' })
    expect((await ask()).body.sentTo).toBe('Brian')
    setup({ kidStatus: 'deleted' })
    expect((await ask()).status).toBe(403)
  })

  it('refuses an unpaired pet', async () => {
    setup({ deviceStatus: 'unpaired' })
    expect((await ask()).status).toBe(404)
    expect(sendJobAskEmail).not.toHaveBeenCalled()
  })

  it('names only the parents whose email went out', async () => {
    setup()
    sendJobAskEmail.mockImplementation(async (p: any) => ({ success: p.toEmail === 'brian@example.com' }))
    const { status, body } = await ask()
    expect(status).toBe(200)
    expect(body.sentTo).toBe('Brian')
    sendJobAskEmail.mockImplementation(async () => ({ success: true }))
  })

  it('takes the ask back when no email went out, so the kid can try again', async () => {
    setup()
    sendJobAskEmail.mockImplementation(async () => ({ success: false }))
    expect((await ask()).status).toBe(502)
    expect(db.tables.job_asks).toHaveLength(0)
    sendJobAskEmail.mockImplementation(async () => ({ success: true }))
  })

  it('a fainted ask uses the pet name and coins from the database, not the request', async () => {
    setup({ coins: 40 })
    const { status } = await ask({ reason: 'fainted', coins: 5, petName: '<b>Hacked</b>' })
    expect(status).toBe(200)
    expect((sendJobAskEmail.mock.calls[0] as any)[0].fainted).toEqual({ petName: 'Biscuit', coins: 40, cost: 100 })
  })

  it('ignores an unknown reason, and the fainted wording when the kid can pay', async () => {
    setup()
    await ask({ reason: '<script>' })
    expect((sendJobAskEmail.mock.calls[0] as any)[0].fainted).toBeNull()
    setup({ coins: 250 })
    await ask({ reason: 'fainted' })
    expect((sendJobAskEmail.mock.calls[2] as any)[0].fainted).toBeNull()
  })

  it('clamps the job count the pet sends', async () => {
    setup()
    await ask({ openJobs: 5000 })
    expect((sendJobAskEmail.mock.calls[0] as any)[0].openJobs).toBe(99)
  })
})

describe('askRecipientsLabel', () => {
  it('uses first names for one or two parents, else "your parents"', () => {
    expect(askRecipientsLabel([{ name: 'Annie Murray' }])).toBe('Annie')
    expect(askRecipientsLabel([{ name: 'Annie M' }, { name: 'Brian M' }])).toBe('Annie & Brian')
    expect(askRecipientsLabel([{ name: 'A' }, { name: 'B' }, { name: 'C' }])).toBe('your parents')
    expect(askRecipientsLabel([{ name: '' }])).toBe('your parents')
  })
})

describe('ask-for-jobs stickers', () => {
  it('passes a listed sticker and the pet kind to the email', async () => {
    setup()
    const { status } = await ask({ openJobs: 1, sticker: 'ma' })
    expect(status).toBe(200)
    expect(sendJobAskEmail).toHaveBeenCalledTimes(2)
    for (const call of sendJobAskEmail.mock.calls as any[]) {
      expect(call[0]).toMatchObject({ pet: 'bunny', sticker: 'ma', openJobs: 1 })
    }
  })

  it('drops a sticker that is not on the list (no free text reaches the email)', async () => {
    setup()
    const { status } = await ask({ sticker: '<b>hi mom</b>' })
    expect(status).toBe(200)
    for (const call of sendJobAskEmail.mock.calls as any[]) expect(call[0].sticker).toBeNull()
  })

  it('sends no sticker when the pet sent none', async () => {
    setup()
    await ask()
    for (const call of sendJobAskEmail.mock.calls as any[]) expect(call[0]).toMatchObject({ pet: 'bunny', sticker: null })
  })
})
