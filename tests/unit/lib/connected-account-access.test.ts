/**
 * lib/connected-account-access.ts: the parent -> child rule every route that
 * acts for a child relies on. Soft-deleted / suspended children must not count
 * as active; anything unexpected fails closed.
 */
import { describe, it, expect } from 'vitest'
import { getChildLinkState, isActiveChildOf, isActiveProfileStatus } from '@/lib/connected-account-access'
import { createFakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

const PARENT = 'parent-1'
const OTHER_PARENT = 'parent-2'

function world() {
  return createFakeSupabase({
    profiles: [
      { id: PARENT, status: 'active' },
      { id: OTHER_PARENT, status: 'active' },
      { id: 'kid-active', status: 'active' },
      { id: 'kid-null', status: null },
      { id: 'kid-deleted', status: 'deleted' },
      { id: 'kid-suspended', status: 'suspended' },
      { id: 'kid-of-other', status: 'active' },
      { id: 'grandkid', status: 'active' },
    ],
    connected_accounts: [
      { primary_user_id: PARENT, connected_user_id: 'kid-active' },
      { primary_user_id: PARENT, connected_user_id: 'kid-null' },
      { primary_user_id: PARENT, connected_user_id: 'kid-deleted' },
      { primary_user_id: PARENT, connected_user_id: 'kid-suspended' },
      { primary_user_id: PARENT, connected_user_id: 'kid-missing-profile' },
      { primary_user_id: OTHER_PARENT, connected_user_id: 'kid-of-other' },
      { primary_user_id: 'kid-active', connected_user_id: 'grandkid' },
    ],
  })
}

describe('getChildLinkState', () => {
  it('active child (and NULL status) is active', async () => {
    const fake = world()
    expect(await getChildLinkState(fake.adminClient, PARENT, 'kid-active')).toBe('active')
    expect(await getChildLinkState(fake.adminClient, PARENT, 'kid-null')).toBe('active')
  })

  it('soft-deleted or suspended child is inactive', async () => {
    const fake = world()
    expect(await getChildLinkState(fake.adminClient, PARENT, 'kid-deleted')).toBe('inactive')
    expect(await getChildLinkState(fake.adminClient, PARENT, 'kid-suspended')).toBe('inactive')
  })

  it("someone else's child, a grandchild, self, or empty ids are not linked", async () => {
    const fake = world()
    expect(await getChildLinkState(fake.adminClient, PARENT, 'kid-of-other')).toBe('not_linked')
    expect(await getChildLinkState(fake.adminClient, PARENT, 'grandkid')).toBe('not_linked')
    expect(await getChildLinkState(fake.adminClient, PARENT, PARENT)).toBe('not_linked')
    expect(await getChildLinkState(fake.adminClient, PARENT, '')).toBe('not_linked')
    expect(await getChildLinkState(fake.adminClient, null, 'kid-active')).toBe('not_linked')
  })

  it('a link whose profile is gone is not linked', async () => {
    const fake = world()
    expect(await getChildLinkState(fake.adminClient, PARENT, 'kid-missing-profile')).toBe('not_linked')
  })

  it('fails closed on query errors', async () => {
    const fake = world()
    fake.failOp = (op) => (op.table === 'profiles' ? { message: 'boom' } : null)
    expect(await getChildLinkState(fake.adminClient, PARENT, 'kid-active')).toBe('not_linked')
    fake.failOp = (op) => (op.table === 'connected_accounts' ? { message: 'boom' } : null)
    expect(await getChildLinkState(fake.adminClient, PARENT, 'kid-active')).toBe('not_linked')
  })

  it('fails closed when the client throws', async () => {
    const throwing: any = { from: () => { throw new Error('network') } }
    expect(await getChildLinkState(throwing, PARENT, 'kid-active')).toBe('not_linked')
  })
})

describe('isActiveChildOf', () => {
  it('is true only for an active direct child', async () => {
    const fake = world()
    expect(await isActiveChildOf(fake.adminClient, PARENT, 'kid-active')).toBe(true)
    expect(await isActiveChildOf(fake.adminClient, PARENT, 'kid-deleted')).toBe(false)
    expect(await isActiveChildOf(fake.adminClient, PARENT, 'kid-suspended')).toBe(false)
    expect(await isActiveChildOf(fake.adminClient, PARENT, 'kid-of-other')).toBe(false)
  })
})

describe('isActiveProfileStatus', () => {
  it('treats NULL/undefined as active', () => {
    expect(isActiveProfileStatus(null)).toBe(true)
    expect(isActiveProfileStatus(undefined)).toBe(true)
    expect(isActiveProfileStatus('active')).toBe(true)
    expect(isActiveProfileStatus('deleted')).toBe(false)
    expect(isActiveProfileStatus('suspended')).toBe(false)
  })
})
