/**
 * Shipping carriers and tracking links for Satoshi Pet orders. Pure helpers,
 * safe in client components (the admin Pet Orders page) and on the server.
 */

export const SHIPPING_CARRIERS = ["USPS", "UPS", "FedEx", "DHL", "Other"] as const
export type ShippingCarrier = (typeof SHIPPING_CARRIERS)[number]
export const DEFAULT_SHIPPING_CARRIER: ShippingCarrier = "USPS"

const TRACKING_URLS: Partial<Record<ShippingCarrier, (n: string) => string>> = {
  USPS: n => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`,
  UPS: n => `https://www.ups.com/track?tracknum=${n}`,
  FedEx: n => `https://www.fedex.com/fedextrack/?trknbr=${n}`,
  DHL: n => `https://www.dhl.com/us-en/home/tracking/tracking-express.html?submit=1&tracking-id=${n}`,
}

/** The carrier's tracking page for a number, or null (no number, or a carrier without a known page). */
export function trackingUrl(carrier: string | null | undefined, trackingNumber: string | null | undefined): string | null {
  if (!trackingNumber) return null
  const build = TRACKING_URLS[(carrier || DEFAULT_SHIPPING_CARRIER) as ShippingCarrier]
  return build ? build(encodeURIComponent(trackingNumber)) : null
}

/** Trim, drop inner spaces, check the shape. Empty means "no tracking number". */
export function normalizeTrackingNumber(raw: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  const value = String(raw ?? "").replace(/\s+/g, "").toUpperCase()
  if (!value) return { ok: true, value: null }
  if (value.length > 60 || !/^[A-Z0-9-]+$/.test(value)) {
    return { ok: false, error: "Tracking numbers are letters, digits and dashes (up to 60)." }
  }
  return { ok: true, value }
}

export function normalizeCarrier(raw: unknown): ShippingCarrier | null {
  if (raw == null || raw === "") return DEFAULT_SHIPPING_CARRIER
  return (SHIPPING_CARRIERS as readonly string[]).includes(String(raw)) ? (raw as ShippingCarrier) : null
}
