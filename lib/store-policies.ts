/**
 * The store's policy pages. They live at /shipping (shipping and returns),
 * /contact, /privacy and /terms on both ganamos.earth and satoshipet.com (payment
 * processors check them on the store's own domain). On satoshipet.com,
 * middleware.ts serves them from /satoshi-pet/<page>, which re-exports the
 * same page so it gets the store's layout. Pure data: middleware imports it.
 */
export const STORE_POLICY_LINKS = [
  { href: "/shipping", label: "Shipping & Returns" },
  { href: "/contact", label: "Contact" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
] as const

export const STORE_POLICY_PATHS: readonly string[] = STORE_POLICY_LINKS.map((l) => l.href)

/** The returns policy (a section of the shipping page). /refunds redirects here. */
export const RETURNS_POLICY_HREF = "/shipping#returns"

/** "Last updated" date on the store policy pages (shipping and returns, contact) */
export const STORE_POLICIES_UPDATED = "December 25, 2026"
