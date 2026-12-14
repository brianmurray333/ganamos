/**
 * Integration: game time. A pet reports its kid's daily total; a parent
 * sets the family limit and adds "+15 min today".
 */
import { describe, it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { seedUser, seedDevice, seedConnectedAccount, queryOne } from './helpers/test-isolation'
import { getAuthenticatedClient, getServiceClient } from './helpers/db-client'

const authState = vi.hoisted(() => ({ userId: null as string | null }))
vi.mock('@supabase/auth-helpers-nextjs', async () => {
  const { getAuthenticatedClient, getAnonClient } = await import('./helpers/db-client')
  return {
    createRouteHandlerClient: vi.fn(() => {
      const client = authState.userId ? getAuthenticatedClient(authState.userId) : getAnonClient()
      const mock = Object.create(client)
      const user = authState.userId ? { id: authState.userId } : null
      mock.auth = { getUser: async () => ({ data: { user }, error: null }) }
      return mock
    }),
  }
})
vi.mock('next/headers', () => ({ cookies: vi.fn(() => ({})) }))

import { POST as reportGameTime } from '@/app/api/device/game-time/route'
import { POST as setGameTime } from '@/app/api/family/game-time/route'
import { quietHoursFor } from '@/lib/quiet-hours'

const today = new Date().toISOString().slice(0, 10)

function report(deviceId: string, body: unknown) {
  return reportGameTime(
    new NextRequest('http://localhost/api/device/game-time', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': deviceId },
      body: JSON.stringify(body),
    })
  )
}
function setTime(body: unknown) {
  return setGameTime(new Request('http://localhost/api/family/game-time', { method: 'POST', body: JSON.stringify(body) }))
}

async function familyWithPet() {
  const parent = await seedUser()
  const kid = await seedUser()
  await seedConnectedAccount(parent.id, kid.id)
  const { data: familyId } = await getAuthenticatedClient(parent.id).rpc('ganamos_ensure_family')
  const device = await seedDevice(kid.id)
  return { parent, kid, familyId: familyId as string, deviceId: device.id as string }
}

describe('game time', () => {
  it('keeps the highest total a pet reports for a day', async () => {
    const { kid, deviceId } = await familyWithPet()
    expect((await report(deviceId, { day: today, seconds: 600 })).status).toBe(200)
    const lower = await report(deviceId, { day: today, seconds: 120 })
    expect((await lower.json()).gameSecondsToday).toBe(600)
    const row = await queryOne<{ seconds: number }>('SELECT seconds FROM game_time_daily WHERE user_id = $1 AND day = $2', [kid.id, today])
    expect(row!.seconds).toBe(600)
  })

  it('refuses a day far from today', async () => {
    const { deviceId } = await familyWithPet()
    const res = await report(deviceId, { day: '2020-01-01', seconds: 60 })
    expect(res.status).toBe(400)
  })

  it('a parent sets the limit and adds +15 for a kid; the pet sees both', async () => {
    const { parent, kid, familyId, deviceId } = await familyWithPet()
    authState.userId = parent.id

    expect((await setTime({ familyId, action: 'limit', minutes: 30 })).status).toBe(200)
    const bonus = await setTime({ familyId, action: 'bonus', kidId: kid.id, day: today })
    expect((await bonus.json()).bonusMinutes).toBe(15)

    const res = await report(deviceId, { day: today, seconds: 60 })
    const body = await res.json()
    expect(body.gameLimitMin).toBe(30)
    expect(body.gameBonusMin).toBe(15)
  })

  it("a parent's own pet is never limited", async () => {
    const { parent, familyId } = await familyWithPet()
    authState.userId = parent.id
    await setTime({ familyId, action: 'limit', minutes: 15 })
    const parentPet = await seedDevice(parent.id)
    const res = await report(parentPet.id, { day: today, seconds: 60 })
    expect((await res.json()).gameLimitMin).toBe(0)
  })

  it('a kid cannot change game time', async () => {
    const { kid, familyId } = await familyWithPet()
    authState.userId = kid.id
    expect((await setTime({ familyId, action: 'limit', minutes: 90 })).status).toBe(403)
    expect((await setTime({ familyId, action: 'bonus', kidId: kid.id, day: today })).status).toBe(403)
  })

  it('browsers cannot read or write game_time_daily directly', async () => {
    const { kid } = await familyWithPet()
    const client = getAuthenticatedClient(kid.id)
    const { error } = await client.from('game_time_daily' as any).insert({ user_id: kid.id, day: today, seconds: 0 })
    expect(error).not.toBeNull()
    const { error: rpcError } = await client.rpc('ganamos_add_game_bonus' as any, { p_user_id: kid.id, p_day: today, p_minutes: 600 })
    expect(rpcError).not.toBeNull()
  })

  it('quiet hours default to 8pm-8am; a parent changes them for every pet in the family', async () => {
    const { parent, kid, familyId } = await familyWithPet()
    const admin = getServiceClient()
    expect(await quietHoursFor(admin, kid.id)).toEqual({ startHour: 20, endHour: 8 })

    authState.userId = parent.id
    expect((await setTime({ familyId, action: 'quiet', startHour: 21, endHour: 7 })).status).toBe(200)
    expect(await quietHoursFor(admin, kid.id)).toEqual({ startHour: 21, endHour: 7 })
    expect(await quietHoursFor(admin, parent.id)).toEqual({ startHour: 21, endHour: 7 })

    // equal hours turn them off
    expect((await setTime({ familyId, action: 'quiet', startHour: 9, endHour: 9 })).status).toBe(200)
    expect(await quietHoursFor(admin, kid.id)).toEqual({ startHour: 9, endHour: 9 })
  })

  it('a kid cannot change quiet hours, and hours must be 0-23', async () => {
    const { parent, kid, familyId } = await familyWithPet()
    authState.userId = kid.id
    expect((await setTime({ familyId, action: 'quiet', startHour: 0, endHour: 23 })).status).toBe(403)
    authState.userId = parent.id
    expect((await setTime({ familyId, action: 'quiet', startHour: 24, endHour: 8 })).status).toBe(400)
    expect((await setTime({ familyId, action: 'quiet', startHour: 20.5, endHour: 8 })).status).toBe(400)
  })
})
