/**
 * recordBattery (app/api/device/config/route.ts): the battery a pet sends
 * with its check-in goes on devices, and into device_battery_readings at
 * most every 30 minutes. Bad values are dropped; errors never break the sync.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { recordBattery } from '@/lib/device-battery'

let updates: any[]
let inserts: any[]
let lastAt: string | null

function fakeDb() {
  return {
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: lastAt ? { created_at: lastAt } : null }) }) }),
        }),
      }),
      update: (row: any) => ({ eq: async () => { updates.push({ table, row }); return { error: null } } }),
      insert: async (row: any) => { inserts.push({ table, row }); return { error: null } },
    }),
  }
}

beforeEach(() => {
  updates = []
  inserts = []
  lastAt = null
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

const params = (q: string) => new URLSearchParams(q)

describe('recordBattery', () => {
  it('saves the latest reading and logs the first one', async () => {
    await recordBattery(fakeDb(), 'dev-1', params('battMv=3871&battPct=62&chg=0'), '0.1.13')
    expect(updates[0].row).toMatchObject({ battery_mv: 3871, battery_pct: 62, battery_charging: false })
    expect(inserts[0]).toMatchObject({
      table: 'device_battery_readings',
      row: { device_id: 'dev-1', battery_mv: 3871, battery_pct: 62, charging: false, firmware_version: '0.1.13' },
    })
  })

  it('logs at most every 30 minutes from the last logged reading, but always updates the latest', async () => {
    lastAt = new Date(Date.now() - 10 * 60 * 1000).toISOString()
    await recordBattery(fakeDb(), 'dev-1', params('battMv=3800&battPct=55&chg=1'), '0.1.13')
    expect(updates).toHaveLength(1)
    expect(updates[0].row.battery_charging).toBe(true)
    expect(inserts).toHaveLength(0)
    lastAt = new Date(Date.now() - 31 * 60 * 1000).toISOString()
    await recordBattery(fakeDb(), 'dev-1', params('battMv=3800&battPct=55&chg=1'), '0.1.13')
    expect(inserts).toHaveLength(1)
  })

  it('ignores missing or impossible values (older firmware, no cell)', async () => {
    await recordBattery(fakeDb(), 'dev-1', params(''), '0.1.9')
    await recordBattery(fakeDb(), 'dev-1', params('battMv=900&battPct=0'), '')
    await recordBattery(fakeDb(), 'dev-1', params('battMv=3900&battPct=180'), '')
    await recordBattery(fakeDb(), 'dev-1', params('battMv=3900'), '')
    await recordBattery(fakeDb(), 'dev-1', params('battMv=3900&battPct='), '')
    expect(updates).toHaveLength(0)
    expect(inserts).toHaveLength(0)
  })

  it('never throws when the database refuses', async () => {
    const broken = { from: () => { throw new Error('no such column') } }
    await expect(recordBattery(broken, 'dev-1', params('battMv=3871&battPct=62'), '')).resolves.toBeUndefined()
  })
})
