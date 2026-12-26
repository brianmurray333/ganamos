/**
 * Integration: text / email a chore (20261224020000_inbound_chores.sql,
 * 20261226040000_inbound_chore_drafts.sql and lib/inbound/chores.ts) against
 * the real database.
 *
 * The four tables are server-only; a webhook retry can't claim a message
 * twice (UNIQUE); a texted title saves one draft per parent and posts
 * nothing; the 1-4 answer claims the draft once (even when two arrive
 * together) and goes through the real create_post_atomic: posted to the
 * family with that reward debited and the ledger entry linked, or refused for
 * insufficient balance with nothing written and the draft still usable.
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import { getServiceClient, getAnonClient, getAuthenticatedClient, seedUser, queryDB, queryOne } from './helpers'
import { handleInboundChore, userIdForPhone } from '@/lib/inbound/chores'

const phones: string[] = []
const externalIds: string[] = []
const prices: string[] = []

afterEach(async () => {
  if (prices.length) {
    await queryDB('DELETE FROM bitcoin_prices WHERE id = ANY($1::uuid[])', [prices])
    prices.length = 0
  }
  if (externalIds.length) {
    await queryDB('DELETE FROM inbound_chore_messages WHERE external_id = ANY($1::text[])', [externalIds])
    externalIds.length = 0
  }
  if (phones.length) {
    await queryDB('DELETE FROM inbound_chore_drafts WHERE phone_e164 = ANY($1::text[])', [phones])
    await queryDB('DELETE FROM parent_phones WHERE phone_e164 = ANY($1::text[])', [phones])
    phones.length = 0
  }
})

const newPhone = () => {
  const p = `+1555${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`
  phones.push(p)
  return p
}
const newSid = () => {
  const s = `SMtest${crypto.randomUUID().replace(/-/g, '')}`
  externalIds.push(s)
  return s
}

async function seedParentWithFamily(balance: number) {
  const parent = await seedUser({ email: `parent-${crypto.randomUUID().slice(0, 8)}@example.com`, balance })
  const { data: family, error } = await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family' as any)
  expect(error).toBeNull()
  const phone = newPhone()
  await queryDB('INSERT INTO parent_phones (user_id, phone_e164) VALUES ($1, $2)', [parent.id, phone])
  return { parent, family: family as unknown as string, phone }
}

function text(phone: string, body: string, sid = newSid()) {
  const db = getServiceClient()
  return handleInboundChore({ db, channel: 'sms', externalId: sid, sender: phone, text: body, findUserId: () => userIdForPhone(db, phone) })
}

describe('inbound chores tables', () => {
  it('are server-only: anon and signed-in users can neither read nor write them', async () => {
    const { parent } = await seedParentWithFamily(0)
    for (const client of [getAnonClient(), getAuthenticatedClient(parent.id)]) {
      for (const table of ['parent_phones', 'phone_verifications', 'inbound_chore_messages', 'inbound_chore_drafts']) {
        const { data } = await client.from(table as any).select('*')
        expect(data ?? []).toEqual([])
      }
      const ins = await client.from('parent_phones' as any).insert({ user_id: parent.id, phone_e164: '+15550001111' })
      expect(ins.error).not.toBeNull()
      const claim = await client.from('inbound_chore_messages' as any).insert({ channel: 'sms', external_id: 'SMforged' })
      expect(claim.error).not.toBeNull()
      const draft = await client.from('inbound_chore_drafts' as any).insert({
        user_id: parent.id, family_id: parent.id, phone_e164: '+15550001111', title: 'x', description: 'x',
        post_id: crypto.randomUUID(), expires_at: new Date(Date.now() + 60_000).toISOString(),
      })
      expect(draft.error).not.toBeNull()
      const upd = await client.from('inbound_chore_drafts' as any).update({ claimed_at: null }).eq('user_id', parent.id).select()
      expect(upd.data ?? []).toEqual([])
    }
  })

  it('drafts: one per parent, at most 30 minutes, title and number checked', async () => {
    const { parent, family, phone } = await seedParentWithFamily(0)
    const ins = (title: string, minutes = 30) =>
      queryDB(
        `INSERT INTO inbound_chore_drafts (user_id, family_id, phone_e164, title, description, post_id, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $4, gen_random_uuid(), NOW(), NOW() + make_interval(mins => $5))`,
        [parent.id, family, phone, title, minutes],
      )
    await ins('Dishes')
    await expect(ins('Laundry')).rejects.toThrow(/duplicate|unique/i)
    await queryDB('DELETE FROM inbound_chore_drafts WHERE user_id = $1', [parent.id])
    await expect(ins('Dishes', 31)).rejects.toThrow()
    await expect(ins('')).rejects.toThrow()
    await expect(ins('x'.repeat(51))).rejects.toThrow()
  })

  it('a message id can be claimed once; phone numbers must be E.164', async () => {
    const sid = newSid()
    await queryDB(`INSERT INTO inbound_chore_messages (channel, external_id) VALUES ('sms', $1)`, [sid])
    await expect(queryDB(`INSERT INTO inbound_chore_messages (channel, external_id) VALUES ('sms', $1)`, [sid])).rejects.toThrow(/duplicate|unique/i)
    const user = await seedUser()
    await expect(queryDB('INSERT INTO parent_phones (user_id, phone_e164) VALUES ($1, $2)', [user.id, '555-1234'])).rejects.toThrow()
  })
})

describe('a texted chore through create_post_atomic', () => {
  // Our own newest price: other test files leave rows behind (one at $100,
  // which would make the default reward far above the post reward cap)
  beforeEach(async () => {
    const price = await queryOne<{ id: string }>(
      `INSERT INTO bitcoin_prices (price, currency, source, created_at) VALUES (40000, 'USD', 'test', NOW() + INTERVAL '1 second') RETURNING id`
    )
    prices.push(price.id)
  })

  it('a title posts nothing; the answer posts that reward, debits the parent and links the ledger entry', async () => {
    const { parent, family, phone } = await seedParentWithFamily(20_000)
    const ask = await text(phone, 'Take out the trash')
    expect(ask.status).toBe('drafted')
    expect(ask.reply).toBe('How many sats for "Take out the trash"? Reply 1, 2, 3 or 4:\n1) 1k\n2) 2.5k\n3) 5k\n4) 10k')
    expect(await queryDB('SELECT id FROM posts WHERE user_id = $1', [parent.id])).toHaveLength(0)
    expect((await queryOne<{ balance: number }>('SELECT balance FROM profiles WHERE id = $1', [parent.id])).balance).toBe(20_000)

    const outcome = await text(phone, '2')
    expect(outcome.status).toBe('posted')
    expect(outcome.reply).toBe(`Posted! Take out the trash, 2,500 sats for the family: ${outcome.job!.url}`)
    const post = await queryOne<any>('SELECT * FROM posts WHERE id = $1', [outcome.postId])
    expect(post).toMatchObject({ user_id: parent.id, group_id: family, title: 'Take out the trash' })
    expect(Number(post.reward)).toBe(2500)
    expect(post.funding_transaction_id).toBeTruthy()
    expect((await queryOne<{ balance: number }>('SELECT balance FROM profiles WHERE id = $1', [parent.id])).balance).toBe(17_500)
    expect(await queryDB('SELECT id FROM inbound_chore_drafts WHERE user_id = $1', [parent.id])).toHaveLength(0)
    expect((await text(phone, '2')).reply).toBe('That request expired. Text the job again.')
  })

  it('two answers at once post once', async () => {
    const { parent, phone } = await seedParentWithFamily(20_000)
    await text(phone, 'Dishes')
    const results = await Promise.all([text(phone, '1'), text(phone, '4'), text(phone, '3')])
    expect(results.filter((r) => r.status === 'posted')).toHaveLength(1)
    expect(await queryDB('SELECT id FROM posts WHERE user_id = $1', [parent.id])).toHaveLength(1)
  })

  it("another parent's number can't answer this parent's draft", async () => {
    const a = await seedParentWithFamily(20_000)
    const b = await seedParentWithFamily(20_000)
    await text(a.phone, 'Dishes')
    expect((await text(b.phone, '4')).status).toBe('expired')
    expect(await queryDB('SELECT id FROM posts WHERE user_id = ANY($1::uuid[])', [[a.parent.id, b.parent.id]])).toHaveLength(0)
    expect((await text(a.phone, '1')).status).toBe('posted')
  })

  it('insufficient balance: refused, nothing posted or debited, the draft still usable', async () => {
    const { parent, phone } = await seedParentWithFamily(1500)
    await text(phone, 'Clean your room')
    const outcome = await text(phone, '3')
    expect(outcome.status).toBe('insufficient_balance')
    expect(outcome.reply).toContain('Not posted')
    expect(await queryDB('SELECT id FROM posts WHERE user_id = $1', [parent.id])).toHaveLength(0)
    expect((await queryOne<{ balance: number }>('SELECT balance FROM profiles WHERE id = $1', [parent.id])).balance).toBe(1500)
    expect((await text(phone, '1')).status).toBe('posted')
  })

  it('the same message twice acts once', async () => {
    const { parent, phone } = await seedParentWithFamily(20_000)
    await text(phone, 'Dishes')
    const sid = newSid()
    expect((await text(phone, '3', sid)).status).toBe('posted')
    expect((await text(phone, '3', sid)).status).toBe('duplicate')
    expect(await queryDB('SELECT id FROM posts WHERE user_id = $1', [parent.id])).toHaveLength(1)
  })
})

describe('an emailed chore through create_post_atomic', () => {
  beforeEach(async () => {
    const price = await queryOne<{ id: string }>(
      `INSERT INTO bitcoin_prices (price, currency, source, created_at) VALUES (40000, 'USD', 'test', NOW() + INTERVAL '1 second') RETURNING id`
    )
    prices.push(price.id)
  })

  function mail(parentId: string, body: string, sid = newSid()) {
    const db = getServiceClient()
    return handleInboundChore({ db, channel: 'email', externalId: sid, sender: 'x@example.com', text: body, findUserId: async () => parentId })
  }

  it('posts right away with the default reward', async () => {
    const { parent } = await seedParentWithFamily(20_000)
    const outcome = await mail(parent.id, 'Clean your room')
    expect(outcome.status).toBe('posted')
    expect(outcome.reply).toBe(`Posted! Clean your room, 5,000 sats for the family: ${outcome.job!.url}`)
    expect((await queryOne<{ balance: number }>('SELECT balance FROM profiles WHERE id = $1', [parent.id])).balance).toBe(15_000)
  })

  it('a bad cached price ($100) still posts at the fallback reward instead of tripping the reward cap', async () => {
    const bad = await queryOne<{ id: string }>(
      `INSERT INTO bitcoin_prices (price, currency, source, created_at) VALUES (100, 'USD', 'test', NOW() + INTERVAL '2 seconds') RETURNING id`
    )
    prices.push(bad.id)
    const { parent } = await seedParentWithFamily(20_000)
    const outcome = await mail(parent.id, 'Feed the cat')
    expect(outcome.status).toBe('posted')
    expect(outcome.reply).toContain('5,000 sats')
  })
})

describe('reserve_phone_verification', () => {
  const hash = () => crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '')
  const expires = () => new Date(Date.now() + 10 * 60_000).toISOString()
  const reserve = (client: any, userId: string, phone: string) =>
    client.rpc('reserve_phone_verification', { p_id: crypto.randomUUID(), p_user_id: userId, p_phone: phone, p_code_hash: hash(), p_expires_at: expires() })

  afterEach(async () => {
    if (phones.length) await queryDB('DELETE FROM phone_verifications WHERE phone_e164 = ANY($1::text[])', [phones])
  })

  it('is service-role only', async () => {
    const user = await seedUser()
    const phone = newPhone()
    for (const client of [getAnonClient(), getAuthenticatedClient(user.id)]) {
      const { error } = await reserve(client, user.id, phone)
      expect(error).not.toBeNull()
    }
    const rows = await queryDB('SELECT id FROM phone_verifications WHERE phone_e164 = $1', [phone])
    expect(rows).toHaveLength(0)
  })

  it('3 an hour per user, even when the requests arrive together', async () => {
    const user = await seedUser()
    const phone = newPhone()
    const results = await Promise.all(Array.from({ length: 8 }, () => reserve(getServiceClient(), user.id, phone)))
    expect(results.every((r: any) => r.error === null)).toBe(true)
    expect(results.filter((r: any) => r.data?.ok === true)).toHaveLength(3)
    const rows = await queryDB('SELECT id FROM phone_verifications WHERE user_id = $1', [user.id])
    expect(rows).toHaveLength(3)
  })

  it('5 a day per number, across users; 6 a day per user', async () => {
    const phone = newPhone()
    const users = await Promise.all(Array.from({ length: 6 }, () => seedUser()))
    const outcomes = []
    for (const u of users) outcomes.push((await reserve(getServiceClient(), u.id, phone)).data?.ok)
    expect(outcomes).toEqual([true, true, true, true, true, false])

    const user = await seedUser()
    const mine = [newPhone(), newPhone()]
    await queryDB(
      `INSERT INTO phone_verifications (user_id, phone_e164, code_hash, expires_at, created_at)
       SELECT $1, $2, repeat('a', 64), NOW(), NOW() - INTERVAL '3 hours' FROM generate_series(1, 6)`,
      [user.id, mine[0]]
    )
    expect((await reserve(getServiceClient(), user.id, mine[1])).data).toMatchObject({ ok: false, reason: 'rate_limited' })
  })

  it('refuses a malformed number, hash or expiry', async () => {
    const user = await seedUser()
    const svc = getServiceClient() as any
    const base = { p_id: crypto.randomUUID(), p_user_id: user.id, p_phone: newPhone(), p_code_hash: hash(), p_expires_at: expires() }
    expect((await svc.rpc('reserve_phone_verification', { ...base, p_phone: '555-1234' })).error).not.toBeNull()
    expect((await svc.rpc('reserve_phone_verification', { ...base, p_code_hash: '123456' })).error).not.toBeNull()
    expect((await svc.rpc('reserve_phone_verification', { ...base, p_expires_at: new Date(Date.now() + 86400_000).toISOString() })).error).not.toBeNull()
  })
})
