/**
 * What the browser may know about a referral (satoshipet.com/<username>):
 * the referring kid's first name and their pet. No ids, emails or balances.
 * Shared by the server (lib/referrals.ts) and the store page.
 */
import type { PetArt } from "@/lib/pet-shop/pet-art"

export interface PublicReferral {
  username: string
  friendName: string
  petName: string | null
  petType: string | null
  /** The shop item the pet wears (lib/pet-shop/catalog.ts), or null */
  wearing: string | null
  /** The pet wearing its item, drawn like the device (null when the kid has no pet) */
  petArt: PetArt | null
  /** The friend discount, in US cents */
  discountUsdCents: number
}
