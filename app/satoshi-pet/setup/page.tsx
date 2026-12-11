import type { Metadata } from "next"
import { headers } from "next/headers"
import { ArrowRight, Cat, Link2, Plug, Wifi } from "lucide-react"
import { Button } from "@/components/ui/button"
import { GANAMOS_CONNECT_PET_URL, GANAMOS_SIGNUP_FOR_PET_URL, SUPPORT_EMAIL } from "@/lib/pet-order-constants"

export const metadata: Metadata = {
  title: "Setup - Satoshi Pet",
  description: "Plug it in, put it on your Wi-Fi, then connect it in the Ganamos app. A few minutes, start to finish.",
  alternates: { canonical: "https://satoshipet.com/setup" },
}

/**
 * The setup guide (satoshipet.com/setup). Same three steps as the Connect Pet
 * sheet in the Ganamos app (components/connect-pet-sheet.tsx), in the
 * landing page's look.
 */
const steps = [
  {
    icon: <Plug className="h-5 w-5 text-white/40" aria-hidden="true" />,
    title: "Plug it in",
    body: <>Wait for its &ldquo;Wi&#8209;Fi setup&rdquo; screen. It names its own network to join, like SatoshiPet&#8209;Setup&#8209;7F3A.</>,
  },
  {
    icon: <Wifi className="h-5 w-5 text-white/40" aria-hidden="true" />,
    title: "Join its “SatoshiPet‑Setup” network and pick your home Wi‑Fi",
    body: (
      <>
        On your phone, in Settings &rsaquo; Wi&#8209;Fi. A page pops up: choose your home network and enter its
        password. Pets need 2.4&nbsp;GHz Wi&#8209;Fi.
      </>
    ),
  },
  {
    icon: <Link2 className="h-5 w-5 text-white/40" aria-hidden="true" />,
    title: "Open Ganamos › Connect Pet",
    body: (
      <>
        It finds your pet on your Wi&#8209;Fi and asks for the code on its screen. No account yet?{" "}
        <a href={GANAMOS_SIGNUP_FOR_PET_URL} className="text-[#F7931A] hover:underline">
          Make one free
        </a>
        ; you&apos;ll come straight back.
      </>
    ),
  },
]

const troubleshooting = [
  {
    q: "The screen says “Not connected. Rejoin…”",
    a: "Rejoin the SatoshiPet-Setup network it names and try again. Check the password, and that your network is 2.4 GHz.",
  },
  {
    q: "No page popped up after joining",
    a: "Open your browser and go to 192.168.4.1.",
  },
  {
    q: "It shows a code but the app can’t find it",
    a: "Your phone may be on mobile data. Join your home Wi-Fi, or enter the code anyway.",
  },
  {
    q: "Moving it to a new network",
    a: "Hold its button to open Wi-Fi setup again.",
  },
]

export default function SetupPage() {
  // satoshipet.com serves the landing page at "/"; elsewhere it lives at /satoshi-pet
  const host = headers().get("host") ?? ""
  const homeHref = /(^|\.)(satoshipet\.com|satoshi\.pet)(:\d+)?$/.test(host) ? "/" : "/satoshi-pet"

  return (
    <div className="relative isolate min-h-screen text-white">
      {/* Starfield behind the whole page, as on the landing page */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 -z-20 bg-[#05060b] bg-cover bg-center"
        style={{ backgroundImage: "url(/satoshi-pet/space.jpg)" }}
      />
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 bg-[#05060b]/55" />

      <header className="sticky top-0 z-50 border-b border-white/10 bg-[#05060b]/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4">
          <a href={homeHref} className="flex shrink-0 items-center gap-2">
            <img
              src="/satoshi-pet-favicon.svg"
              alt=""
              width={32}
              height={32}
              className="h-8 w-8 drop-shadow-[0_0_10px_rgba(139,92,246,0.55)]"
            />
            <span className="text-lg font-bold tracking-tight">Satoshi Pet</span>
          </a>
          <Button
            asChild
            size="sm"
            variant="outline"
            className="gap-1.5 border-white/25 bg-white/5 text-white hover:bg-white/15 hover:text-white"
          >
            <a href={GANAMOS_CONNECT_PET_URL}>
              <Cat className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
              Connect Pet
            </a>
          </Button>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-14 sm:py-20">
        <div className="mb-10 text-center">
          <h1 className="mb-3 text-3xl font-bold tracking-tight sm:text-4xl">Set up your Satoshi Pet</h1>
          <p className="text-white/60">Three steps, a few minutes. Have your Wi&#8209;Fi password handy.</p>
        </div>

        <ol className="relative space-y-8 before:absolute before:bottom-3 before:left-6 before:top-3 before:w-px before:bg-gradient-to-b before:from-[#F7931A]/60 before:to-white/10">
          {steps.map((s, i) => (
            <li key={s.title} className="relative flex gap-6">
              <div className="relative z-10 flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full bg-[#0b0c12] text-lg font-bold text-[#F7931A] shadow-[0_0_20px_rgba(247,147,26,0.25)] ring-1 ring-[#F7931A]/50">
                {i + 1}
              </div>
              <div className="min-w-0 pt-1.5">
                <h2 className="mb-2 flex items-center gap-2 text-xl font-semibold">
                  {s.icon}
                  {s.title}
                </h2>
                <p className="text-white/60">{s.body}</p>
              </div>
            </li>
          ))}
        </ol>

        <div className="mt-12 text-center">
          <Button
            asChild
            size="lg"
            className="h-14 bg-[#F7931A] px-8 font-semibold text-[#1d1100] hover:bg-[#ffa94d]"
          >
            <a href={GANAMOS_CONNECT_PET_URL}>
              Connect your pet
              <ArrowRight className="ml-2 h-5 w-5" aria-hidden="true" />
            </a>
          </Button>
          <p className="mt-4 text-sm text-white/60">
            New to Ganamos?{" "}
            <a href={GANAMOS_SIGNUP_FOR_PET_URL} className="font-medium text-[#F7931A] hover:underline">
              Make a free account
            </a>
          </p>
        </div>

        <section aria-labelledby="trouble" className="mt-16 rounded-2xl border border-white/10 bg-white/[0.03] p-6 sm:p-8">
          <h2 id="trouble" className="mb-5 text-xl font-semibold">If it gets stuck</h2>
          <dl className="space-y-4 text-sm">
            {troubleshooting.map((t) => (
              <div key={t.q}>
                <dt className="font-medium text-white">{t.q}</dt>
                <dd className="text-white/60">{t.a}</dd>
              </div>
            ))}
            <div>
              <dt className="font-medium text-white">Still stuck?</dt>
              <dd className="text-white/60">
                Email{" "}
                <a href={`mailto:${SUPPORT_EMAIL}`} className="text-[#F7931A] hover:underline">
                  {SUPPORT_EMAIL}
                </a>
              </dd>
            </div>
          </dl>
        </section>
      </main>

      <footer className="border-t border-white/10 py-10 text-white/55">
        <div className="mx-auto max-w-6xl px-4 text-center text-sm">
          <p>
            © {new Date().getFullYear()} Satoshi Pet. A product by{" "}
            <a href="https://ganamos.earth" className="text-white hover:underline">
              Ganamos
            </a>
          </p>
        </div>
      </footer>
    </div>
  )
}
