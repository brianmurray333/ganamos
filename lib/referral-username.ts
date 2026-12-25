/**
 * Referral link usernames (satoshipet.com/<username>). Pure functions with no
 * imports, so middleware.ts (edge) and the server share one rule.
 */

/** Ganamos usernames are lower case letters, digits, "_" and "-" (at most 20 today) */
const USERNAME_RE = /^[a-z0-9_-]{1,32}$/

/**
 * One-segment paths satoshipet.com uses or might use, never read as a
 * username. Keep in step with middleware.ts (which serves the real ones).
 */
export const RESERVED_REFERRAL_NAMES: ReadonlySet<string> = new Set([
  // pages and routes on satoshipet.com
  "leaderboard", "order", "orders", "setup", "pet", "pets", "api", "satoshi-pet", "r",
  "pet-store", "store", "shop", "checkout", "cart", "buy",
  // the main app's paths (kept out so a link never looks like one of them)
  "admin", "auth", "login", "logout", "signin", "signup", "register", "wallet", "profile",
  "connect-pet", "dashboard", "settings", "map", "post", "posts", "jobs", "family", "groups",
  "docs", "privacy", "terms", "refunds", "refund", "returns", "shipping", "faq", "help", "support", "about", "contact", "blog", "news", "press",
  // referral words
  "referral", "referrals", "refer", "ref", "invite", "invites", "ambassador", "ambassadors",
  // framework and well-known files
  "_next", "static", "public", "assets", "images", "img", "fonts", "favicon", "robots", "sitemap",
  "manifest", "well-known", "opengraph-image", "twitter-image", "icon", "apple-icon",
  // generic names nobody should own
  "www", "mail", "email", "root", "system", "satoshipet", "satoshi", "ganamos", "official",
  "null", "undefined", "none", "test", "index", "home",
])

/** A username from a link or cookie, lower-cased, or null when it can't be a referrer's */
export function normalizeReferralUsername(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  let s = raw.trim()
  try {
    s = decodeURIComponent(s)
  } catch {
    return null
  }
  s = s.replace(/^@/, "").toLowerCase()
  if (!USERNAME_RE.test(s) || RESERVED_REFERRAL_NAMES.has(s)) return null
  return s
}

