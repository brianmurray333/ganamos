/**
 * GET /api/device/sheet: only the pet's owner, the owner's linked parent and
 * a co-parent may read it (whoever get_my_profiles returns the owner to).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { getUser, rpc, loadPetSheetData } = vi.hoisted(() => ({
  getUser: vi.fn(),
  rpc: vi.fn(),
  loadPetSheetData: vi.fn(async (..._args: any[]) => ({ sprite: { x: 0, y: 0, w: 0, h: 0, on: '', mask: '' }, scores: [], job: null, updateWaiting: null })),
}))
vi.mock('next/headers', () => ({ cookies: vi.fn() }))
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createRouteHandlerClient: () => ({ auth: { getUser }, rpc }),
}))
let deviceRow: any = null
vi.mock('@/lib/payouts', () => ({
  createAdminClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: deviceRow, error: null }) }) }) }),
  }),
}))
vi.mock('@/lib/pet-sheet-data', async (orig) => ({ ...(await orig<typeof import('@/lib/pet-sheet-data')>()), loadPetSheetData }))

import { GET } from '@/app/api/device/sheet/route'

const DEVICE = '00000000-0000-4000-8000-000000000001'
const req = (id = DEVICE) => new Request(`http://x/api/device/sheet?deviceId=${id}`)

beforeEach(() => {
  getUser.mockReset()
  rpc.mockReset()
  loadPetSheetData.mockClear()
  deviceRow = { id: DEVICE, user_id: 'kid', pet_type: 'dog', pet_name: 'Biscuit', firmware_version: '0.1.32', last_seen_at: '2026-12-28T12:00:00Z', battery_pct: 64, battery_charging: false, coins: 12 }
})

describe('GET /api/device/sheet', () => {
  it('needs a signed-in user', async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: null })
    expect((await GET(req())).status).toBe(401)
  })

  it('the owner may read their own pet', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'kid' } }, error: null })
    const res = await GET(req())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.deviceId).toBe(DEVICE)
    expect(body.telemetry).toMatchObject({ last_seen_at: '2026-12-28T12:00:00Z', battery_pct: 64, coins: 12, pet_name: 'Biscuit', pet_type: 'dog' })
    expect(rpc).not.toHaveBeenCalled()
    expect(loadPetSheetData).toHaveBeenCalledWith(expect.anything(), deviceRow)
  })

  it("a parent or co-parent may: get_my_profiles returns the owner", async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'parent' } }, error: null })
    rpc.mockResolvedValue({ data: [{ id: 'kid', status: 'active' }], error: null })
    expect((await GET(req())).status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('get_my_profiles', { p_ids: ['kid'] })
  })

  it('anyone else gets the same 404 as an unknown pet', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'stranger' } }, error: null })
    rpc.mockResolvedValue({ data: [], error: null })
    expect((await GET(req())).status).toBe(404)
    expect(loadPetSheetData).not.toHaveBeenCalled()
    deviceRow = null
    expect((await GET(req())).status).toBe(404)
  })

  it('a removed kid no longer counts', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'parent' } }, error: null })
    rpc.mockResolvedValue({ data: [{ id: 'kid', status: 'deleted' }], error: null })
    expect((await GET(req())).status).toBe(404)
  })

  it('rejects a malformed id without a lookup', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'kid' } }, error: null })
    expect((await GET(req('nope'))).status).toBe(404)
    expect(loadPetSheetData).not.toHaveBeenCalled()
  })
})
