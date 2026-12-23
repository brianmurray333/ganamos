import { describe, it, expect } from 'vitest'
import { withHostLooks, withPlayerLooks } from '@/lib/game-rooms'
import { createFakeSupabase } from '@/tests/unit/helpers/fake-supabase-db'

describe('withPlayerLooks (versus screen)', () => {
  it('adds only pet type and worn item to each player, matched by seat', async () => {
    const db = createFakeSupabase({
      game_room_players: [
        { room_id: 'r1', seat: 1, device_id: 'd1', status: 'joined' },
        { room_id: 'r1', seat: 2, device_id: 'd2', status: 'joined' },
        { room_id: 'r1', seat: 3, device_id: 'd3', status: 'left' },
      ],
      devices: [
        { id: 'd1', user_id: 'u1', pet_type: 'dog' },
        { id: 'd2', user_id: 'u2', pet_type: 'cat' },
      ],
      pet_outfits: [{ user_id: 'u1', item_id: 'wizard' }, { user_id: 'u2', item_id: 'not-an-item' }],
    }).install()
    const room = { roomId: 'r1', players: [{ seat: 1, petName: 'Biscuit', isYou: true }, { seat: 2, petName: 'Mochi', isYou: false }] }
    const out = await withPlayerLooks(db.adminClient as any, 'r1', room)
    expect(out.players).toEqual([
      { seat: 1, petName: 'Biscuit', isYou: true, petType: 'dog', wearing: 'wizard' },
      { seat: 2, petName: 'Mochi', isYou: false, petType: 'cat', wearing: null },
    ])
    expect(JSON.stringify(out)).not.toMatch(/d1|d2|u1|u2/)
  })
})

describe('withHostLooks (join invite)', () => {
  it("adds only the host pet's type and worn item to each listed room", async () => {
    const db = createFakeSupabase({
      game_room_players: [
        { room_id: 'r1', seat: 0, device_id: 'd1', status: 'joined' },
        { room_id: 'r1', seat: 1, device_id: 'd2', status: 'joined' },
        { room_id: 'r2', seat: 0, device_id: 'd2', status: 'joined' },
      ],
      devices: [
        { id: 'd1', user_id: 'u1', pet_type: 'dog' },
        { id: 'd2', user_id: 'u2', pet_type: 'cat' },
      ],
      pet_outfits: [{ user_id: 'u1', item_id: 'crown' }, { user_id: 'u2', item_id: 'not-an-item' }],
    }).install()
    const rooms = [
      { roomId: 'r1', hostPetName: 'Chewy' },
      { roomId: 'r2', hostPetName: 'Derek' },
      { roomId: 'r3', hostPetName: 'Gone' },
    ]
    const out = await withHostLooks(db.adminClient as any, rooms)
    expect(out).toEqual([
      { roomId: 'r1', hostPetName: 'Chewy', hostPetType: 'dog', hostWearing: 'crown' },
      { roomId: 'r2', hostPetName: 'Derek', hostPetType: 'cat', hostWearing: null },
      { roomId: 'r3', hostPetName: 'Gone', hostPetType: null, hostWearing: null },
    ])
    expect(JSON.stringify(out)).not.toMatch(/d1|d2|u1|u2/)
  })

  it('leaves an empty list alone', async () => {
    const db = createFakeSupabase({}).install()
    expect(await withHostLooks(db.adminClient as any, [])).toEqual([])
  })
})
