import type { Metadata } from "next"
import { Card, CardContent } from "@/components/ui/card"
import { PolicyLinks } from "@/components/policy-links"
import { STORE_POLICIES_UPDATED } from "@/lib/store-policies"
import { SUPPORT_EMAIL } from "@/lib/pet-order-constants"

export const metadata: Metadata = {
  title: "Contact - Satoshi Pet",
  description: "Contact Satoshi Pet and Ganamos support",
}

const link = "text-emerald-600 hover:text-emerald-700 underline"
const h2 = "text-2xl font-bold text-gray-900 mt-8 mb-4"
const list = "list-disc pl-6 mb-4 text-gray-700 space-y-2"

export default function ContactPage() {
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
            <h1 className="text-4xl font-bold mb-2">Contact</h1>
            <p className="text-lg opacity-90">We're happy to help</p>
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
              Satoshi Pet and Ganamos are run by Ganamos LLC. Questions about an order, a return, your pet or your account? Get in touch.
            </p>

            <h2 className={h2}>Email</h2>
            <p className="text-gray-700 mb-4">
              <a href={`mailto:${SUPPORT_EMAIL}`} className={`${link} font-semibold`}>{SUPPORT_EMAIL}</a>
            </p>
            <p className="text-gray-700 mb-4">
              We usually reply within 1–2 business days.
            </p>

            <h2 className={h2}>Order questions</h2>
            <ul className={list}>
              <li>Your order page (the link in your order confirmation email) shows your order's status and, once it ships, its tracking number.</li>
              <li>When you email us, include your order number so we can help faster.</li>
              <li>Setting up your pet? See the <a href="https://satoshipet.com/setup" className={link}>setup guide</a>.</li>
            </ul>

            <PolicyLinks />
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
