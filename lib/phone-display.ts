/**
 * Showing phone numbers to people (client-safe; no server imports).
 * Numbers are stored and sent as E.164 (lib/phone-verification.ts).
 */

/** North American numbers as "(571) 343-4293"; anything else as given. */
export function formatPhoneForDisplay(phone: string | null | undefined): string {
  if (!phone) return ""
  const trimmed = phone.trim()
  const digits = trimmed.replace(/\D/g, "")
  const national =
    digits.length === 11 && digits.startsWith("1")
      ? digits.slice(1)
      : digits.length === 10 && !trimmed.startsWith("+")
        ? digits
        : null
  if (!national) return trimmed
  return `(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`
}

/** A sms: link that opens Messages to the number (digits and a leading + only). */
export function smsHref(phone: string): string {
  const trimmed = phone.trim()
  return `sms:${trimmed.startsWith("+") ? "+" : ""}${trimmed.replace(/\D/g, "")}`
}
