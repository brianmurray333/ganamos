import type { Metadata } from "next"
import { Card, CardContent } from "@/components/ui/card"
import { PolicyLinks } from "@/components/policy-links"
import { STORE_POLICIES_UPDATED } from "@/lib/store-policies"
import { SUPPORT_EMAIL } from "@/lib/pet-order-constants"

export const metadata: Metadata = {
  title: "Refund & Return Policy - Satoshi Pet",
  description: "Refund and return policy for Satoshi Pet orders: 30-day returns, a 1-year limited warranty and refunds to your original payment method",
}

const link = "text-emerald-600 hover:text-emerald-700 underline"
const h2 = "text-2xl font-bold text-gray-900 mt-8 mb-4"
const list = "list-disc pl-6 mb-4 text-gray-700 space-y-2"

export default function RefundsPage() {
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
            <h1 className="text-4xl font-bold mb-2">Refund &amp; Return Policy</h1>
            <p className="text-lg opacity-90">For Satoshi Pet orders</p>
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
              Satoshi Pet, a handheld electronic toy sold at <a href="https://satoshipet.com" className={link}>satoshipet.com</a>, is sold by Ganamos LLC ("we", "us"). We want you to love your pet. If something isn't right, here's how we make it right.
            </p>

            <h2 className={h2}>1. Cancel before it ships</h2>
            <p className="text-gray-700 mb-4">
              Changed your mind before your order ships? Email us and we'll cancel it and refund you in full, shipping included.
            </p>

            <h2 className={h2}>2. 30-day returns</h2>
            <p className="text-gray-700 mb-4">
              You can return an unused Satoshi Pet in its original packaging within 30 days of delivery for a full refund of the item price. Return shipping is paid by you, unless the item is defective.
            </p>

            <h2 className={h2}>3. Defective items: 1-year limited warranty</h2>
            <p className="text-gray-700 mb-4">
              If your Satoshi Pet stops working because of a defect within 1 year of delivery, we'll replace it or give you a full refund. We cover return shipping for defective items. The warranty doesn't cover damage from accidents, misuse, water or modifications.
            </p>

            <h2 className={h2}>4. Lost or damaged in shipping</h2>
            <p className="text-gray-700 mb-4">
              If your package is lost or arrives damaged, contact us and we'll send a replacement or refund you. See our <a href="/shipping" className={link}>Shipping Policy</a>.
            </p>

            <h2 className={h2}>5. How to start a return</h2>
            <ul className={list}>
              <li>Email <a href={`mailto:${SUPPORT_EMAIL}`} className={link}>{SUPPORT_EMAIL}</a> with your order number and what's wrong (a photo helps for damaged or defective items).</li>
              <li>We'll reply with where to send it.</li>
              <li>Please don't send items back without contacting us first.</li>
            </ul>

            <h2 className={h2}>6. How you're refunded</h2>
            <p className="text-gray-700 mb-4">
              We process refunds within 5 business days of receiving your return (or of cancelling your order). Refunds go back to your original payment method:
            </p>
            <ul className={list}>
              <li><strong>Bitcoin payments:</strong> refunded in bitcoin, to a Lightning invoice or bitcoin address you give us. We refund the amount you paid in sats.</li>
              <li><strong>Card payments:</strong> refunded to the card you paid with. Your bank may take a few extra days to show it.</li>
            </ul>

            <h2 className={h2}>7. Questions</h2>
            <p className="text-gray-700 mb-4">
              Email <a href={`mailto:${SUPPORT_EMAIL}`} className={link}>{SUPPORT_EMAIL}</a> or see our <a href="/contact" className={link}>Contact</a> page. We usually reply within 1–2 business days.
            </p>

            <PolicyLinks />
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
