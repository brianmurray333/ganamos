/**
 * One-shot pairing codes (lib/game-rooms.ts, app/api/device/config/route.ts):
 * once a pet has used its device id, its stored code is replaced so the bare
 * code finds nothing, while the pet can still link its game secret with it.
 */
import { describe, it, expect } from 'vitest'
import { consumedPairingCode, isLivePairingCode, isOwnerLinkCode, linkedPairingCode } from '@/lib/game-rooms'

const ID = '11111111-2222-3333-4444-555555555555'
const OTHER = '99999999-2222-3333-4444-555555555555'

describe('pairing codes', () => {
  it('only a 6-character code a pet shows is live', () => {
    expect(isLivePairingCode('WW8NFX')).toBe(true)
    expect(isLivePairingCode('ww8nfx')).toBe(false)
    expect(isLivePairingCode('WW8NF')).toBe(false)
    expect(isLivePairingCode(linkedPairingCode(ID, 'WW8NFX'))).toBe(false)
    expect(isLivePairingCode(consumedPairingCode())).toBe(false)
    expect(isLivePairingCode(null)).toBe(false)
  })

  it('a linked code is tied to the device and the code, and reveals neither', () => {
    const link = linkedPairingCode(ID, 'WW8NFX')
    expect(link).toMatch(/^LINK-[0-9a-f]{64}$/)
    expect(link).not.toContain('WW8NFX')
    expect(linkedPairingCode(ID, 'ww8nfx')).toBe(link)
    expect(linkedPairingCode(OTHER, 'WW8NFX')).not.toBe(link)
    expect(linkedPairingCode(ID, 'WW8NFY')).not.toBe(link)
  })

  it('the owner link needs this device id with the right code, live or linked', () => {
    expect(isOwnerLinkCode('WW8NFX', ID, 'WW8NFX')).toBe(true)
    expect(isOwnerLinkCode('WW8NFX', ID, 'ZZZ999')).toBe(false)
    const link = linkedPairingCode(ID, 'WW8NFX')
    expect(isOwnerLinkCode(link, ID, 'WW8NFX')).toBe(true)
    expect(isOwnerLinkCode(link, OTHER, 'WW8NFX')).toBe(false)
    expect(isOwnerLinkCode(link, ID, 'ZZZ999')).toBe(false)
    expect(isOwnerLinkCode(link, ID, link)).toBe(false)  // the stored value itself is no code
    expect(isOwnerLinkCode(link, ID, null)).toBe(false)
    expect(isOwnerLinkCode(consumedPairingCode(), ID, 'WW8NFX')).toBe(false)  // used up for good
  })
})
