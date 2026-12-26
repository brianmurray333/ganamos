/**
 * Routes a parent uses while "viewing as" a connected child must refuse a
 * soft-deleted (or suspended) child, using lib/connected-account-access.
 *
 * Soft-delete (app/api/soft-delete-child-account) marks the child's profile
 * deleted but may leave the connected_accounts row and the child's balance in
 * place. The one thing still allowed is moving that leftover balance to the
 * parent's own account with an internal transfer.
 *
 * Runs against the in-memory fake DB; the session client is the cookie
 * (route-handler) client, the admin client is the service role.
 */
import { vi, beforeEach, describe, it, expect } from 'vitest'

vi.mock('next/headers', () => ({
  cookies: vi.fn(() => ({ getAll: () => [], get: vi.fn(), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(() => Promise.resolve(new Headers())),
}))
vi.mock('@supabase/auth-helpers-nextjs', () => ({ createRouteHandlerClient: vi.fn() }))
vi.mock('@/lib/rate-limiter', () => ({
  checkRateLimit: vi.fn(() => ({ allowed: true, remaining: 100, resetTime: Date.now() + 60000, totalRequests: 1 })),
  RATE_LIMITS: {
    WALLET_WITHDRAW: { maxRequests: 3, windowMs: 60000 },
    WALLET_WITHDRAW_HOURLY: { maxRequests: 10, windowMs: 3600000 },
    WALLET_TRANSFER: { maxRequests: 5, windowMs: 60000 },
    WALLET_TRANSFER_HOURLY: { maxRequests: 20, windowMs: 3600000 },
  },
}))
vi.mock('@/lib/security-alerts', () => ({
  sendRateLimitAlert: vi.fn().mockResolvedValue(undefined),
  sendWithdrawalsDisabledAttemptAlert: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/transaction-emails', () => ({
  sendBitcoinSentEmail: vi.fn().mockResolvedValue({ success: true }),
  sendBitcoinReceivedEmail: vi.fn().mockResolvedValue({ success: true }),
}))
vi.mock('@/lib/sms-alerts', () => ({ alertLargeTransfer: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/lightning', () => ({ payInvoice: vi.fn() }))
vi.mock('@/lib/lightning-validation', () => ({
  validateLightningInvoice: vi.fn(() => true),
  isAmountlessInvoice: vi.fn(() => true),
  extractInvoiceAmount: vi.fn(() => null),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/withdrawal-security', () => ({
  WITHDRAWAL_LIMITS: { SYSTEM_HOURLY: 25_000 },
  // Stop right after the authorization check: reaching this means it passed
  checkBalanceReconciliation: vi.fn().mockResolvedValue({ reconciles: false, storedBalance: 0, calculatedBalance: 0, discrepancy: 0 }),
  sendReconciliationAlert: vi.fn().mockResolvedValue(undefined),
  checkWithdrawalLimits: vi.fn(),
  checkSystemWithdrawalThreshold: vi.fn(),
  logWithdrawalAudit: vi.fn(),
  sendWithdrawalApprovalRequest: vi.fn(),
  sendSystemThresholdAlert: vi.fn(),
  emergencyDisableWithdrawals: vi.fn(),
}))

import { createRouteHandlerClient } from '@supabase/auth-helpers-nextjs'
import { checkBalanceReconciliation } from '@/lib/withdrawal-security'
import { createFakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'
import { POST as transfer } from '@/app/api/wallet/transfer/route'
import { POST as withdraw } from '@/app/api/wallet/withdraw/route'
import { GET as listDevices } from '@/app/api/device/list/route'
import { POST as updateDevice } from '@/app/api/device/update/route'
import { POST as removeDevice } from '@/app/api/device/remove/route'
import { POST as registerDevice } from '@/app/api/device/register/route'

const PARENT = 'parent-1'
const ACTIVE_KID = 'kid-active'
const DELETED_KID = 'kid-deleted'
const OTHER_KID = 'kid-of-someone-else'
const STRANGER = 'stranger-1'

function setup() {
  const fake = createFakeSupabase({
    profiles: [
      { id: PARENT, username: 'parent', name: 'Parent', email: 'p@example.com', balance: 0, status: 'active' },
      { id: ACTIVE_KID, username: 'annie', name: 'Annie', email: 'annie@ganamos.app', balance: 300, status: 'active' },
      { id: DELETED_KID, username: 'bob', name: 'Bob', email: 'bob@ganamos.app', balance: 500, status: 'deleted' },
      { id: OTHER_KID, username: 'carl', name: 'Carl', email: 'carl@ganamos.app', balance: 900, status: 'active' },
      { id: STRANGER, username: 'stranger', name: 'Stranger', email: 's@example.com', balance: 0, status: 'active' },
    ],
    connected_accounts: [
      { id: 'c1', primary_user_id: PARENT, connected_user_id: ACTIVE_KID },
      // Soft-delete leaves this row in place
      { id: 'c2', primary_user_id: PARENT, connected_user_id: DELETED_KID },
      { id: 'c3', primary_user_id: STRANGER, connected_user_id: OTHER_KID },
    ],
    transactions: [
      { id: 't1', user_id: ACTIVE_KID, type: 'deposit', amount: 300, status: 'completed' },
      { id: 't2', user_id: DELETED_KID, type: 'deposit', amount: 500, status: 'completed' },
    ],
    devices: [
      { id: 'dev-active', user_id: ACTIVE_KID, pet_name: 'Rex', pet_type: 'dog', pairing_code: 'AAAAAA' },
      { id: 'dev-deleted', user_id: DELETED_KID, pet_name: 'Tom', pet_type: 'cat', pairing_code: 'BBBBBB' },
    ],
    system_settings: [{ id: 'main', withdrawals_enabled: true }],
    activities: [],
  }).install()
  fake.user = { id: PARENT, email: 'p@example.com' }
  vi.mocked(createRouteHandlerClient).mockReturnValue(fake.sessionClient)
  // atomic_transfer, same effect as the SQL function
  fake.rpcHandlers.atomic_transfer = (args: any) => {
    const s = fake.row('profiles', args.p_sender_id)!
    const r = fake.row('profiles', args.p_receiver_id)!
    s.balance -= args.p_amount
    r.balance += args.p_amount
    for (const id of [args.p_sender_tx_id, args.p_receiver_tx_id]) {
      const tx = fake.row('transactions', id)
      if (tx) tx.status = 'completed'
    }
    return { data: { success: true, sender_new_balance: s.balance, receiver_new_balance: r.balance }, error: null }
  }
  return fake
}

const jsonRequest = (url: string, body: unknown) =>
  new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) as any

describe('POST /api/wallet/transfer acting for a child', () => {
  let fake: ReturnType<typeof setup>
  beforeEach(() => { fake = setup() })

  it('moves an active child balance to anyone', async () => {
    const res = await transfer(jsonRequest('http://x/api/wallet/transfer', { fromUserId: ACTIVE_KID, toUsername: 'stranger', amount: 100 }))
    expect(res.status).toBe(200)
    expect(fake.row('profiles', ACTIVE_KID)!.balance).toBe(200)
  })

  it("refuses to send a deleted child's balance to anyone but the parent", async () => {
    const res = await transfer(jsonRequest('http://x/api/wallet/transfer', { fromUserId: DELETED_KID, toUsername: 'stranger', amount: 100 }))
    expect(res.status).toBe(403)
    expect(fake.row('profiles', DELETED_KID)!.balance).toBe(500)
    expect(fake.rows('transactions', (t) => t.type === 'internal')).toHaveLength(0)
  })

  it("lets the parent move a deleted child's remaining balance to themselves", async () => {
    const res = await transfer(jsonRequest('http://x/api/wallet/transfer', { fromUserId: DELETED_KID, toUsername: 'parent', amount: 500 }))
    expect(res.status).toBe(200)
    expect(fake.row('profiles', DELETED_KID)!.balance).toBe(0)
    expect(fake.row('profiles', PARENT)!.balance).toBe(500)
  })

  it("refuses someone else's child", async () => {
    const res = await transfer(jsonRequest('http://x/api/wallet/transfer', { fromUserId: OTHER_KID, toUsername: 'parent', amount: 100 }))
    expect(res.status).toBe(403)
    expect(fake.row('profiles', OTHER_KID)!.balance).toBe(900)
  })
})

describe('POST /api/wallet/transfer to a kid account', () => {
  let fake: ReturnType<typeof setup>
  beforeEach(() => {
    fake = setup()
    // ganamos_can_view_profile for the session user: their own kids only here
    fake.rpcHandlers.ganamos_can_view_profile = (args: any, role: any) => {
      expect(role).toBe('session')
      const linked = fake.rows('connected_accounts', (c) => c.primary_user_id === fake.user!.id && c.connected_user_id === args.p_target)
      return { data: linked.length > 0, error: null }
    }
  })

  it('a parent can send to their own kid', async () => {
    fake.row('profiles', PARENT)!.balance = 1000
    fake.tables.transactions.push({ id: 't0', user_id: PARENT, type: 'deposit', amount: 1000, status: 'completed' })
    const res = await transfer(jsonRequest('http://x/api/wallet/transfer', { toUsername: 'annie', amount: 100 }))
    expect(res.status).toBe(200)
    expect(fake.row('profiles', ACTIVE_KID)!.balance).toBe(400)
  })

  it("someone else's kid answers as an unknown username, and learns nothing about them", async () => {
    fake.row('profiles', PARENT)!.balance = 1000
    const res = await transfer(jsonRequest('http://x/api/wallet/transfer', { toUsername: 'carl', amount: 100 }))
    expect(res.status).toBe(404)
    const body = await res.json()
    expect(JSON.stringify(body)).not.toContain('Carl')
    expect(body.error).toBe('User not found: No user with username "carl"')
    expect(fake.row('profiles', OTHER_KID)!.balance).toBe(900)
    expect(fake.row('profiles', PARENT)!.balance).toBe(1000)
  })
})

describe('POST /api/wallet/withdraw acting for a child', () => {
  beforeEach(() => { setup() })
  const body = (userId: string) => ({ paymentRequest: 'lnbc1test', amount: 100, userId })

  it('refuses a deleted child (its remainder can only be transferred to the parent)', async () => {
    const res = await withdraw(jsonRequest('http://x/api/wallet/withdraw', body(DELETED_KID)))
    expect(res.status).toBe(403)
    expect(checkBalanceReconciliation).not.toHaveBeenCalled()
  })

  it("refuses someone else's child", async () => {
    const res = await withdraw(jsonRequest('http://x/api/wallet/withdraw', body(OTHER_KID)))
    expect(res.status).toBe(403)
    expect(checkBalanceReconciliation).not.toHaveBeenCalled()
  })

  it('lets an active child through the authorization check', async () => {
    await withdraw(jsonRequest('http://x/api/wallet/withdraw', body(ACTIVE_KID)))
    expect(checkBalanceReconciliation).toHaveBeenCalledWith(expect.anything(), ACTIVE_KID)
  })
})

describe('device routes acting for a child', () => {
  let fake: ReturnType<typeof setup>
  beforeEach(() => { fake = setup() })

  it('list: active child ok, deleted child refused', async () => {
    const ok = await listDevices(new Request(`http://x/api/device/list?activeUserId=${ACTIVE_KID}`) as any)
    expect(ok.status).toBe(200)
    expect((await ok.json()).devices).toHaveLength(1)
    const denied = await listDevices(new Request(`http://x/api/device/list?activeUserId=${DELETED_KID}`) as any)
    expect(denied.status).toBe(403)
  })

  it('update: deleted child refused, device untouched', async () => {
    const res = await updateDevice(jsonRequest('http://x/api/device/update', { deviceId: 'dev-deleted', petName: 'X', petType: 'dog', activeUserId: DELETED_KID }))
    expect(res.status).toBe(403)
    expect(fake.row('devices', 'dev-deleted')!.pet_name).toBe('Tom')
  })

  it('remove: deleted child refused, device kept', async () => {
    const res = await removeDevice(jsonRequest('http://x/api/device/remove', { deviceId: 'dev-deleted', activeUserId: DELETED_KID }))
    expect(res.status).toBe(403)
    expect(fake.row('devices', 'dev-deleted')).toBeTruthy()
  })

  it('remove: active child allowed', async () => {
    const res = await removeDevice(jsonRequest('http://x/api/device/remove', { deviceId: 'dev-active', activeUserId: ACTIVE_KID }))
    expect(res.status).toBe(200)
    expect(fake.row('devices', 'dev-active')).toBeUndefined()
  })

  it('register: deleted child refused', async () => {
    const res = await registerDevice(jsonRequest('http://x/api/device/register', { deviceCode: 'CCCCCC', petName: 'Z', petType: 'cat', targetUserId: DELETED_KID }))
    expect(res.status).toBe(403)
    expect(fake.rows('devices', (d) => d.pairing_code === 'CCCCCC')).toHaveLength(0)
  })
})
