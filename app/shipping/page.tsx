import type { Metadata } from "next"
import { Card, CardContent } from "@/components/ui/card"
import { PolicyLinks } from "@/components/policy-links"
import { STORE_POLICIES_UPDATED } from "@/lib/store-policies"
import { SUPPORT_EMAIL } from "@/lib/pet-order-constants"

export const metadata: Metadata = {
  title: "Shipping & Returns - Satoshi Pet",
  description: "Shipping and returns for Satoshi Pet orders: where we ship, how fast, and what happens if an order is cancelled, lost, damaged or not working",
}

const link = "text-emerald-600 hover:text-emerald-700 underline"
const h2 = "text-2xl font-bold text-gray-900 mt-8 mb-4"
const list = "list-disc pl-6 mb-4 text-gray-700 space-y-2"

export default function ShippingPage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-emerald-50 via-white to-blue-50">
      {/* Hero Background */}
      <div
        className="relative w-full h-64 bg-cover bg-center bg-no-repeat"
        style={{
          backgroundImage: "url('/images/community-fixing.jpg')",
        }}
      >
        <div className="absolute inset-0 bg-black/40" />
        <div className="relative z-10 flex items-center justify-center h-full">
          <div className="text-center text-white px-4">
            <h1 className="text-4xl font-bold mb-2">Shipping &amp; Returns</h1>
            <p className="text-lg opacity-90">Getting your Satoshi Pet to you</p>
          </div>
        </div>
      </div>

      <div className="container mx-auto px-4 py-12 max-w-4xl">
        <Card className="shadow-lg bg-white">
          <CardContent className="p-8 prose prose-lg max-w-none">
            <div className="text-sm text-gray-600 mb-6">
              <strong>Last updated:</strong> {STORE_POLICIES_UPDATED}
            </div>

            <p className="text-gray-700 mb-6">
              Satoshi Pet orders from <a href="https://satoshipet.com" className={link}>satoshipet.com</a> are shipped by Ganamos LLC ("we", "us").
            </p>

            <h2 className={h2}>1. Where we ship</h2>
            <p className="text-gray-700 mb-4">
              We ship to addresses in the United States, including Alaska and Hawaii. We don't ship internationally yet.
            </p>

            <h2 className={h2}>2. Shipping cost</h2>
            <p className="text-gray-700 mb-4">
              Shipping is a flat rate, shown at checkout before you pay. Orders to Alaska and Hawaii have a higher flat rate.
            </p>

            <h2 className={h2}>3. When it ships</h2>
            <ul className={list}>
              <li>Satoshi Pets are in stock and ready to ship. We ship orders quickly.</li>
              <li>We'll email you when your order is on its way. Your order page (the link in your order confirmation email) also shows the tracking number once it ships.</li>
              <li>Delivery time depends on the carrier and where you live; Alaska and Hawaii can take a little longer.</li>
            </ul>

            <h2 className={h2}>4. Wrong address?</h2>
            <p className="text-gray-700 mb-4">
              Please check your address at checkout. If you spot a mistake, email <a href={`mailto:${SUPPORT_EMAIL}`} className={link}>{SUPPORT_EMAIL}</a> as soon as you can and we'll fix it if your order hasn't shipped yet.
            </p>

            <h2 className={h2}>5. Lost packages</h2>
            <p className="text-gray-700 mb-4">
              If your package hasn't arrived or is lost, email <a href={`mailto:${SUPPORT_EMAIL}`} className={link}>{SUPPORT_EMAIL}</a> with your order number. We'll replace it or refund you.
            </p>

            <h2 id="returns" className={`${h2} scroll-mt-24`}>6. Returns and refunds</h2>
            <p className="text-gray-700 mb-4">
              <strong>All sales are final. We don't accept returns or exchanges.</strong> So you're never stuck, we make these exceptions:
            </p>
            <ul className={list}>
              <li><strong>Cancelled before it ships:</strong> if you cancel before your order ships, we refund you in full, shipping included.</li>
              <li><strong>Damaged or not working on arrival:</strong> if your Satoshi Pet arrives damaged or doesn't work, tell us within 14 days of delivery and we'll replace it, or refund you if we can't.</li>
              <li><strong>Lost in the mail:</strong> we'll replace it or refund you (see above).</li>
            </ul>
            <p className="text-gray-700 mb-4">
              <strong>How:</strong> email <a href={`mailto:${SUPPORT_EMAIL}`} className={link}>{SUPPORT_EMAIL}</a> with your order number (and a photo, for a damaged pet). Please don't send anything back unless we ask.
            </p>
            <p className="text-gray-700 mb-4">
              <strong>Refunds</strong> go back to your original payment method. Bitcoin payments are refunded in bitcoin, the same number of sats you paid, to a Lightning invoice or bitcoin address you give us. Card payments are refunded to the card you paid with.
            </p>

            <h2 className={h2}>7. Questions</h2>
            <p className="text-gray-700 mb-4">
              See our <a href="/contact" className={link}>Contact</a> page. We usually reply within 1–2 business days.
            </p>

            <PolicyLinks />
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
