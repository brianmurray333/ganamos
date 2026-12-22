import { describe, it, expect } from 'vitest'
import { parseStickerId, parseStickerArt, parsePetKind, petKindFromType, stickerImageUrl, STICKERS, PET_KINDS } from '@/lib/pet-stickers'
import { renderStickerGif, drawSticker, Screen } from '@/lib/pet-stickers/render'
import { GET } from '@/app/api/pet-sticker/route'
import { NextRequest } from 'next/server'

describe('pet stickers', () => {
  it('accepts only listed sticker ids', () => {
    expect(parseStickerId('ma')).toBe('ma')
    expect(parseStickerId('none')).toBeNull()
    expect(parseStickerId('pet')).toBeNull()
    expect(parseStickerId('MA')).toBeNull()
    expect(parseStickerId(3)).toBeNull()
    expect(parseStickerArt('pet')).toBe('pet')
    expect(parseStickerArt('fainted')).toBe('fainted')
    expect(parseStickerId('fainted')).toBeNull() // not a sticker kids pick
    expect(parseStickerArt('../x')).toBeNull()
  })

  it('maps device pet types to frames', () => {
    expect(petKindFromType('rabbit')).toBe('bunny')
    expect(petKindFromType('Fox')).toBe('fox')
    expect(petKindFromType('dragon')).toBe('cat')
    expect(petKindFromType(null)).toBe('cat')
    expect(parsePetKind('rabbit')).toBeNull()
  })

  it('builds an image url with only the pet and sticker', () => {
    expect(stickerImageUrl('https://x.test', 'dog', 'ma')).toBe('https://x.test/api/pet-sticker?pet=dog&s=ma')
  })

  it('draws every sticker for every pet inside the screen', () => {
    const o = new Screen()
    for (const pet of PET_KINDS)
      for (const art of [...STICKERS.map((s) => s.id), 'pet' as const, 'fainted' as const])
        for (let t = 0; t < 7000; t += 350) {
          o.clear()
          drawSticker(o, pet, art, t)
          expect(o.buf.some((v) => v === 1)).toBe(true)
        }
  })

  it('encodes a looping animated GIF', () => {
    const gif = renderStickerGif('dog', 'ma')
    expect(gif.subarray(0, 6).toString()).toBe('GIF89a')
    expect(gif.readUInt16LE(6)).toBe(512)
    expect(gif.readUInt16LE(8)).toBe(256)
    expect(gif.includes(Buffer.from('NETSCAPE2.0'))).toBe(true)
    expect(gif[gif.length - 1]).toBe(0x3b)
  })

  it('serves known stickers and 404s anything else', async () => {
    const ok = await GET(new NextRequest('http://localhost/api/pet-sticker?pet=owl&s=pet'))
    expect(ok.status).toBe(200)
    expect(ok.headers.get('content-type')).toBe('image/gif')
    const bad = await GET(new NextRequest('http://localhost/api/pet-sticker?pet=owl&s=hello'))
    expect(bad.status).toBe(404)
    const badPet = await GET(new NextRequest('http://localhost/api/pet-sticker?pet=rabbit&s=ma'))
    expect(badPet.status).toBe(404)
  })
})
