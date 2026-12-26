/**
 * A family on the in-memory Supabase fake for the text / email chore tests,
 * plus create_post_atomic with the SQL's balance semantics (and posts.id as
 * the key), and the UNIQUE (channel, external_id) constraint on
 * inbound_chore_messages.
 * Made-up people only (the repo is public).
 */
import { vi } from 'vitest'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const id = (k: number) => `00000000-0000-4000-8000-${String(k).padStart(12, '0')}`

export const PARENT = id(1)
export const CO_PARENT = id(2)
export const KID_AVA = id(3)
export const KID_BEN = id(4)
export const KID_MANAGED = id(5)
export const LONER = id(6) // an adult with no family
export const OTHER_PARENT = id(7)
export const FAMILY = id(100)
export const OTHER_FAMILY = id(101)

export const PARENT_PHONE = '+15551230001'
export const KID_PHONE = '+15551230005'
export const PARENT_EMAIL = 'parent@example.com'
export const PRICE_USD = 40_000 // -> default reward 5,000 sats

export function setupFamily(opts: { parentBalance?: number; priceAgeMs?: number } = {}): FakeSupabase {
  const db = createFakeSupabase({
    profiles: [
      { id: PARENT, name: 'Pat Example', email: PARENT_EMAIL, status: 'active', balance: opts.parentBalance ?? 50_000, avatar_url: null },
      { id: CO_PARENT, name: 'Sam Example', email: 'coparent@example.com', status: 'active', balance: 0 },
      { id: KID_AVA, name: 'Ava Example', username: 'ava-e', email: 'child-1@ganamos.app', status: 'active', balance: 0 },
      { id: KID_BEN, name: 'Ben Example', username: 'benny', email: 'child-2@ganamos.app', status: 'active', balance: 0 },
      { id: KID_MANAGED, name: 'Cody Example', username: 'cody', email: 'child-3@ganamos.app', status: 'active', balance: 99_000 },
      { id: LONER, name: 'Lee Nofamily', email: 'loner@example.com', status: 'active', balance: 50_000 },
      { id: OTHER_PARENT, name: 'Other Parent', email: 'other@example.com', status: 'active', balance: 50_000 },
    ],
    groups: [
      { id: FAMILY, name: 'Example Family', kind: 'family' },
      { id: OTHER_FAMILY, name: 'Other Family', kind: 'family' },
    ],
    group_members: [
      { id: 'gm1', group_id: FAMILY, user_id: PARENT, role: 'admin', status: 'approved' },
      { id: 'gm2', group_id: FAMILY, user_id: CO_PARENT, role: 'admin', status: 'approved' },
      { id: 'gm3', group_id: FAMILY, user_id: KID_AVA, role: 'member', status: 'approved' },
      { id: 'gm4', group_id: FAMILY, user_id: KID_BEN, role: 'member', status: 'approved' },
      { id: 'gm5', group_id: FAMILY, user_id: KID_MANAGED, role: 'member', status: 'approved' },
      { id: 'gm6', group_id: OTHER_FAMILY, user_id: OTHER_PARENT, role: 'admin', status: 'approved' },
    ],
    connected_accounts: [
      { id: 'ca1', primary_user_id: PARENT, connected_user_id: KID_AVA, via_family: null },
      { id: 'ca2', primary_user_id: PARENT, connected_user_id: KID_BEN, via_family: null },
      { id: 'ca3', primary_user_id: PARENT, connected_user_id: KID_MANAGED, via_family: null },
    ],
    parent_phones: [
      { id: 'pp1', user_id: PARENT, phone_e164: PARENT_PHONE, verified_at: '2026-12-01T00:00:00Z' },
      // A row like this can't be created through the API; the sender check refuses it anyway
      { id: 'pp2', user_id: KID_MANAGED, phone_e164: KID_PHONE, verified_at: '2026-12-01T00:00:00Z' },
    ],
    bitcoin_prices: [
      { id: 'bp1', currency: 'USD', price: String(PRICE_USD), created_at: new Date(Date.now() - (opts.priceAgeMs ?? 60_000)).toISOString() },
    ],
    inbound_chore_messages: [],
    inbound_chore_drafts: [],
    posts: [],
    transactions: [],
  }).install()

  // UNIQUE (channel, external_id)
  db.failOp = (op) => {
    if (op.table === 'inbound_chore_messages' && op.op === 'insert') {
      const row = op.payload
      const clash = db.rows('inbound_chore_messages', (r) => r.channel === row.channel && r.external_id === row.external_id)
      if (clash.length) return { code: '23505', message: 'duplicate key value violates unique constraint' }
    }
    return null
  }

  // create_post_atomic, service role path: balance check, post + ledger + debit
  db.rpcHandlers.create_post_atomic = (args: any, role) => {
    if (role !== 'admin') return { data: null, error: { code: '42501', message: 'Unauthorized account' } }
    const profile = db.row('profiles', args.p_user_id)
    if (!profile) return { data: null, error: { code: 'P0002', message: 'User profile not found' } }
    if (db.row('posts', args.p_post_id)) return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "posts_pkey"' } }
    if (profile.balance < args.p_reward) return { data: null, error: { code: 'P0001', message: 'Insufficient balance' } }
    profile.balance -= args.p_reward
    const txId = `tx-${db.tables.transactions.length + 1}`
    db.tables.transactions.push({ id: txId, user_id: args.p_user_id, type: 'internal', amount: -args.p_reward, status: 'completed', memo: args.p_memo })
    db.tables.posts.push({
      id: args.p_post_id,
      user_id: args.p_user_id,
      title: args.p_title,
      description: args.p_description,
      reward: args.p_reward,
      group_id: args.p_group_id,
      assigned_to: args.p_assigned_to,
      created_by: args.p_created_by,
      image_url: args.p_image_url,
      funding_transaction_id: txId,
    })
    return { data: { success: true, post_id: args.p_post_id, transaction_id: txId, new_balance: profile.balance }, error: null }
  }

  // supabase.auth.admin.getUserById for the email sender check
  ;(db.adminClient.auth as any).admin = {
    getUserById: vi.fn(async (uid: string) => {
      const p = db.row('profiles', uid)
      if (!p) return { data: { user: null }, error: { message: 'not found' } }
      return { data: { user: { id: uid, email: p.email, email_confirmed_at: p.unconfirmed ? null : '2026-01-01T00:00:00Z' } }, error: null }
    }),
  }
  return db
}
