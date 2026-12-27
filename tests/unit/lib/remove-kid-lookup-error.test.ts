/**
 * Removing a kid stops, before any job is cancelled or refunded, when a job
 * lookup fails: a failed read must not be taken to mean "no other assignees".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const cancel = vi.hoisted(() => ({ fn: vi.fn(async (..._args: any[]) => ({ ok: true })) }))
vi.mock('@/lib/post-cancel', () => ({ cancelPostAndRefund: (...a: any[]) => cancel.fn(...a) }))

import { removeKidAccount, previewKidRemoval } from '@/lib/remove-kid'

const PARENT = '11111111-1111-4111-8111-111111111111'
const KID = '22222222-2222-4222-8222-222222222222'

function client(failTable: string) {
  const rpc = vi.fn(async () => ({ data: { ok: true }, error: null }))
  const from = vi.fn((table: string) => {
    let id: string | null = null
    const result = () => {
      if (table === failTable) return { data: null, error: { message: 'connection reset' } }
      if (table === 'profiles') return id === PARENT
        ? { data: { name: 'Parent Test', username: 'parent', status: 'active', email: 'parent@example.com' }, error: null }
        : { data: { name: 'Kid Test', username: 'kid', status: 'active', email: 'child-x@ganamos.app', balance: 0 }, error: null }
      if (table === 'posts') return { data: [{ id: 'job-1', user_id: PARENT, title: 'Rake', reward: 1000, group_id: null }], error: null }
      if (table === 'connected_accounts') return { data: [{ id: 'link-1' }], error: null }
      if (table === 'post_assignees') return { data: [{ post_id: 'job-1', user_id: KID }], error: null }
      return { data: [], error: null }
    }
    const b: any = {}
    for (const m of ['select', 'eq', 'is', 'not', 'or', 'in', 'neq', 'limit', 'order']) b[m] = () => b
    b.eq = (k: string, v: string) => { if (k === 'id') id = v; return b }
    b.maybeSingle = async () => result()
    b.then = (res: any, rej: any) => Promise.resolve(result()).then(res, rej)
    return b
  })
  return { from, rpc } as any
}

beforeEach(() => cancel.fn.mockClear())

describe('kid removal when a job lookup fails', () => {
  for (const table of ['post_assignees', 'posts']) {
    it(`stops with db_error and cancels nothing when the ${table} lookup fails`, async () => {
      const res = await removeKidAccount(client(table), PARENT, KID)
      expect(res.ok).toBe(false)
      expect((res as any).code).toBe('db_error')
      expect(cancel.fn).not.toHaveBeenCalled()
    })
  }

  it('the preview shows nothing rather than a wrong count', async () => {
    // With the lookups working, the creator gets a managed-kid preview...
    expect((await previewKidRemoval(client('none'), PARENT, KID))?.kind).toBe('managed')
    // ...and with one failing, nothing
    expect(await previewKidRemoval(client('post_assignees'), PARENT, KID)).toBeNull()
  })
})
