/**
 * Integration: text / email a chore (20261224020000_inbound_chores.sql and
 * lib/inbound/chores.ts) against the real database.
 *
 * The three tables are server-only; a webhook retry can't claim a message
 * twice (UNIQUE); and a texted chore goes through the real
 * create_post_atomic: posted to the family with the reward debited and the
 * ledger entry linked, or refused for insufficient balance with nothing
 * written.
 */
import { describe, it, expect, afterEach } from 'vitest'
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
      for (const table of ['parent_phones', 'phone_verifications', 'inbound_chore_messages']) {
        const { data } = await client.from(table as any).select('*')
        expect(data ?? []).toEqual([])
      }
      const ins = await client.from('parent_phones' as any).insert({ user_id: parent.id, phone_e164: '+15550001111' })
      expect(ins.error).not.toBeNull()
      const claim = await client.from('inbound_chore_messages' as any).insert({ channel: 'sms', external_id: 'SMforged' })
      expect(claim.error).not.toBeNull()
    }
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
  it('posts to the family with the default reward, debits the parent and links the ledger entry', async () => {
    const price = await queryOne<{ id: string }>(`INSERT INTO bitcoin_prices (price, currency, source) VALUES (40000, 'USD', 'test') RETURNING id`)
    prices.push(price.id)
    const { parent, family, phone } = await seedParentWithFamily(20_000)
    const outcome = await text(phone, 'Clean your room')
    expect(outcome.status).toBe('posted')
    expect(outcome.reply).toBe("Posted 'Clean your room' for the family, 5,000 sats.")
    const post = await queryOne<any>('SELECT * FROM posts WHERE id = $1', [outcome.postId])
    expect(post).toMatchObject({ user_id: parent.id, group_id: family, reward: 5000, title: 'Clean your room' })
    expect(post.funding_transaction_id).toBeTruthy()
    const profile = await queryOne<{ balance: number }>('SELECT balance FROM profiles WHERE id = $1', [parent.id])
    expect(profile.balance).toBe(15_000)
  })

  it('insufficient balance: refused, nothing posted or debited', async () => {
    const { parent, phone } = await seedParentWithFamily(100)
    const outcome = await text(phone, 'Clean your room')
    expect(outcome.status).toBe('insufficient_balance')
    expect(outcome.reply).toContain('Not posted')
    const rows = await queryDB('SELECT id FROM posts WHERE user_id = $1', [parent.id])
    expect(rows).toHaveLength(0)
    const profile = await queryOne<{ balance: number }>('SELECT balance FROM profiles WHERE id = $1', [parent.id])
    expect(profile.balance).toBe(100)
  })

  it('the same message twice posts once', async () => {
    const { parent, phone } = await seedParentWithFamily(20_000)
    const sid = newSid()
    expect((await text(phone, 'Dishes', sid)).status).toBe('posted')
    expect((await text(phone, 'Dishes', sid)).status).toBe('duplicate')
    const rows = await queryDB('SELECT id FROM posts WHERE user_id = $1', [parent.id])
    expect(rows).toHaveLength(1)
  })
})
