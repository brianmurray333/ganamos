/**
 * A managed kid account: an @ganamos.app login created by a parent
 * (app/api/child-account) that nobody signs into with a password. The same
 * test as lib/referrals.ts, lib/remove-kid.ts and, in SQL,
 * public.ganamos_is_kid_email(). Dependency-free so client code can use it.
 */
export function isKidAccountEmail(email: unknown): boolean {
  return typeof email === "string" && email.trim().toLowerCase().endsWith("@ganamos.app")
}
