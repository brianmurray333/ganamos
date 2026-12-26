import { SatoshiPetStore } from "./store"
import { cardCheckoutEnabled, stripeTaxEnabled } from "@/lib/stripe"

// satoshipet.com: the landing page and checkout (store.tsx). A friend's
// referral link (satoshipet.com/<username>) renders the same store from
// ./r/[username] with the referral banner.
export default function SatoshiPetPage() {
  // Card checkout is offered only when it is enabled on the server (lib/stripe.ts)
  return <SatoshiPetStore cardCheckout={{ enabled: cardCheckoutEnabled(), taxEnabled: stripeTaxEnabled() }} />
}
