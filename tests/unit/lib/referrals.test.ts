import { describe, it, expect, vi, beforeEach } from 'vitest'
import { normalizeReferralUsername, RESERVED_REFERRAL_NAMES } from '@/lib/referral-username'
import {
  findReferrer,
  publicReferral,
  referralFirstName,
  parseReferralSeen,
  referralStateForDevice,
  referralLeaderboard,
} from '@/lib/referrals'
import { petWearingArt } from '@/lib/pet-shop/pet-art'
import { createFakeSupabase, type FakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'
import { GET as leaderboardGET } from '@/app/api/referrals/leaderboard/route'

const KID = '11111111-1111-4111-8111-111111111111'

describe('referral usernames', () => {
  it('accepts Ganamos usernames, case-insensitively, with or without @', () => {
    expect(normalizeReferralUsername('kiddo')).toBe('kiddo')
    expect(normalizeReferralUsername('KidDo')).toBe('kiddo')
    expect(normalizeReferralUsername('@kid_do-2')).toBe('kid_do-2')
    expect(normalizeReferralUsername(' kiddo ')).toBe('kiddo')
  })

  it('refuses reserved paths and anything that is not a username', () => {
    for (const name of ['leaderboard', 'order', 'setup', 'pet', 'api', 'satoshi-pet', 'wallet', 'admin', 'ambassador', 'r', '_next']) {
      expect(RESERVED_REFERRAL_NAMES.has(name)).toBe(true)
      expect(normalizeReferralUsername(name)).toBeNull()
      expect(normalizeReferralUsername(name.toUpperCase())).toBeNull()
    }
    for (const bad of ['', 'a b', 'a/b', '../x', 'x.png', "x'--", 'k'.repeat(33), '%E0%A4%A', 'é', null, 42, {}]) {
      expect(normalizeReferralUsername(bad as any)).toBeNull()
    }
  })

  it('shows a first name only', () => {
    expect(referralFirstName('Robin Smith')).toBe('Robin')
    expect(referralFirstName('  ')).toBe('Your friend')
    expect(referralFirstName('<b>Robin</b>')).toBe('bRobin/b')
    expect(referralFirstName('x'.repeat(50))).toHaveLength(20)
  })
})

describe('findReferrer and the public referral', () => {
  let db: FakeSupabase
  beforeEach(() => {
    db = createFakeSupabase({
      profiles: [
        { id: KID, username: 'kiddo', name: 'Robin Smith', email: 'child-1@ganamos.app', status: 'active', balance: 777 },
        { id: 'adult', username: 'grownup', name: 'Adult', email: 'a@example.com', status: 'active' },
        { id: 'sus', username: 'suspended', name: 'S', email: 'child-2@ganamos.app', status: 'suspended' },
      ],
      devices: [{ id: 'dev-1', user_id: KID, pet_name: 'Chewy', pet_type: 'dog', status: 'paired', created_at: '2026-12-01' }],
      pet_outfits: [{ user_id: KID, item_id: 'cowboy' }],
    }).install()
  })

  it('finds an active managed kid account and their pet', async () => {
    const r = await findReferrer(db.adminClient, 'KIDDO')
    expect(r).toMatchObject({ id: KID, username: 'kiddo', friendName: 'Robin', petName: 'Chewy', petType: 'dog', wearing: 'cowboy' })
  })

  it('adults, inactive kids and unknown names are not referrers (all the same: null)', async () => {
    expect(await findReferrer(db.adminClient, 'grownup')).toBeNull()
    expect(await findReferrer(db.adminClient, 'suspended')).toBeNull()
    expect(await findReferrer(db.adminClient, 'nobody')).toBeNull()
  })

  it('the public shape has no ids, emails or balances, and draws the pet in its hat', async () => {
    const pub = publicReferral((await findReferrer(db.adminClient, 'kiddo'))!)
    expect(Object.keys(pub).sort()).toEqual(['discountUsdCents', 'friendName', 'petArt', 'petName', 'petType', 'username', 'wearing'])
    const json = JSON.stringify(pub)
    expect(json).not.toContain(KID)
    expect(json).not.toContain('ganamos.app')
    expect(json).not.toContain('Smith')
    expect(json).not.toContain('777')
    expect(pub.discountUsdCents).toBe(500)
    expect(pub.petArt).toEqual(petWearingArt('dog', 'cowboy'))
  })
})

describe('pet art', () => {
  it('draws every frame of the happy animation at one size, taller with a hat, and skips items without art', () => {
    const plain = petWearingArt('dog', null)
    const hat = petWearingArt('dog', 'cowboy')
    expect(hat.frames).toHaveLength(6) // the dog's idle cycle
    expect(hat.h).toBeGreaterThan(plain.h)
    expect(petWearingArt('dog', 'ambassador')).toEqual(plain)
    expect(petWearingArt('not-a-pet', null)).toEqual(petWearingArt('cat', null))
    expect(hat.frames[0]).toMatch(/^(M\d+ \d+h\d+v1h-\d+z)+$/)
  })
})

describe('the referral notice for the pet', () => {
  it('parses X-Referral-Seen strictly', () => {
    expect(parseReferralSeen('3')).toBe(3)
    for (const bad of [null, '', '0', '-1', '1.5', 'abc', '99999999', '3; drop']) expect(parseReferralSeen(bad as any)).toBeNull()
  })

  it('sends unseen rewards until the pet says it showed them, then stops', async () => {
    const now = new Date()
    const at = (minAgo: number) => new Date(now.getTime() - minAgo * 60_000).toISOString()
    const db = createFakeSupabase({
      referral_rewards: [
        { id: 'r1', referrer_id: KID, status: 'rewarded', amount_sats: 10000, referral_number: 1, created_at: at(60), rewarded_at: at(60), notice_seen_at: at(50) },
        { id: 'r2', referrer_id: KID, status: 'rewarded', amount_sats: 10000, referral_number: 2, created_at: at(20), rewarded_at: at(20), notice_seen_at: null },
        { id: 'r3', referrer_id: KID, status: 'rewarded', amount_sats: 10000, referral_number: 3, created_at: at(10), rewarded_at: at(10), notice_seen_at: null },
        { id: 'h1', referrer_id: KID, status: 'held', amount_sats: 0, referral_number: null, created_at: at(5), notice_seen_at: null },
        { id: 'o1', referrer_id: 'other', status: 'rewarded', amount_sats: 10000, referral_number: 1, created_at: at(5), rewarded_at: at(5), notice_seen_at: null },
      ],
    })
    const first = await referralStateForDevice(db.adminClient, KID, null, now)
    expect(first.notice).toEqual({ amount: 20000, new: 2, count: 3, at: at(10) })
    expect(first.count).toBe(3)
    // Showed it: acks 3
    const after = await referralStateForDevice(db.adminClient, KID, 3, now)
    expect(after.notice).toBeNull()
    expect(db.tables.referral_rewards.find((r) => r.id === 'o1')!.notice_seen_at).toBeNull()
  })

  it('counts the notice window from when a reward was paid, so a hold released late still buzzes the pet', async () => {
    const now = new Date()
    const daysAgo = (d: number) => new Date(now.getTime() - d * 24 * 3600_000).toISOString()
    const db = createFakeSupabase({
      referral_rewards: [
        // Held 10 days ago, released by the admin an hour ago
        { id: 'late', referrer_id: KID, status: 'rewarded', amount_sats: 10000, referral_number: 1, created_at: daysAgo(10), rewarded_at: daysAgo(1 / 24), notice_seen_at: null },
        // Paid 8 days ago and never shown: too old for a notice
        { id: 'stale', referrer_id: 'other', status: 'rewarded', amount_sats: 10000, referral_number: 1, created_at: daysAgo(8), rewarded_at: daysAgo(8), notice_seen_at: null },
      ],
    })
    const state = await referralStateForDevice(db.adminClient, KID, null, now)
    expect(state.notice).toEqual({ amount: 10000, new: 1, count: 1, at: daysAgo(1 / 24) })
    expect((await referralStateForDevice(db.adminClient, 'other', null, now)).notice).toBeNull()
  })
})

describe('referral leaderboard', () => {
  it('returns pets and counts only: no ids, usernames, emails or balances', async () => {
    const db = createFakeSupabase({}).install()
    db.rpcHandlers.referral_leaderboard = () => ({
      data: [
        { pet_name: 'Chewy', pet_type: 'dog', wearing: 'cowboy', referrals: 4, referrer_id: KID, email: 'x@ganamos.app', balance: 5 },
        { pet_name: null, pet_type: null, wearing: 'not-an-item', referrals: 1 },
      ],
      error: null,
    })
    const rows = await referralLeaderboard(db.adminClient)
    expect(rows).toEqual([
      { rank: 1, petName: 'Chewy', petType: 'dog', wearing: 'cowboy', referrals: 4 },
      { rank: 2, petName: 'Anonymous Pet', petType: null, wearing: null, referrals: 1 },
    ])
    const res = await leaderboardGET()
    const body = await res.json()
    const json = JSON.stringify(body)
    expect(body.leaderboard).toHaveLength(2)
    expect(json).not.toContain(KID)
    expect(json).not.toContain('ganamos.app')
    expect(json).not.toMatch(/balance|email|referrer|user/i)
    for (const e of body.leaderboard) expect(Object.keys(e).sort()).toEqual(['petName', 'petType', 'rank', 'referrals', 'wearing'])
  })

  it('reports a failure without details', async () => {
    const db = createFakeSupabase({}).install()
    db.rpcHandlers.referral_leaderboard = () => ({ data: null, error: { message: 'relation secret_table does not exist' } })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await leaderboardGET()
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain('secret_table')
  })
})
