/**
 * Stickers a kid can send with "Ask for more jobs" on their Satoshi Pet.
 *
 * The pet sends only a sticker id; anything not on this list is dropped, so a
 * kid can never put their own text in a parent's email. The pictures are the
 * kid's own pet (the device's frames) plus a caption, drawn by ./render.ts.
 * Keep the ids in step with the firmware (stickers.cpp).
 */

export const STICKERS = [
  { id: "ma", caption: "MA! MORE JOBS!" },
  { id: "please", caption: "Pretty please?" },
  { id: "bored", caption: "I'm SO bored" },
  { id: "sats", caption: "Show me the sats!" },
  { id: "sign", caption: "Will work for sats" },
  { id: "coach", caption: "Put me in, coach!" },
  { id: "nojobs", caption: "No jobs?" },
] as const

export type StickerId = (typeof STICKERS)[number]["id"]
/** The plain pet animation with no caption (no sticker picked) */
export const PLAIN_PET = "pet" as const
/** The pet fainted (asked from the fainted screen); not a sticker kids pick */
export const FAINTED_PET = "fainted" as const
export type StickerArt = StickerId | typeof PLAIN_PET | typeof FAINTED_PET

export const PET_KINDS = ["cat", "dog", "squirrel", "turtle", "bunny", "owl", "panda", "fox", "bear"] as const
export type PetKind = (typeof PET_KINDS)[number]

/** A sticker id from the device, or null when it's missing or not on the list. */
export function parseStickerId(value: unknown): StickerId | null {
  if (typeof value !== "string") return null
  const hit = STICKERS.find((s) => s.id === value)
  return hit ? hit.id : null
}

/** Any art the image route draws: a sticker or the plain pet. */
export function parseStickerArt(value: unknown): StickerArt | null {
  if (value === PLAIN_PET) return PLAIN_PET
  if (value === FAINTED_PET) return FAINTED_PET
  return parseStickerId(value)
}

/** devices.pet_type → the pet's frames ("rabbit" is the bunny; unknown → cat, as on the device). */
export function petKindFromType(petType: unknown): PetKind {
  const t = typeof petType === "string" ? petType.trim().toLowerCase() : ""
  if (t === "rabbit") return "bunny"
  return (PET_KINDS as readonly string[]).includes(t) ? (t as PetKind) : "cat"
}

export function parsePetKind(value: unknown): PetKind | null {
  return typeof value === "string" && (PET_KINDS as readonly string[]).includes(value) ? (value as PetKind) : null
}

export function stickerCaption(id: StickerId): string {
  return STICKERS.find((s) => s.id === id)?.caption ?? ""
}

/** Public URL of the animated GIF for the email (no account details in it). */
export function stickerImageUrl(baseUrl: string, pet: PetKind, art: StickerArt): string {
  return `${baseUrl}/api/pet-sticker?pet=${pet}&s=${art}`
}
