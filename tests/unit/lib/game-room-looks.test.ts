import { describe, it, expect } from 'vitest'
import { withPlayerLooks } from '@/lib/game-rooms'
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
