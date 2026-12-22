/**
 * Integration: a parent removes a kid, which deletes the kid's account
 * (GET/POST /api/family/remove-kid → lib/remove-kid.ts → remove_kid_account),
 * against the real database with auth mocked to a seeded user.
 */
import { describe, it, expect, vi } from 'vitest'
import { seedUser, seedConnectedAccount, seedDevice, queryDB, queryOne } from './helpers/test-isolation'
import { getAuthenticatedClient, getServiceClient } from './helpers/db-client'

const authState = vi.hoisted(() => ({ userId: null as string | null }))

vi.mock('@supabase/auth-helpers-nextjs', async () => {
  const { getAuthenticatedClient, getAnonClient } = await import('./helpers/db-client')
  return {
    createRouteHandlerClient: vi.fn(() => {
      const client = authState.userId ? getAuthenticatedClient(authState.userId) : getAnonClient()
      const mockClient = Object.create(client)
      const user = authState.userId ? { id: authState.userId } : null
      mockClient.auth = {
        getUser: async () => ({ data: { user }, error: null }),
        getSession: async () => ({ data: { session: user ? { user } : null }, error: null }),
      }
      return mockClient
    }),
  }
})
vi.mock('next/headers', () => ({ cookies: vi.fn(() => ({})) }))

import { GET, POST } from '@/app/api/family/remove-kid/route'
import { POST as memberPOST } from '@/app/api/family/member/route'

const remove = (kidId: string) =>
  POST(new Request('http://localhost/api/family/remove-kid', { method: 'POST', body: JSON.stringify({ kidId }) }))
const preview = (kidId: string) => GET(new Request(`http://localhost/api/family/remove-kid?kidId=${kidId}`))

const balanceOf = async (id: string) =>
  (await queryOne<{ balance: number }>('SELECT balance FROM profiles WHERE id = $1', [id]))!.balance

async function family() {
  const parent = await seedUser({ name: 'Pat Lee', balance: 1000 })
  const kidId = crypto.randomUUID()
  const kid = await seedUser({ id: kidId, name: 'Toots', email: `kid-${kidId.slice(0, 8)}@ganamos.app`, balance: 2400 })
  const sibling = await seedUser({ name: 'Brynn', email: `kid-${crypto.randomUUID().slice(0, 8)}@ganamos.app`, balance: 10 })
  await seedConnectedAccount(parent.id, kid.id)
  await seedConnectedAccount(parent.id, sibling.id)
  const { data: familyId } = await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family')
  return { parent, kid, sibling, familyId: familyId as string }
}

/** A job the parent posted for the kid, its reward paid for (as create_post_atomic records it) */
async function fundedJobFor(posterId: string, kidId: string, reward = 500) {
  const service = getServiceClient()
  const { data: tx, error: txError } = await service
    .from('transactions')
    .insert({ user_id: posterId, type: 'internal', amount: -reward, status: 'completed', memo: 'Post reward for: Feed the cat' })
    .select('id')
    .single()
  if (txError) throw txError
  const { data: post, error } = await service
    .from('posts')
    .insert({
      user_id: posterId,
      assigned_to: kidId,
      title: 'Feed the cat',
      description: 'Feed the cat',
      reward,
      fixed: false,
      under_review: false,
      funding_transaction_id: (tx as any).id,
    } as any)
    .select('id')
    .single()
  if (error) throw error
  return (post as any).id as string
}

describe('Removing a kid deletes their account', () => {
  it("moves the kid's sats to the parent, deletes the account, and drops links, family rows and the pet", async () => {
    const { parent, kid, familyId } = await family()
    const pet = await seedDevice(kid.id, { petName: 'Mooshoo' })
    authState.userId = parent.id

    const res = await remove(kid.id)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ success: true, moved: 2400, repeat: false })

    expect(await balanceOf(parent.id)).toBe(1000 + 2400)
    expect(await balanceOf(kid.id)).toBe(0)
    const profile = await queryOne<{ status: string; deleted_by: string }>('SELECT status, deleted_by FROM profiles WHERE id = $1', [kid.id])
    expect(profile).toMatchObject({ status: 'deleted', deleted_by: parent.id })

    const txs = await queryDB<{ user_id: string; amount: number; type: string; status: string }>(
      `SELECT user_id, amount, type, status FROM transactions WHERE user_id = ANY($1::uuid[]) AND memo LIKE '%account removed%' ORDER BY amount`,
      [[parent.id, kid.id]],
    )
    expect(txs).toEqual([
      { user_id: kid.id, amount: -2400, type: 'internal', status: 'completed' },
      { user_id: parent.id, amount: 2400, type: 'internal', status: 'completed' },
    ])

    expect(await queryDB('SELECT id FROM connected_accounts WHERE connected_user_id = $1', [kid.id])).toHaveLength(0)
    expect(await queryDB('SELECT id FROM group_members WHERE user_id = $1', [kid.id])).toHaveLength(0)
    expect(await queryDB('SELECT id FROM devices WHERE id = $1', [pet.id])).toHaveLength(0)
    expect(await queryDB('SELECT device_id FROM device_unpairs WHERE device_id = $1', [pet.id])).toHaveLength(1)

    // The family doesn't add them back
    await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family')
    expect(await queryDB('SELECT id FROM group_members WHERE group_id = $1 AND user_id = $2', [familyId, kid.id])).toHaveLength(0)
  })

  it('cancels their open jobs and refunds whoever posted them', async () => {
    const { parent, kid } = await family()
    const postId = await fundedJobFor(parent.id, kid.id, 500)
    authState.userId = parent.id

    const res = await remove(kid.id)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ moved: 2400, refundedJobs: 1 })

    expect(await balanceOf(parent.id)).toBe(1000 + 500 + 2400)
    const post = await queryOne<{ deleted_at: string | null; reward_refunded_at: string | null }>(
      'SELECT deleted_at, reward_refunded_at FROM posts WHERE id = $1',
      [postId],
    )
    expect(post!.deleted_at).not.toBeNull()
    expect(post!.reward_refunded_at).not.toBeNull()
    // Refunded exactly once, and never also swept from the kid
    expect(
      await queryDB(`SELECT amount FROM transactions WHERE user_id = $1 AND memo LIKE 'Refund:%'`, [parent.id]),
    ).toEqual([{ amount: 500 }])
  })

  it("the kid's own open job is refunded to them once and then swept, not paid twice", async () => {
    const { parent, kid } = await family()
    const service = getServiceClient()
    // The kid posted a 300 job; create_post_atomic took it off their balance
    await queryDB(`UPDATE profiles SET balance = balance - 300 WHERE id = $1`, [kid.id])
    const { data: tx } = await service
      .from('transactions')
      .insert({ user_id: kid.id, type: 'internal', amount: -300, status: 'completed', memo: 'Post reward for: Wash the car' })
      .select('id')
      .single()
    await service
      .from('posts')
      .insert({ user_id: kid.id, title: 'Wash the car', description: 'Wash the car', reward: 300, fixed: false, under_review: false, funding_transaction_id: (tx as any).id } as any)
    expect(await balanceOf(kid.id)).toBe(2100)
    authState.userId = parent.id

    expect(await (await remove(kid.id)).json()).toMatchObject({ success: true, moved: 2400, refundedJobs: 1 })
    expect(await balanceOf(parent.id)).toBe(1000 + 2400)
    expect(await balanceOf(kid.id)).toBe(0)
  })

  it('a retry moves nothing more', async () => {
    const { parent, kid } = await family()
    await fundedJobFor(parent.id, kid.id, 500)
    authState.userId = parent.id

    expect((await remove(kid.id)).status).toBe(200)
    const after = await balanceOf(parent.id)
    const again = await remove(kid.id)
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ success: true, moved: 0, repeat: true })
    expect(await balanceOf(parent.id)).toBe(after)
  })

  it('a co-parent in the family can remove the kid, and the sats go to them', async () => {
    const { kid, familyId } = await family()
    const coParent = await seedUser({ name: 'Sam Lee', balance: 50 })
    await queryDB(
      `INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'admin', 'approved')`,
      [familyId, coParent.id],
    )
    authState.userId = coParent.id

    const res = await remove(kid.id)
    expect(res.status).toBe(200)
    expect(await balanceOf(coParent.id)).toBe(50 + 2400)
  })

  it("another family's parent can't, and nothing changes", async () => {
    const { kid } = await family()
    const outsider = await seedUser({ name: 'Out Sider' })
    authState.userId = outsider.id

    expect((await remove(kid.id)).status).toBe(403)
    expect((await preview(kid.id)).status).toBe(403)
    expect(await balanceOf(kid.id)).toBe(2400)
    expect((await queryOne<{ status: string }>('SELECT status FROM profiles WHERE id = $1', [kid.id]))!.status).toBe('active')
  })

  it("a kid can't remove their sibling", async () => {
    const { kid, sibling } = await family()
    authState.userId = sibling.id

    expect((await remove(kid.id)).status).toBe(403)
    expect(await balanceOf(kid.id)).toBe(2400)
  })

  it("is refused while a withdrawal of theirs hasn't finished, before any job is touched", async () => {
    const { parent, kid } = await family()
    const postId = await fundedJobFor(parent.id, kid.id, 500)
    await getServiceClient()
      .from('transactions')
      .insert({ user_id: kid.id, type: 'withdrawal', amount: 100, status: 'pending_approval', memo: 'Withdrawal' })
    authState.userId = parent.id

    const res = await remove(kid.id)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'payout_in_flight' })
    expect(await balanceOf(kid.id)).toBe(2400)
    expect((await queryOne<{ deleted_at: string | null }>('SELECT deleted_at FROM posts WHERE id = $1', [postId]))!.deleted_at).toBeNull()
  })

  it('the preview says what will happen', async () => {
    const { parent, kid } = await family()
    await seedDevice(kid.id, { petName: 'Mooshoo' })
    await fundedJobFor(parent.id, kid.id, 500)
    authState.userId = parent.id

    const res = await preview(kid.id)
    expect(res.status).toBe(200)
    expect((await res.json()).preview).toEqual({
      kind: 'managed',
      kidName: 'Toots',
      balance: 2400,
      openJobs: 1,
      petName: 'Mooshoo',
      blocker: null,
    })
  })

  it('removing a kid from the family (Remove from family) deletes them the same way', async () => {
    const { parent, kid, familyId } = await family()
    authState.userId = parent.id

    const res = await memberPOST(
      new Request('http://localhost/api/family/member', { method: 'POST', body: JSON.stringify({ familyId, userId: kid.id, action: 'remove' }) }),
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true, deleted: true, moved: 2400 })
    expect((await queryOne<{ status: string }>('SELECT status FROM profiles WHERE id = $1', [kid.id]))!.status).toBe('deleted')
    expect(await queryDB('SELECT id FROM connected_accounts WHERE connected_user_id = $1', [kid.id])).toHaveLength(0)
  })

  it("a refund that lands after the kid was removed goes to the parent who removed them, not the deleted account", async () => {
    // Two removals at once: one has taken the kid's own funded post down and
    // not refunded it yet; the other has already swept and deleted the kid
    const { parent, kid } = await family()
    const service = getServiceClient()
    const { data: tx } = await service
      .from('transactions')
      .insert({ user_id: kid.id, type: 'internal', amount: -300, status: 'completed', memo: 'Post reward for: Wash the car' })
      .select('id')
      .single()
    const { data: post } = await service
      .from('posts')
      .insert({ user_id: kid.id, title: 'Wash the car', description: 'Wash the car', reward: 300, fixed: false, under_review: false, funding_transaction_id: (tx as any).id } as any)
      .select('id')
      .single()
    const postId = (post as any).id as string
    // Taken down as the service role (a plain SQL update is undone by
    // protect_post_financial_fields, which would leave the post open)
    const { error: downError } = await service.from('posts').update({ deleted_at: new Date().toISOString() }).eq('id', postId)
    expect(downError).toBeNull()
    expect((await queryOne<{ deleted_at: string | null }>('SELECT deleted_at FROM posts WHERE id = $1', [postId])).deleted_at).not.toBeNull()
    authState.userId = parent.id

    // The removal sees no open job: it sweeps the kid's 2,400 only
    expect(await (await remove(kid.id)).json()).toMatchObject({ success: true, moved: 2400, refundedJobs: 0 })
    expect(await balanceOf(parent.id)).toBe(1000 + 2400)

    // The late refund reaches the parent, once
    const { error } = await service.rpc('refund_post_reward', { p_post_id: postId, p_memo: 'Refund for deleted post: Wash the car' })
    expect(error).toBeNull()
    expect(await balanceOf(parent.id)).toBe(1000 + 2400 + 300)
    expect(await balanceOf(kid.id)).toBe(0)
    const again = await service.rpc('refund_post_reward', { p_post_id: postId, p_memo: 'again' })
    expect(again.error?.message).toContain('reward_already_refunded')
    expect(await balanceOf(parent.id)).toBe(1000 + 2400 + 300)
  })

  it('a kid whose family role was moved to parent still previews as an account deletion', async () => {
    const { parent, kid, familyId } = await family()
    await queryDB(`UPDATE group_members SET role = 'admin' WHERE group_id = $1 AND user_id = $2`, [familyId, kid.id])
    authState.userId = parent.id

    const res = await preview(kid.id)
    expect(res.status).toBe(200)
    expect((await res.json()).preview).toMatchObject({ kind: 'managed', balance: 2400 })
  })

  it("an adult's preview is refused, so removing them only takes them out of the family", async () => {
    const { parent, familyId } = await family()
    const adult = await seedUser({ name: 'Sam Lee' })
    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'admin', 'approved')`, [familyId, adult.id])
    authState.userId = parent.id

    expect((await preview(adult.id)).status).toBe(403)
  })
})
