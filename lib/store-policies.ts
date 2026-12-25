/**
 * The store's policy pages. They live at /privacy, /terms, /refunds,
 * /shipping and /contact on both ganamos.earth and satoshipet.com (payment
 * processors check them on the store's own domain). On satoshipet.com,
 * middleware.ts serves them from /satoshi-pet/<page>, which re-exports the
 * same page so it gets the store's layout. Pure data: middleware imports it.
 */
export const STORE_POLICY_LINKS = [
  { href: "/refunds", label: "Refunds & Returns" },
  { href: "/shipping", label: "Shipping" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
  { href: "/contact", label: "Contact" },
] as const

export const STORE_POLICY_PATHS: readonly string[] = STORE_POLICY_LINKS.map((l) => l.href)

/** "Last updated" date on the store policy pages (refunds, shipping, contact) */
export const STORE_POLICIES_UPDATED = "December 25, 2026"
