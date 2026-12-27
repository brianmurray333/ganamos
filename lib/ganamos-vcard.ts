/**
 * The Ganamos contact card (vCard 3.0) served by /api/contact/ganamos, so a
 * parent can save the number they text chores to with the Ganamos name and
 * icon. Only public information: the Twilio number and the website.
 */
import { GANAMOS_CONTACT_PHOTO_PNG_BASE64 } from "@/lib/ganamos-contact-photo"

export const GANAMOS_WEBSITE = "https://www.ganamos.earth"

/** RFC 2425 line folding: lines of at most 75 octets, continuations start with a space. */
function fold(line: string): string {
  if (line.length <= 75) return line
  const parts = [line.slice(0, 75)]
  for (let i = 75; i < line.length; i += 74) parts.push(" " + line.slice(i, i + 74))
  return parts.join("\r\n")
}

/** Escapes text values (backslash, comma, semicolon, newline). */
function esc(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/,/g, "\\,").replace(/;/g, "\\;").replace(/\r?\n/g, "\\n")
}

export function buildGanamosVCard(phone: string): string {
  const tel = phone.trim().replace(/[^\d+]/g, "")
  const lines = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    "N:Ganamos;;;;",
    "FN:Ganamos",
    "ORG:Ganamos",
    `TEL;TYPE=CELL:${esc(tel)}`,
    `URL:${GANAMOS_WEBSITE}`,
    `PHOTO;ENCODING=b;TYPE=PNG:${GANAMOS_CONTACT_PHOTO_PNG_BASE64}`,
    "END:VCARD",
  ]
  return lines.map(fold).join("\r\n") + "\r\n"
}
