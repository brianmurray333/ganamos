import type { Metadata } from "next"
import { Card, CardContent } from "@/components/ui/card"
import { PolicyLinks } from "@/components/policy-links"

export const metadata: Metadata = {
  title: "Privacy Policy - Ganamos",
  description: "Privacy Policy for Ganamos - Learn how we protect your personal information",
}

export default function PrivacyPage() {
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
          <div className="text-center text-white">
            <h1 className="text-4xl font-bold mb-2">Privacy Policy</h1>
            <p className="text-lg opacity-90">How we protect your information</p>
          </div>
        </div>
      </div>

      {/* Privacy Policy Content */}
      <div className="container mx-auto px-4 py-12 max-w-4xl">
        <Card className="shadow-lg bg-white">
          <CardContent className="p-8 prose prose-lg max-w-none">
            <div className="text-sm text-gray-600 mb-6">
              <strong>Effective Date:</strong> June 1st, 2025 · <strong>Last updated:</strong> December 26, 2026
            </div>

            <p className="text-gray-700 mb-6">
              Ganamos ("we", "our", or "us") is committed to protecting your privacy. This Privacy Policy describes how we collect, use, and share your personal information when you use our platform, including our website <a href="https://www.ganamos.earth" className="text-emerald-600 hover:text-emerald-700 underline">https://www.ganamos.earth</a> (the "Site"), the Satoshi Pet store at <a href="https://satoshipet.com" className="text-emerald-600 hover:text-emerald-700 underline">https://satoshipet.com</a>, Satoshi Pet devices, and associated services (collectively, the "Service").
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">1. Information We Collect</h2>
            <p className="text-gray-700 mb-4">
              We collect only the minimum information necessary to provide a secure, engaging login experience and to support civic participation through our platform.
            </p>

            <h3 className="text-xl font-semibold text-gray-900 mt-6 mb-3">a. Identifiers</h3>
            <ul className="list-disc pl-6 mb-4 text-gray-700 space-y-2">
              <li><strong>Phone Number:</strong> Used to authenticate your identity through a one-time SMS code.</li>
              <li><strong>Email Address:</strong> If you choose to sign in with email, we collect your email address and use it to verify and manage your account access.</li>
            </ul>

            <h3 className="text-xl font-semibold text-gray-900 mt-6 mb-3">b. Device and Usage Information</h3>
            <p className="text-gray-700 mb-4">
              IP address, browser type, device type, and login timestamp are automatically recorded when you use our service.
            </p>

            <h3 className="text-xl font-semibold text-gray-900 mt-6 mb-3">c. Satoshi Pet Orders</h3>
            <p className="text-gray-700 mb-4">
              When you order a Satoshi Pet at satoshipet.com, we collect what we need to process the order, ship it and contact you about it:
            </p>
            <ul className="list-disc pl-6 mb-4 text-gray-700 space-y-2">
              <li><strong>Contact and shipping details:</strong> your name, email address and shipping address.</li>
              <li><strong>Order and payment details:</strong> order number, items, prices, and how you paid. If you pay in bitcoin, that is the Lightning invoice and whether it was paid. If you pay by card, your payment is processed by Stripe on its own checkout page: we receive the amounts paid, any refund or dispute, and Stripe's payment reference, and we never see or store your full card number.</li>
              <li><strong>Abuse prevention:</strong> a keyed hash of your IP address (not the address itself), used only to limit how many orders can be placed from one network.</li>
            </ul>
            <p className="text-gray-700 mb-4">
              Each order has a private link that shows its details. Without that link, the order page shows only the order status, amount, city and state, and a masked email address. Don't share your order link.
            </p>

            <h3 className="text-xl font-semibold text-gray-900 mt-6 mb-3">d. Satoshi Pet Devices</h3>
            <p className="text-gray-700 mb-4">
              A paired Satoshi Pet sends us a device ID, its pet name and type, coin spending, and game scores. Game leaderboards, which anyone can view, show the pet's name and score.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">2. How We Use Your Information</h2>
            <p className="text-gray-700 mb-4">We use your information to:</p>
            <ul className="list-disc pl-6 mb-4 text-gray-700 space-y-2">
              <li>Authenticate you via SMS or email.</li>
              <li>Enable access to your Ganamos profile.</li>
              <li>Ensure the integrity and security of the login process.</li>
              <li>Prevent fraud or unauthorized access.</li>
              <li>Improve and maintain the functionality and reliability of our platform.</li>
              <li>Process, ship and support Satoshi Pet orders, including refunds, and send order confirmations and shipping updates.</li>
            </ul>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">3. Communications</h2>
            <p className="text-gray-700 mb-4">By logging in, you consent to receive:</p>
            <ul className="list-disc pl-6 mb-4 text-gray-700 space-y-2">
              <li>One-time SMS or email verification codes (depending on your selected login method).</li>
              <li>Service-related notifications strictly necessary to operate the platform.</li>
              <li>You will not receive marketing messages from us unless you opt in separately.</li>
            </ul>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">4. Sharing and Disclosure</h2>
            <p className="text-gray-700 mb-4">We do not sell or rent your information.</p>
            <p className="text-gray-700 mb-4">We only share it with:</p>
            <ul className="list-disc pl-6 mb-4 text-gray-700 space-y-2">
              <li>Service providers (e.g., Twilio, for SMS delivery; Supabase or similar platforms for identity management and data storage; Resend, for email delivery).</li>
              <li>Stripe, our card payment processor, if you pay for a Satoshi Pet order by card. Stripe receives your name, email address, shipping address and order number, and collects your card details directly. Stripe handles them under its own privacy policy at <a href="https://stripe.com/privacy" className="text-emerald-600 hover:text-emerald-700 underline">stripe.com/privacy</a>.</li>
              <li>The shipping carrier that delivers your Satoshi Pet order, which receives your name and shipping address.</li>
              <li>Government authorities if legally required, such as in response to valid subpoenas or court orders.</li>
            </ul>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">5. Data Security</h2>
            <p className="text-gray-700 mb-4">We follow industry best practices to protect your personal information, including:</p>
            <ul className="list-disc pl-6 mb-4 text-gray-700 space-y-2">
              <li>End-to-end encryption of login data in transit.</li>
              <li>Role-based access controls within our systems.</li>
              <li>Periodic review of our access and storage policies.</li>
            </ul>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">6. Your Choices</h2>
            <ul className="list-disc pl-6 mb-4 text-gray-700 space-y-2">
              <li><strong>Opt-out of messaging:</strong> You may reply "STOP" to any SMS message to prevent further delivery.</li>
              <li><strong>Orders:</strong> We keep order records for as long as needed to fulfil, support and refund orders and to meet our legal and accounting obligations. To correct a shipping address before your order ships, email <a href="mailto:support@ganamos.earth" className="text-emerald-600 hover:text-emerald-700 underline">support@ganamos.earth</a>.</li>
              <li><strong>Delete your data:</strong> Contact us at <a href="mailto:support@ganamos.earth" className="text-emerald-600 hover:text-emerald-700 underline">support@ganamos.earth</a> to request account deletion or data export.</li>
            </ul>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">7. Children's Accounts</h2>
            <p className="text-gray-700 mb-4">
              Children under 13 may use Ganamos and Satoshi Pet only through a child account created by their parent or guardian. If we learn that a child under 13 is using an account that a parent did not create for them, we will delete that account.
            </p>

            <h3 className="text-xl font-semibold text-gray-900 mt-6 mb-3">a. Who can create a child account</h3>
            <p className="text-gray-700 mb-4">
              Only a parent or guardian signed in to their own Ganamos account can create a child account, from inside the Ganamos app. Children can't sign up on their own. A child account has no email address, phone number or password of its own, so the child can't sign in to it: it is used only through the parent's signed-in app and through a Satoshi Pet paired to it. By creating the account, the parent consents to our collecting and using the child's information as described in this section, and they manage it from their own account.
            </p>

            <h3 className="text-xl font-semibold text-gray-900 mt-6 mb-3">b. What we collect and why</h3>
            <ul className="list-disc pl-6 mb-4 text-gray-700 space-y-2">
              <li><strong>Name and picture:</strong> the name the parent enters, a username made from it, and an avatar (one of our illustrations, or a picture the parent uploads). We use these to show the child in the family and in the app.</li>
              <li><strong>Sats and jobs:</strong> the child's balance, and the jobs, posts and fixes made from the child's account, including any photos, descriptions and locations added to them. We use these to run jobs, pay rewards and show the family's activity.</li>
              <li><strong>Satoshi Pet:</strong> if a pet is paired to the account, its device ID and network hardware address, its name and type, firmware version, battery level, when it last connected, coin spending, game scores and daily play time. We use these to run the pet and its games.</li>
            </ul>
            <p className="text-gray-700 mb-4">
              Each child account also has an internal email address so that it can exist in our login system. It belongs to no one, and we never send email or text messages to a child. We don't use a child's information for advertising, and we don't sell it. We share it only with the service providers that run Ganamos (Supabase stores it; Groq's AI checks a fix photo against the job's photo), and as described in section 4.
            </p>

            <h3 className="text-xl font-semibold text-gray-900 mt-6 mb-3">c. What others can see</h3>
            <ul className="list-disc pl-6 mb-4 text-gray-700 space-y-2">
              <li>Game leaderboards, which anyone can view, show the pet's name, type and score, not the child's name.</li>
              <li>The child's name, username and avatar can be seen only by the child's parents and by people in the same family or groups as the child, for example when choosing someone to assign a job to. Other Ganamos users can't see or search for the child's profile.</li>
              <li>A post made from the child's account shows the child's first name and last initial to the people who can see the post. A post sent to the family, a group or one person is seen only by them. A public post can be seen by anyone on Ganamos. A public post made from a child's account is never shared on the public Nostr network or in a Sphinx community.</li>
              <li>Each child account has a friend link (satoshipet.com followed by the child's username). Anyone who opens it sees the child's first name and pet.</li>
            </ul>

            <h3 className="text-xl font-semibold text-gray-900 mt-6 mb-3">d. Parents' choices</h3>
            <p className="text-gray-700 mb-4">
              The parent who created the account, and any co-parent they add to their family, can see the child's profile, balance and activity in the app, approve the child's jobs, and change the child's avatar. Only a parent can withdraw the child's sats. The parent who created the account can remove it in the app at any time: its pet is unpaired, its sats move to that parent, and the account can no longer be used or collect anything new. A parent can also email us at <a href="mailto:support@ganamos.earth" className="text-emerald-600 hover:text-emerald-700 underline">support@ganamos.earth</a> to review, correct or delete their child's information, or to withdraw consent.
            </p>

            <h3 className="text-xl font-semibold text-gray-900 mt-6 mb-3">e. How long we keep it</h3>
            <p className="text-gray-700 mb-4">
              We keep a child's information while the account is open. When a parent removes the account in the app, we keep its records, including the child's name, avatar and job and payment history, and the pet's past scores stay on the leaderboards under the pet's name. To have these permanently deleted, email <a href="mailto:support@ganamos.earth" className="text-emerald-600 hover:text-emerald-700 underline">support@ganamos.earth</a>. Once we've confirmed you're the child's parent or guardian, we'll delete them, except for payment records we must keep by law.
            </p>

            <h3 className="text-xl font-semibold text-gray-900 mt-6 mb-3">f. Contact</h3>
            <p className="text-gray-700 mb-4">
              For questions about a child's information, email <a href="mailto:support@ganamos.earth" className="text-emerald-600 hover:text-emerald-700 underline">support@ganamos.earth</a>.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">8. Updates to This Policy</h2>
            <p className="text-gray-700 mb-4">
              We may update this Privacy Policy from time to time. Changes will be posted at this URL with an updated effective date.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">9. Contact Us</h2>
            <p className="text-gray-700 mb-4">
              If you have any questions or concerns about this policy, email us at <a href="mailto:support@ganamos.earth" className="text-emerald-600 hover:text-emerald-700 underline">support@ganamos.earth</a>.
            </p>

            <PolicyLinks />
          </CardContent>
        </Card>
      </div>
    </div>
  )
} 