/**
 * Over-the-air firmware updates for SatoshiPets.
 *
 * Trust model: a release is signed on the owner's computer with a private key
 * that never reaches this server (ECDSA P-256, `openssl dgst -sha256 -sign`).
 * Every pet carries the matching public key and installs a download only if
 * the signature checks out. The signature covers a manifest that names the
 * version too, so an old (genuine) build can't be passed off as a new one.
 *
 * This server only stores and hands out releases. It checks the signature as
 * well when one is published (FIRMWARE_PUBLIC_KEY_PEM), so a mistake is
 * caught before any pet downloads it, but the pet's own check is the one that
 * matters.
 */
import { createHash, createPublicKey, createVerify, timingSafeEqual } from "crypto"

export const FIRMWARE_BUCKET = "firmware"
/** The pet's app slot is 3,342,336 bytes (Heltec V3, 8 MB flash) */
export const FIRMWARE_MAX_BYTES = 3_342_336

/** "0.2.0" -> 200 (major*10000 + minor*100 + patch, each part 0-99); null if malformed */
export function firmwareVersionCode(version: string): number | null {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{1,2})$/.exec((version || "").trim())
  if (!m) return null
  return Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3])
}

/** What the signature covers; the pet builds the same string to check it */
export function firmwareManifest(version: string, code: number, size: number, sha256Hex: string): string {
  return `satoshipet-fw|${version}|${code}|${size}|${sha256Hex.toLowerCase()}`
}

export function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex")
}

/**
 * The public key as a proper PEM, however it was pasted into an environment
 * variable: line breaks turned into spaces or literal "\n", all on one line,
 * extra whitespace, or just the base64 body without the BEGIN/END lines.
 * Node only reads it with real line breaks.
 */
export function normalizePublicKeyPem(raw: string): string {
  const text = (raw || "").replace(/\\n/g, "\n")
  const body = text
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/[^A-Za-z0-9+/=]/g, "")
  const lines = body.match(/.{1,64}/g) || []
  return `-----BEGIN PUBLIC KEY-----\n${lines.join("\n")}\n-----END PUBLIC KEY-----\n`
}

/** Whether the configured key parses as a P-256 public key */
export function publicKeyReadable(raw: string): boolean {
  try {
    const key = createPublicKey(normalizePublicKeyPem(raw))
    return key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1"
  } catch {
    return false
  }
}

/** A DER ECDSA signature (base64) over the manifest, checked with the public key */
export function verifyFirmwareSignature(manifest: string, signatureB64: string, publicKeyPem: string): boolean {
  try {
    const verifier = createVerify("sha256")
    verifier.update(manifest)
    verifier.end()
    return verifier.verify(normalizePublicKeyPem(publicKeyPem), Buffer.from(signatureB64, "base64"))
  } catch {
    return false
  }
}

/** Staged rollout: the same pets are in for a given percentage, every time */
export function inRollout(deviceId: string, percent: number): boolean {
  if (percent >= 100) return true
  if (percent <= 0) return false
  const bucket = createHash("sha256").update(`fw-rollout:${deviceId}`).digest().readUInt32BE(0) % 100
  return bucket < percent
}

/** Constant-time check of the publish token */
export function publishTokenOk(header: string | null, expected: string | undefined): boolean {
  if (!expected || expected.length < 24 || !header) return false
  const given = header.replace(/^Bearer\s+/i, "")
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export type FirmwareRelease = {
  version: string
  version_code: number
  size: number
  sha256: string
  signature: string
  rollout_percent: number
}

/** The offer in the config response: newest release above the pet's version that it's in the rollout for */
export type FirmwareOffer = {
  version: string
  code: number
  size: number
  sha256: string
  signature: string
  path: string
}

export function firmwareOffer(release: FirmwareRelease | null, deviceId: string, currentCode: number): FirmwareOffer | null {
  if (!release || release.version_code <= currentCode) return null
  if (!inRollout(deviceId, release.rollout_percent)) return null
  return {
    version: release.version,
    code: release.version_code,
    size: release.size,
    sha256: release.sha256,
    signature: release.signature,
    path: `/api/device/firmware/${encodeURIComponent(release.version)}`,
  }
}

/**
 * The offer for this pet: the newest release above its version whose rollout
 * includes it. A canary (say 0.3.0 at 10%) mustn't keep the other pets from
 * the release before it (0.2.0 at 100%).
 */
export function bestFirmwareOffer(releases: FirmwareRelease[], deviceId: string, currentCode: number): FirmwareOffer | null {
  const newestFirst = [...releases].sort((a, b) => b.version_code - a.version_code)
  for (const release of newestFirst) {
    if (release.version_code <= currentCode) break
    const offer = firmwareOffer(release, deviceId, currentCode)
    if (offer) return offer
  }
  return null
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function firmwareReleasesAbove(supabase: any, currentCode: number): Promise<FirmwareRelease[]> {
  const { data, error } = await supabase
    .from("firmware_releases")
    .select("version, version_code, size, sha256, signature, rollout_percent")
    .gt("version_code", currentCode)
    .order("version_code", { ascending: false })
    .limit(20)
  if (error || !data) return []
  return data as FirmwareRelease[]
}
