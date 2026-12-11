"use client"

/**
 * /connect-pet: where the pet's Wi-Fi page, the store and sign-up send people
 * to set up a pet. Signed in, setup is a sheet on the profile, so this goes
 * there (keeping ?from=pet). Signed out, it asks them to make an account (or
 * sign in) first, and comes back here after.
 */
import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { useAuth } from "@/components/auth-provider"
import { Button } from "@/components/ui/button"
import { ArrowLeft, Cat } from "lucide-react"

/** Where sign-up / sign-in send people back to (keeps ?from=pet) */
const authHref = (path: string, fromPet: boolean) =>
  `${path}?redirect=${encodeURIComponent(fromPet ? "/connect-pet?from=pet" : "/connect-pet")}`

/** Signed out: pets belong to a Ganamos account, so make one (or sign in) first */
function SignInFirst({ fromPet }: { fromPet: boolean }) {
  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-phi-5 px-4 pb-phi-6 pt-16">
      <div className="flex flex-col items-center gap-phi-3 text-center">
        <div className="flex h-[89px] w-[89px] items-center justify-center rounded-full bg-gradient-to-br from-purple-400 to-blue-500">
          <Cat size={55} color="white" strokeWidth={1.5} />
        </div>
        <div>
          <h1 className="text-xl font-bold">Pets live in a Ganamos account</h1>
          <p className="mt-1 text-phi-sm text-muted-foreground">
            Your SatoshiPet shows the sats in your Ganamos wallet. Kids earn sats by fixing things nearby, and their pet
            reacts. Make a free account, then you&apos;ll come straight back here.
          </p>
        </div>
      </div>
      <div className="space-y-phi-2">
        <Button asChild size="xl" className="w-full text-white">
          <a href={authHref("/auth/register", fromPet)}>Create account</a>
        </Button>
        <Button asChild size="xl" variant="outline" className="w-full">
          <a href={authHref("/auth/login", fromPet)}>Sign in</a>
        </Button>
      </div>
    </div>
  )
}

export default function ConnectPetPage() {
  const router = useRouter()
  const { user, sessionLoaded } = useAuth()
  const [fromPet, setFromPet] = useState(false)

  useEffect(() => {
    setFromPet(new URLSearchParams(window.location.search).get("from") === "pet")
  }, [])

  useEffect(() => {
    if (!sessionLoaded || !user) return
    const pet = new URLSearchParams(window.location.search).get("from") === "pet"
    router.replace(pet ? "/profile?sheet=pet-setup&from=pet" : "/profile?sheet=pet-setup")
  }, [sessionLoaded, user, router])

  const hasInAppHistory = () => {
    if (typeof window === "undefined" || window.history.length <= 1) return false
    try {
      return !!document.referrer && new URL(document.referrer).origin === window.location.origin
    } catch {
      return false
    }
  }

  // Waiting for the session, or on the way to the profile
  if (!sessionLoaded || user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background" aria-busy="true">
        <span className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground/25 border-t-green-500" />
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-background">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Back"
        onClick={() => (hasInAppHistory() ? router.back() : router.push("/"))}
        className="fixed top-4 left-4 z-50 bg-background/80 backdrop-blur-sm border shadow-sm"
      >
        <ArrowLeft className="h-5 w-5" />
      </Button>
      <SignInFirst fromPet={fromPet} />
    </div>
  )
}
