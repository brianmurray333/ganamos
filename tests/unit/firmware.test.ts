import { describe, it, expect } from 'vitest'
import { generateKeyPairSync, createSign } from 'crypto'
import {
  bestFirmwareOffer,
  firmwareManifest,
  firmwareOffer,
  firmwareVersionCode,
  inRollout,
  publishTokenOk,
  sha256Hex,
  verifyFirmwareSignature,
  normalizePublicKeyPem,
  publicKeyReadable,
} from '@/lib/firmware'

// The same signing the owner's tools/ota/publish.py does with openssl
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const pub = publicKey.export({ type: 'spki', format: 'pem' }).toString()
function sign(text: string, key = privateKey) {
  const s = createSign('sha256')
  s.update(text)
  s.end()
  return s.sign(key).toString('base64')
}

describe('firmware versions', () => {
  it('turns versions into comparable codes', () => {
    expect(firmwareVersionCode('0.1.0')).toBe(100)
    expect(firmwareVersionCode('0.2.0')).toBe(200)
    expect(firmwareVersionCode('1.0.3')).toBe(10003)
    expect(firmwareVersionCode('0.10.0')).toBeGreaterThan(firmwareVersionCode('0.9.9')!)
  })
  it('rejects anything else', () => {
    for (const v of ['', '1', '1.2', '1.2.3.4', 'v1.2.3', '1.2.x', '100.0.0']) {
      expect(firmwareVersionCode(v)).toBeNull()
    }
  })
})

describe('firmware signatures', () => {
  const bin = new Uint8Array([0xe9, 1, 2, 3, 4, 5])
  const sha = sha256Hex(bin)
  const manifest = firmwareManifest('0.2.0', 200, bin.length, sha)

  it('accepts a release signed with the key', () => {
    expect(verifyFirmwareSignature(manifest, sign(manifest), pub)).toBe(true)
  })
  it('refuses another version, size or file under the same signature', () => {
    const sig = sign(manifest)
    expect(verifyFirmwareSignature(firmwareManifest('0.3.0', 300, bin.length, sha), sig, pub)).toBe(false)
    expect(verifyFirmwareSignature(firmwareManifest('0.2.0', 200, bin.length + 1, sha), sig, pub)).toBe(false)
    expect(verifyFirmwareSignature(firmwareManifest('0.2.0', 200, bin.length, sha256Hex(new Uint8Array([0xe9]))), sig, pub)).toBe(false)
  })
  it('refuses a signature from another key, and junk', () => {
    const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
    expect(verifyFirmwareSignature(manifest, sign(manifest, other), pub)).toBe(false)
    expect(verifyFirmwareSignature(manifest, 'not-base64!', pub)).toBe(false)
    expect(verifyFirmwareSignature(manifest, sign(manifest), 'not a key')).toBe(false)
  })
  it('reads the public key however it was pasted into an env var', () => {
    const body = pub.split('\n').filter((l) => l && !l.startsWith('-----')).join('')
    const pasted = [
      pub.replace(/\n/g, ' '),             // line breaks turned into spaces
      pub.replace(/\n/g, '\\n'),          // literal \n
      pub.trim().split('\n').join('  \r\n'), // CRLF and trailing spaces
      body,                                  // only the base64 body
      `  ${pub}  `,                          // extra whitespace around it
    ]
    for (const p of pasted) expect(verifyFirmwareSignature(manifest, sign(manifest), p)).toBe(true)
    expect(normalizePublicKeyPem(pub.replace(/\n/g, ' '))).toBe(pub)
    expect(publicKeyReadable(pub.replace(/\n/g, ' '))).toBe(true)
    expect(publicKeyReadable('not a key')).toBe(false)
    expect(publicKeyReadable(generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).publicKey.export({ type: 'spki', format: 'pem' }).toString())).toBe(false)
  })
})

describe('firmware offers', () => {
  const release = { version: '0.2.0', version_code: 200, size: 10, sha256: 'a'.repeat(64), signature: 's', rollout_percent: 100 }
  it('offers a newer release, never the same or an older one', () => {
    expect(firmwareOffer(release, 'dev-1', 100)?.path).toBe('/api/device/firmware/0.2.0')
    expect(firmwareOffer(release, 'dev-1', 200)).toBeNull()
    expect(firmwareOffer(release, 'dev-1', 300)).toBeNull()
    expect(firmwareOffer(null, 'dev-1', 100)).toBeNull()
  })
  it('offers the release before a canary to pets outside the canary', () => {
    const stable = { ...release, version: '0.2.0', version_code: 200, rollout_percent: 100 }
    const canary = { ...release, version: '0.3.0', version_code: 300, rollout_percent: 10 }
    const ids = Array.from({ length: 200 }, (_, i) => `pet-${i}`)
    const outside = ids.find((id) => !inRollout(id, 10))!
    const inside = ids.find((id) => inRollout(id, 10))!
    expect(bestFirmwareOffer([canary, stable], outside, 100)?.version).toBe('0.2.0')
    expect(bestFirmwareOffer([stable, canary], inside, 100)?.version).toBe('0.3.0')
    // already on the stable one and outside the canary: nothing
    expect(bestFirmwareOffer([canary, stable], outside, 200)).toBeNull()
  })
  it('rolls out to a steady share of pets', () => {
    const ids = Array.from({ length: 2000 }, (_, i) => `device-${i}`)
    const share = ids.filter((id) => inRollout(id, 25)).length / ids.length
    expect(share).toBeGreaterThan(0.2)
    expect(share).toBeLessThan(0.3)
    // the same pets every time
    expect(ids.filter((id) => inRollout(id, 25))).toEqual(ids.filter((id) => inRollout(id, 25)))
    expect(inRollout('x', 100)).toBe(true)
  })
})

describe('publish token', () => {
  const token = 'x'.repeat(40)
  it('needs the exact token, and a long one', () => {
    expect(publishTokenOk(`Bearer ${token}`, token)).toBe(true)
    expect(publishTokenOk(`Bearer ${token}y`, token)).toBe(false)
    expect(publishTokenOk(null, token)).toBe(false)
    expect(publishTokenOk('Bearer short', 'short')).toBe(false)
    expect(publishTokenOk(`Bearer ${token}`, undefined)).toBe(false)
  })
})
