import { STORE_POLICY_LINKS } from "@/lib/store-policies"
import { SUPPORT_EMAIL } from "@/lib/pet-order-constants"

/**
 * The order page's quiet header and footer, like a checkout flow: the
 * satoshipet.com tilted logo and a close button (both to the home page), and
 * one slim line of policy links and the support email.
 */
export function OrderSiteHeader() {
  return (
    <header className="mx-auto flex w-full max-w-[560px] items-center justify-between px-4 pb-3 pt-5">
      <a
        href="/"
        aria-label="SatoshiPet home"
        className="inline-flex -rotate-3 items-center gap-2 rounded-[18px] border-[3px] border-[#1F1A3D] bg-white py-1 pl-1.5 pr-3.5 no-underline shadow-[3px_3px_0_#1F1A3D]"
      >
        <span className="grid h-8 w-8 flex-none place-items-center rounded-full bg-[#8b5cf6]">
          <img src="/satoshi-pet/v2/paw.svg" alt="" width={20} height={20} className="h-5 w-5" />
        </span>
        <span className="text-[22px] font-extrabold text-[#1F1A3D] [font-family:var(--spv-baloo),sans-serif]">SatoshiPet</span>
      </a>
      <a
        href="/"
        aria-label="Close"
        title="Close"
        className="grid h-11 w-11 place-items-center rounded-full border-[3px] border-[#1F1A3D] bg-white text-[#1F1A3D] no-underline hover:bg-[#FFF4E5]"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" aria-hidden="true">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </a>
    </header>
  )
}

export function OrderSiteFooter() {
  return (
    <footer className="mx-auto w-full max-w-[560px] px-4 pb-6 pt-2 text-center text-xs text-[#6B6680]">
      <nav aria-label="Footer" className="flex flex-wrap justify-center gap-x-3 gap-y-1">
        {STORE_POLICY_LINKS.map(l => (
          <a key={l.href} href={l.href} className="hover:underline">{l.label}</a>
        ))}
        <a href={`mailto:${SUPPORT_EMAIL}`} className="hover:underline">{SUPPORT_EMAIL}</a>
      </nav>
    </footer>
  )
}
