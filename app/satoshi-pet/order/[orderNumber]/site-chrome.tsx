"use client"

import { useState } from "react"
import { STORE_POLICY_LINKS } from "@/lib/store-policies"
import { SUPPORT_EMAIL } from "@/lib/pet-order-constants"

/**
 * The satoshipet.com header and footer for the order page: the landing page's
 * tilted logo, section nav (a menu button on phones) and the orange footer.
 * Section links go back to the landing page.
 */
const NAV: [string, string][] = [
  ["/#demo", "How it works"],
  ["/#story", "Story"],
  ["/#parents", "Parents"],
  ["/#scores", "Scores"],
  ["/#faq", "FAQ"],
]

export function OrderSiteHeader() {
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <header className="so-header relative mx-auto flex w-full max-w-[1200px] items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:py-4">
      <a
        href="/"
        aria-label="SatoshiPet home"
        className="so-logo inline-flex -rotate-3 items-center gap-2 rounded-[20px] border-[3px] border-[#1F1A3D] bg-white py-1 pl-1.5 pr-3 no-underline shadow-[3px_3px_0_#1F1A3D] sm:gap-2.5 sm:border-4 sm:py-1.5 sm:pl-2 sm:pr-4 sm:shadow-[4px_4px_0_#1F1A3D]"
      >
        <span className="grid h-8 w-8 flex-none place-items-center rounded-full bg-[#8b5cf6] sm:h-10 sm:w-10">
          <img src="/satoshi-pet/v2/paw.svg" alt="" width={24} height={24} className="h-5 w-5 sm:h-6 sm:w-6" />
        </span>
        <span className="text-[21px] font-extrabold text-[#1F1A3D] [font-family:var(--spv-baloo),sans-serif] sm:text-[26px]">SatoshiPet</span>
      </a>
      <nav aria-label="Sections" className="hidden flex-wrap gap-x-[26px] gap-y-2 font-extrabold md:flex">
        {NAV.map(([href, label]) => (
          <a key={href} href={href} className="no-underline">{label}</a>
        ))}
      </nav>
      <div className="flex items-center gap-2.5">
        <a
          href={`mailto:${SUPPORT_EMAIL}`}
          className="hidden whitespace-nowrap rounded-full border-[3px] border-[#1F1A3D] bg-white px-4 py-2 text-[15px] font-extrabold no-underline hover:bg-[#FFF4E5] sm:inline-flex"
        >
          Need help?
        </a>
        <button
          type="button"
          className="grid h-[46px] w-[46px] place-items-center rounded-full border-[3px] border-[#1F1A3D] bg-white p-0 text-[#1F1A3D] md:hidden"
          aria-label={menuOpen ? "Close menu" : "Open menu"}
          aria-expanded={menuOpen}
          aria-controls="so-menu"
          onClick={() => setMenuOpen(o => !o)}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" aria-hidden="true">
            {menuOpen ? <path d="M6 6l12 12M18 6 6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
          </svg>
        </button>
      </div>
      {menuOpen && (
        <nav
          id="so-menu"
          aria-label="Sections"
          className="absolute left-4 right-4 top-[calc(100%-4px)] z-40 flex flex-col rounded-3xl border-[3px] border-[#1F1A3D] bg-white p-2 text-[19px] font-extrabold shadow-[4px_4px_0_#1F1A3D] md:hidden"
        >
          {NAV.map(([href, label]) => (
            <a key={href} href={href} className="rounded-2xl px-4 py-3 no-underline hover:bg-[#FFF4E5]" onClick={() => setMenuOpen(false)}>{label}</a>
          ))}
          <a href={`mailto:${SUPPORT_EMAIL}`} className="rounded-2xl px-4 py-3 no-underline hover:bg-[#FFF4E5]">Need help?</a>
        </nav>
      )}
    </header>
  )
}

export function OrderSiteFooter() {
  return (
    <footer className="bg-[#f7931a] px-4 py-8 text-center text-white">
      <img src="/satoshi-pet/v2/coin.png" alt="" width={44} height={44} className="mx-auto mb-3 h-11 w-11" />
      <nav aria-label="Footer" className="flex flex-wrap justify-center gap-x-5 gap-y-2 text-[15px] font-extrabold">
        <a href="/" className="!text-white hover:underline">SatoshiPet home</a>
        {STORE_POLICY_LINKS.map(l => (
          <a key={l.href} href={l.href} className="!text-white hover:underline">{l.label}</a>
        ))}
        <a href={`mailto:${SUPPORT_EMAIL}`} className="!text-white hover:underline">{SUPPORT_EMAIL}</a>
      </nav>
      <p className="m-0 mt-3 text-sm">© {new Date().getFullYear()} SatoshiPet · A product by Ganamos LLC</p>
    </footer>
  )
}
