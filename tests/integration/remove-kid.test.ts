/**
 * Integration: a parent removes a kid, which deletes the kid's account
 * (GET/POST /api/family/remove-kid → lib/remove-kid.ts → remove_kid_account),
 * against the real database with auth mocked to a seeded user.
 */
import { describe, it, expect, vi } from 'vitest'
import { seedUser, seedConnectedAccount, seedDevice, queryDB, queryOne } from './helpers/test-isolation'
import { getAuthenticatedClient, getServiceClient } from './helpers/db-client'
import { getPool } from '../setup-db'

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
/** A funded job assigned to the kid: sent only to them, or in a group when groupId is given */
async function fundedJobFor(posterId: string, kidId: string, reward = 500, groupId: string | null = null) {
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
      group_id: groupId,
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

  it('a job sent only to them is cancelled and refunded to whoever posted it, once', async () => {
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
    expect(
      await queryDB(`SELECT amount FROM transactions WHERE user_id = $1 AND memo LIKE 'Refund:%'`, [parent.id]),
    ).toEqual([{ amount: 500 }])
  })

  it('a group job assigned to them stays posted for the group, unassigned, with its reward', async () => {
    const { parent, kid, familyId } = await family()
    const postId = await fundedJobFor(parent.id, kid.id, 500, familyId)
    authState.userId = parent.id

    const res = await remove(kid.id)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ moved: 2400, refundedJobs: 0 })

    expect(await balanceOf(parent.id)).toBe(1000 + 2400)
    const post = await queryOne<{ deleted_at: string | null; assigned_to: string | null; reward_refunded_at: string | null }>(
      'SELECT deleted_at, assigned_to, reward_refunded_at FROM posts WHERE id = $1',
      [postId],
    )
    expect(post).toEqual({ deleted_at: null, assigned_to: null, reward_refunded_at: null })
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

  it("only the parent who created the kid's account can remove them: a co-parent is told who can, and nothing changes", async () => {
    const { parent, kid, familyId } = await family()
    const coParent = await seedUser({ name: 'Sam Lee', balance: 50 })
    await queryDB(
      `INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'admin', 'approved')`,
      [familyId, coParent.id],
    )
    // Joining the family links them to the kid through the family (family
    // sync, via_family set); make sure that link is there either way
    await queryDB(
      `INSERT INTO connected_accounts (primary_user_id, connected_user_id, via_family) VALUES ($1, $2, $3)
       ON CONFLICT (primary_user_id, connected_user_id) DO NOTHING`,
      [coParent.id, kid.id, familyId],
    )
    expect(
      await queryDB('SELECT via_family FROM connected_accounts WHERE primary_user_id = $1 AND connected_user_id = $2', [coParent.id, kid.id]),
    ).toEqual([{ via_family: familyId }])
    authState.userId = coParent.id

    const p = await preview(kid.id)
    expect(p.status).toBe(200)
    expect((await p.json()).preview).toMatchObject({ kind: 'not_creator', creatorName: 'Pat' })
    expect((await remove(kid.id)).status).toBe(403)
    const viaFamily = await memberPOST(
      new Request('http://localhost/api/family/member', { method: 'POST', body: JSON.stringify({ familyId, userId: kid.id, action: 'remove' }) }),
    )
    expect(viaFamily.status).toBe(403)
    expect(await viaFamily.json()).toMatchObject({ code: 'not_creator' })
    // The database refuses too, even called directly
    const { data } = await getServiceClient().rpc('remove_kid_account', { p_parent_id: coParent.id, p_kid_id: kid.id })
    expect(data).toMatchObject({ ok: false, reason: 'not_allowed' })

    expect(await balanceOf(kid.id)).toBe(2400)
    expect(await balanceOf(coParent.id)).toBe(50)
    expect((await queryOne<{ status: string }>('SELECT status FROM profiles WHERE id = $1', [kid.id]))!.status).toBe('active')
    expect(
      await queryDB('SELECT id FROM connected_accounts WHERE primary_user_id = $1 AND connected_user_id = $2 AND via_family IS NULL', [parent.id, kid.id]),
    ).toHaveLength(1)
    expect(await queryDB(`SELECT id FROM group_members WHERE group_id = $1 AND user_id = $2 AND status = 'approved'`, [familyId, kid.id])).toHaveLength(1)
  })

  it("a co-parent can't cut the creator's link to a kid with their own login either", async () => {
    const { parent, familyId } = await family()
    const ownLogin = await seedUser({ name: 'Ollie' })
    await seedConnectedAccount(parent.id, ownLogin.id)
    await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family')
    const coParent = await seedUser({ name: 'Sam Lee' })
    await queryDB(`INSERT INTO group_members (group_id, user_id, role, status) VALUES ($1, $2, 'admin', 'approved')`, [familyId, coParent.id])
    authState.userId = coParent.id

    const res = await memberPOST(
      new Request('http://localhost/api/family/member', { method: 'POST', body: JSON.stringify({ familyId, userId: ownLogin.id, action: 'remove' }) }),
    )
    expect(res.status).toBe(403)
    expect(await queryDB('SELECT id FROM connected_accounts WHERE primary_user_id = $1 AND connected_user_id = $2', [parent.id, ownLogin.id])).toHaveLength(1)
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
    expect(await queryOne('SELECT deleted_at, assigned_to FROM posts WHERE id = $1', [postId])).toEqual({ deleted_at: null, assigned_to: kid.id })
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
      openJobs: 0,
      sentJobs: 1,
      givenJobs: 0,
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

  it('a reward paid after the kid was removed reaches the parent who removed them', async () => {
    // Approving a fix and paying its reward are two steps: the removal can land in between
    const { parent, kid } = await family()
    const service = getServiceClient()
    const { data: post } = await service
      .from('posts')
      .insert({ user_id: parent.id, title: 'Rake leaves', description: 'Rake leaves', reward: 400, fixed: false, under_review: false } as any)
      .select('id')
      .single()
    const postId = (post as any).id as string
    authState.userId = parent.id
    expect((await remove(kid.id)).status).toBe(200)
    expect(await balanceOf(parent.id)).toBe(1000 + 2400)

    const { error } = await service.rpc('pay_fix_reward', { p_post_id: postId, p_fixer_id: kid.id, p_memo: 'Reward: Rake leaves' })
    expect(error).toBeNull()
    expect(await balanceOf(kid.id)).toBe(0)
    expect(await balanceOf(parent.id)).toBe(1000 + 2400 + 400)
  })

  it("is refused while a reward they were just approved for hasn't been paid, before anything is touched", async () => {
    const { parent, kid } = await family()
    const service = getServiceClient()
    await service
      .from('posts')
      .insert({ user_id: parent.id, title: 'Rake leaves', description: 'Rake leaves', reward: 400, fixed: true, fixed_by: kid.id, fixed_at: new Date().toISOString(), under_review: false } as any)
    authState.userId = parent.id

    const res = await remove(kid.id)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'reward_pending' })
    expect(await balanceOf(kid.id)).toBe(2400)
  })

  it('a deposit paid to the kid after the removal reaches the parent who removed them', async () => {
    const { parent, kid } = await family()
    const service = getServiceClient()
    const { data: tx } = await service
      .from('transactions')
      .insert({ user_id: kid.id, type: 'deposit', amount: 0, status: 'pending', memo: 'Deposit' })
      .select('id')
      .single()
    authState.userId = parent.id
    expect((await remove(kid.id)).status).toBe(200)

    const { error } = await service.rpc('credit_deposit', { p_transaction_id: (tx as any).id, p_user_id: kid.id, p_amount: 55 })
    expect(error).toBeNull()
    expect(await balanceOf(kid.id)).toBe(0)
    expect(await balanceOf(parent.id)).toBe(1000 + 2400 + 55)
  })

  it("sats can't be sent to a removed kid", async () => {
    const { parent, kid } = await family()
    const sender = await seedUser({ name: 'Out Sider', balance: 500 })
    authState.userId = parent.id
    expect((await remove(kid.id)).status).toBe(200)

    const service = getServiceClient()
    const senderTx = crypto.randomUUID()
    const receiverTx = crypto.randomUUID()
    await service.from('transactions').insert([
      { id: senderTx, user_id: sender.id, type: 'internal', amount: -10, status: 'pending', memo: 'Transfer' },
      { id: receiverTx, user_id: kid.id, type: 'internal', amount: 10, status: 'pending', memo: 'Transfer' },
    ])
    const { data } = await service.rpc('atomic_transfer', {
      p_sender_id: sender.id, p_receiver_id: kid.id, p_amount: 10, p_sender_tx_id: senderTx, p_receiver_tx_id: receiverTx,
    })
    expect(data).toMatchObject({ success: false })
    expect(await balanceOf(sender.id)).toBe(500)
    expect(await balanceOf(kid.id)).toBe(0)
  })

  it("is refused for an account that isn't active, before their posts are touched", async () => {
    const { parent, kid } = await family()
    const service = getServiceClient()
    const { data: post } = await service
      .from('posts')
      .insert({ user_id: kid.id, title: 'Wash the car', description: 'Wash the car', reward: 0, fixed: false, under_review: false } as any)
      .select('id')
      .single()
    // As the service role (a plain SQL status change is undone by prevent_status_self_update)
    expect((await service.from('profiles').update({ status: 'suspended' }).eq('id', kid.id)).error).toBeNull()
    expect((await queryOne<{ status: string }>('SELECT status FROM profiles WHERE id = $1', [kid.id])).status).toBe('suspended')
    authState.userId = parent.id

    const res = await remove(kid.id)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'not_active' })
    expect((await queryOne<{ deleted_at: string | null }>('SELECT deleted_at FROM posts WHERE id = $1', [(post as any).id])).deleted_at).toBeNull()
  })

  it('a refund to a deleted account with no removing parent is credited as before (no retry loop)', async () => {
    const owner = await seedUser({ name: 'Old Kid', email: `kid-${crypto.randomUUID().slice(0, 8)}@ganamos.app`, balance: 0 })
    const service = getServiceClient()
    expect((await service.from('profiles').update({ status: 'deleted' }).eq('id', owner.id)).error).toBeNull()
    expect((await queryOne<{ status: string }>('SELECT status FROM profiles WHERE id = $1', [owner.id])).status).toBe('deleted')
    const { data: tx } = await service
      .from('transactions')
      .insert({ user_id: owner.id, type: 'internal', amount: -70, status: 'completed', memo: 'Post reward for: Old job' })
      .select('id')
      .single()
    const { data: post } = await service
      .from('posts')
      .insert({ user_id: owner.id, title: 'Old job', description: 'Old job', reward: 70, fixed: false, under_review: false, funding_transaction_id: (tx as any).id } as any)
      .select('id')
      .single()
    await service.from('posts').update({ deleted_at: new Date().toISOString() }).eq('id', (post as any).id)

    const { error } = await service.rpc('refund_post_reward', { p_post_id: (post as any).id, p_memo: 'Refund' })
    expect(error).toBeNull()
    expect(await balanceOf(owner.id)).toBe(70)
  })

  it('the money functions run with a fixed search_path', async () => {
    const rows = await queryDB<{ proname: string; proconfig: string[] }>(
      `SELECT proname, proconfig FROM pg_proc WHERE proname IN ('remove_kid_account','_sweep_removed_kid','refund_post_reward','pay_fix_reward','credit_deposit','atomic_transfer','_game_room_credit','prevent_status_self_update')`,
    )
    expect(rows).toHaveLength(8)
    for (const r of rows) expect(r.proconfig).toContain('search_path=public, pg_temp')
  })

  it("a user can't mark their own profile deleted or removed, so late sats can't be pointed anywhere", async () => {
    const { parent } = await family()
    const user = await seedUser({ name: 'May Hem', balance: 10 })
    const client = getAuthenticatedClient(user.id)
    await client
      .from('profiles')
      .update({ status: 'deleted', deleted_by: parent.id, deleted_at: new Date().toISOString() } as any)
      .eq('id', user.id)
    expect(await queryOne('SELECT status, deleted_by, deleted_at FROM profiles WHERE id = $1', [user.id])).toEqual({
      status: 'active',
      deleted_by: null,
      deleted_at: null,
    })
    // The removed-kid marker isn't reachable from the app's roles at all
    const { error } = await client.from('removed_kids' as any).insert({ kid_id: user.id, parent_id: parent.id } as any)
    expect(error).not.toBeNull()
    expect(await queryDB('SELECT kid_id FROM removed_kids WHERE kid_id = $1', [user.id])).toHaveLength(0)

    // And a deposit to them stays theirs
    const service = getServiceClient()
    const { data: tx } = await service
      .from('transactions')
      .insert({ user_id: user.id, type: 'deposit', amount: 0, status: 'pending', memo: 'Deposit' })
      .select('id')
      .single()
    expect((await service.rpc('credit_deposit', { p_transaction_id: (tx as any).id, p_user_id: user.id, p_amount: 5 })).error).toBeNull()
    expect(await balanceOf(user.id)).toBe(15)
  })

  it("a deposit to an account that isn't active is refused and stays pending", async () => {
    const user = await seedUser({ name: 'Sus Pended', balance: 0 })
    const service = getServiceClient()
    expect((await service.from('profiles').update({ status: 'suspended' }).eq('id', user.id)).error).toBeNull()
    const { data: tx } = await service
      .from('transactions')
      .insert({ user_id: user.id, type: 'deposit', amount: 0, status: 'pending', memo: 'Deposit' })
      .select('id')
      .single()
    const { error } = await service.rpc('credit_deposit', { p_transaction_id: (tx as any).id, p_user_id: user.id, p_amount: 5 })
    expect(error?.message).toContain('profile_not_active')
    expect(await balanceOf(user.id)).toBe(0)
    expect((await queryOne<{ status: string }>('SELECT status FROM transactions WHERE id = $1', [(tx as any).id])).status).toBe('pending')
  })

  it('a deposit and a removal at the same moment: the removal waits, and the deposit goes to the parent with the rest', async () => {
    const { parent, kid } = await family()
    const service = getServiceClient()
    const { data: tx } = await service
      .from('transactions')
      .insert({ user_id: kid.id, type: 'deposit', amount: 0, status: 'pending', memo: 'Deposit' })
      .select('id')
      .single()
    authState.userId = parent.id

    // The deposit holds the kid's row while the removal starts
    const conn = await getPool().connect()
    let removal: Promise<Response> | null = null
    try {
      await conn.query('BEGIN')
      await conn.query(`SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
      await conn.query('SELECT credit_deposit($1, $2, 55)', [(tx as any).id, kid.id])
      removal = remove(kid.id)
      await new Promise((r) => setTimeout(r, 750))
      await conn.query('COMMIT')
    } finally {
      conn.release()
    }
    const res = await removal!
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ moved: 2400 + 55 })
    expect(await balanceOf(kid.id)).toBe(0)
    expect(await balanceOf(parent.id)).toBe(1000 + 2400 + 55)
  })

  it('every function that hands on late sats shares the hand-on helper\'s owner (it has no grants of its own)', async () => {
    const rows = await queryDB<{ owner: string; secdef: boolean }>(
      `SELECT pg_get_userbyid(proowner) AS owner, prosecdef AS secdef FROM pg_proc
       WHERE proname IN ('_sweep_removed_kid','pay_fix_reward','refund_post_reward','credit_deposit','_game_room_credit','remove_kid_account')
         AND pronamespace = 'public'::regnamespace`,
    )
    expect(rows).toHaveLength(6)
    expect(new Set(rows.map((r) => r.owner)).size).toBe(1)
    expect(rows.every((r) => r.secdef)).toBe(true)
  })

  it('not even the service role can write removed_kids directly', async () => {
    const { parent, kid } = await family()
    authState.userId = parent.id
    expect((await remove(kid.id)).status).toBe(200)
    const other = await seedUser({ name: 'Bri An' })
    const service = getServiceClient()

    // Refused by the table's own trigger, whatever the grants say
    const insert = await service.from('removed_kids' as any).insert({ kid_id: other.id, parent_id: parent.id } as any)
    expect(insert.error).not.toBeNull()
    const update = await service.from('removed_kids' as any).update({ parent_id: other.id } as any).eq('kid_id', kid.id)
    expect(update.error).not.toBeNull()
    const del = await service.from('removed_kids' as any).delete().eq('kid_id', kid.id)
    expect(del.error).not.toBeNull()
    expect(await queryDB('SELECT parent_id FROM removed_kids WHERE kid_id IN ($1, $2)', [kid.id, other.id])).toEqual([
      { parent_id: parent.id },
    ])
    // A role other than the owner is refused at the database too
    await expect(
      queryDB(`DO $$ BEGIN SET LOCAL ROLE service_role; TRUNCATE public.removed_kids; END $$`),
    ).rejects.toThrow()
  })

  it("posts.fixed and under_review can't be NULL, so the app's and the database's open-job checks agree", async () => {
    // (Both read NULL as false anyway: the app with IS NOT TRUE, the database with COALESCE)
    const rows = await queryDB<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'posts' AND column_name IN ('fixed', 'under_review') ORDER BY column_name`,
    )
    expect(rows).toEqual([
      { column_name: 'fixed', is_nullable: 'NO' },
      { column_name: 'under_review', is_nullable: 'NO' },
    ])
  })
})
