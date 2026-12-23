"use client"

/**
 * /pet/<CODE>: where the QR code on an unpaired pet's screen goes (once the
 * pet is online). Signed in, pet setup opens right here with the code
 * already filled in, so nobody types it. Signed out, it asks them to sign in
 * (or make an account) first and comes back here after.
 *
 * Setup runs on this page rather than hopping to /profile?sheet=pet-setup:
 * the hop cost a second route load (middleware session check, the profile's
 * own data) before the sheet could open, and a code carried in the URL could
 * be lost on the way. Closing setup goes to the profile.
 *
 * A parent "viewing as" one of their kids is switched back to themselves
 * first: setting up a pet is the parent's flow ("Who's this pet for?"), and
 * the kid they were viewing starts picked.
 *
 * The code is only a pairing code: pairing still needs the pet to have
 * checked in within the last minute or two (app/api/device/register). The
 * open setup tells the pet it's being set up (it shows its egg) and stops
 * when it closes (lib/pet-scan-heartbeat.ts).
 */
import { useEffect, useRef, useState } from "react"
import { useParams, useRouter } from "next/navigation"
import { useAuth } from "@/components/auth-provider"
import { Button } from "@/components/ui/button"
import { cleanPairingCode, PAIRING_CODE_LENGTH } from "@/components/connect-pet-sheet"
import { PetSetupSheet } from "@/components/pet-setup-sheet"

/** Shown until setup opens: never a blank page */
function Opening() {
  return (
    <div className="flex min-h-[70vh] flex-col items-center justify-center gap-phi-3 bg-background" aria-busy="true">
      <img src="/images/bitcoin-logo.png" alt="" width={56} height={56} className="h-14 w-14" />
      <span className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground/25 border-t-green-500" />
    </div>
  )
}

export default function PetCodePage() {
  const router = useRouter()
  const params = useParams<{ code: string }>()
  const { user, sessionLoaded, accountResolved, activeUserId, resetToMainAccount } = useAuth()
  const started = useRef(false)
  const code = cleanPairingCode(String(params?.code ?? ""))
  const valid = code.length === PAIRING_CODE_LENGTH
  const here = `/pet/${code}`
  // null until setup opens; then who to start on (the kid being viewed)
  const [setup, setSetup] = useState<{ forUserId?: string } | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!sessionLoaded || !user || !accountResolved || started.current) return
    started.current = true
    const viewing = activeUserId && activeUserId !== user.id ? activeUserId : null
    void (async () => {
      if (viewing) await resetToMainAccount()
      setSetup({ forUserId: viewing ?? undefined })
      setOpen(true)
      if (process.env.NODE_ENV !== "production") {
        console.debug(`[pet-setup] sheet open ${Math.round(performance.now())} ms after navigation start`)
      }
    })()
  }, [sessionLoaded, user, accountResolved, activeUserId, resetToMainAccount])

  // Where closing setup goes: loaded ahead so it's quick
  useEffect(() => {
    if (open) router.prefetch?.("/profile")
  }, [open, router])

  if (sessionLoaded && !user) {
    const auth = (path: string) => `${path}?redirect=${encodeURIComponent(here)}`
    return (
      <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-phi-5 bg-background px-4 pb-phi-6 pt-16">
        <div className="flex flex-col items-center gap-phi-3 text-center">
          <img src="/images/bitcoin-logo.png" alt="" width={72} height={72} className="h-[72px] w-[72px]" />
          <div>
            <h1 className="text-xl font-bold">Let&apos;s hatch your pet</h1>
            <p className="mt-1 text-phi-sm text-muted-foreground">
              Your kid earns bitcoin by doing jobs.
            </p>
          </div>
        </div>
        <div className="space-y-phi-2">
          <Button asChild size="xl" className="w-full text-white">
            <a href={auth("/auth/register")}>Create account</a>
          </Button>
          {/* Most families already have an account (a second one would hide their kids) */}
          <p className="text-center text-phi-base">
            Have a Ganamos account?{" "}
            <a href={auth("/auth/login")} className="font-semibold text-primary underline-offset-4 hover:underline">
              Sign in
            </a>
          </p>
        </div>
      </div>
    )
  }

  return (
    <>
      <Opening />
      {setup && (
        <PetSetupSheet
          open={open}
          onOpenChange={(o) => {
            setOpen(o)
            if (!o) router.replace("/profile")
          }}
          pairCode={valid ? code : undefined}
          forUserId={setup.forUserId}
          // The profile loads the new pet when they get there
          onPaired={() => {}}
        />
      )}
    </>
  )
}
