/**
 * What a parent is told before removing a kid (lib/remove-kid-text.ts): the
 * family sheet's and the profile's confirmation, and the toast after.
 */
import { describe, it, expect } from 'vitest'
import { kidRemovalBlocker, kidRemovalLines, kidRemovedToast, type KidRemovalPreviewView } from '@/lib/remove-kid-text'

const base: KidRemovalPreviewView = { kind: 'managed', kidName: 'Toots', balance: 2400, openJobs: 0, petName: null, blocker: null }

describe('kid removal confirmation', () => {
  it("says the account is deleted and the kid's sats go to you", () => {
    expect(kidRemovalLines(base)).toEqual(["Removing Toots deletes their account.", "Toots's 2,400 sats will go to you."])
  })

  it('names the pet and the open jobs being refunded', () => {
    expect(kidRemovalLines({ ...base, petName: 'Mooshoo', openJobs: 2 })).toEqual([
      'Removing Toots deletes their account.',
      "Toots's 2,400 sats will go to you.",
      'Their pet Mooshoo goes back to its setup screen.',
      'Their 2 open jobs are cancelled, and the sats go back to whoever posted them.',
    ])
    expect(kidRemovalLines({ ...base, balance: 0, openJobs: 1 })).toEqual([
      'Removing Toots deletes their account.',
      'Their open job is cancelled, and the sats go back to whoever posted it.',
    ])
  })

  it('a kid with their own login is only disconnected', () => {
    expect(kidRemovalLines({ ...base, kind: 'linked' })).toEqual([
      'Toots leaves the family and is disconnected from your account. Their own account stays.',
    ])
  })

  it('says why it has to wait', () => {
    expect(kidRemovalBlocker(base)).toBeNull()
    expect(kidRemovalBlocker({ ...base, blocker: 'payout_in_flight' })).toBe(
      "Toots has a withdrawal that hasn't finished yet. Try again once it's done.",
    )
    expect(kidRemovalBlocker({ ...base, blocker: 'fix_in_review' })).toBe('Toots has a job waiting for review. Approve or reject it first.')
  })

  it('the toast after says how many sats moved', () => {
    expect(kidRemovedToast('Toots', 2400)).toEqual({ title: "Toots's account was deleted", description: '2,400 sats moved to your account.' })
    expect(kidRemovedToast('Toots', 1)).toEqual({ title: "Toots's account was deleted", description: '1 sat moved to your account.' })
    expect(kidRemovedToast('Toots', 0)).toEqual({ title: "Toots's account was deleted", description: undefined })
  })
})
