import { buildGanamosVCard } from "@/lib/ganamos-vcard"

export const dynamic = "force-dynamic"

/**
 * GET → ganamos.vcf: the Ganamos contact card (name, icon, the number parents
 * text chores to). Public on purpose: it holds only the public Twilio number.
 * 404 when TWILIO_FROM_NUMBER isn't set. On iOS, opening it shows the card
 * with the avatar and "Create New Contact".
 */
export async function GET() {
  const number = process.env.TWILIO_FROM_NUMBER?.trim()
  if (!number) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } })
  return new Response(buildGanamosVCard(number), {
    status: 200,
    headers: {
      "Content-Type": "text/vcard; charset=utf-8",
      "Content-Disposition": 'attachment; filename="ganamos.vcf"',
      "Cache-Control": "public, max-age=3600, s-maxage=3600",
    },
  })
}
