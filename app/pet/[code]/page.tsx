"use client"

/**
 * /pet/<CODE>: where the QR code on an unpaired pet's screen goes (once the
 * pet is online). Signed in, it opens pet setup on the profile with the code
 * already filled in, so nobody types it. Signed out, it asks them to sign in
 * (or make an account) first and comes back here after.
 *
 * A parent "viewing as" one of their kids is switched back to themselves
 * first: setting up a pet is the parent's flow ("Who's this pet for?"), and
 * the kid they were viewing starts picked.
 *
 * The code is only a pairing code: pairing still needs the pet to have
 * checked in within the last minute or two (app/api/device/register).
 */
import { useEffect, useRef } from "react"
import { useParams, useRouter } from "next/navigation"
import { useAuth } from "@/components/auth-provider"
import { Button } from "@/components/ui/button"
import { cleanPairingCode, PAIRING_CODE_LENGTH } from "@/components/connect-pet-sheet"

export default function PetCodePage() {
  const router = useRouter()
  const params = useParams<{ code: string }>()
  const { user, sessionLoaded, accountResolved, activeUserId, resetToMainAccount } = useAuth()
  const started = useRef(false)
  const code = cleanPairingCode(String(params?.code ?? ""))
  const valid = code.length === PAIRING_CODE_LENGTH
  const here = `/pet/${code}`

  useEffect(() => {
    if (!sessionLoaded || !user || !accountResolved || started.current) return
    started.current = true
    const viewing = activeUserId && activeUserId !== user.id ? activeUserId : null
    void (async () => {
      // Tell the pet setup has started: it swaps its QR code for the egg.
      // Not waited on for long; setup opens either way.
      if (valid) {
        await Promise.race([
          fetch("/api/device/scanned", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code }),
          }).catch(() => null),
          new Promise((r) => setTimeout(r, 1500)),
        ])
      }
      if (viewing) await resetToMainAccount()
      const params = new URLSearchParams({ sheet: "pet-setup" })
      if (valid) params.set("code", code)
      if (viewing) params.set("for", viewing)
      router.replace(`/profile?${params.toString()}`)
    })()
  }, [sessionLoaded, user, accountResolved, activeUserId, resetToMainAccount, router, valid, code])

  if (!sessionLoaded || user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background" aria-busy="true">
        <span className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground/25 border-t-green-500" />
      </div>
    )
  }

  const auth = (path: string) => `${path}?redirect=${encodeURIComponent(here)}`
  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-phi-5 bg-background px-4 pb-phi-6 pt-16">
      <div className="flex flex-col items-center gap-phi-3 text-center">
        <img src="/images/bitcoin-logo.png" alt="" width={72} height={72} className="h-[72px] w-[72px]" />
        <div>
          <h1 className="text-xl font-bold">Let&apos;s hatch your pet</h1>
          <p className="mt-1 text-phi-sm text-muted-foreground">
            Sign in to Ganamos, or make a free account. Your kid earns bitcoin by doing jobs you post, and their pet
            lights up when they do. You&apos;ll come straight back here.
          </p>
        </div>
      </div>
      <div className="space-y-phi-2">
        {/* Sign in first: most families already have an account, and a second one would hide their kids */}
        <Button asChild size="xl" className="w-full text-white">
          <a href={auth("/auth/login")}>Sign in</a>
        </Button>
        <Button asChild size="xl" variant="outline" className="w-full">
          <a href={auth("/auth/register")}>Create account</a>
        </Button>
        <p className="text-center text-phi-sm text-muted-foreground">
          Already use the Ganamos app? Sign in here with the same account.
        </p>
      </div>
    </div>
  )
}
