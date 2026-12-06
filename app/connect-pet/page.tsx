"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { useAuth } from "@/components/auth-provider"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ArrowLeft, Wifi, Bluetooth, Zap, Heart, Cat, Dog, Rabbit, Squirrel, Turtle, Package } from "lucide-react"
import { OwlIcon } from "@/components/icons/owl-icon"
import Image from "next/image"
import { toast } from "@/components/ui/toast"
import { ConnectPetSheet, PAIRING_CODE_LENGTH } from "@/components/connect-pet-sheet"
import { SATOSHI_PET_STORE_URL } from "@/lib/pet-order-constants"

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
  const { profile, activeUserId, user, isConnectedAccount, accountResolved, sessionLoaded } = useAuth()
  const [isConnecting, setIsConnecting] = useState(false)
  const [deviceCode, setDeviceCode] = useState("")
  const [selectedPet, setSelectedPet] = useState<'cat' | 'dog' | 'rabbit' | 'squirrel' | 'turtle' | 'owl'>('cat')
  const [petName, setPetName] = useState("")
  const [step, setStep] = useState<'get-started' | 'choose-pet' | 'name-pet' | 'connect-device'>('get-started')
  // Pairing happens in a sheet that first gets the pet online, then takes its code
  const [showPairSheet, setShowPairSheet] = useState(false)
  // Why the last code was refused, shown under the code field
  const [codeError, setCodeError] = useState<string | null>(null)
  // The account already has this other pet: the sheet asks before replacing it
  const [replacePetName, setReplacePetName] = useState<string | null>(null)
  // Opened from the pet's Wi-Fi page (?from=pet): it's online now, so skip the
  // intro and open the pairing sheet as soon as the pet has a name
  const [fromPet, setFromPet] = useState(false)
  const autoOpenedSheet = useRef(false)

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("from") === "pet") {
      setFromPet(true)
      setStep((s) => (s === "get-started" ? "choose-pet" : s))
    }
  }, [])

  useEffect(() => {
    if (fromPet && user && step === "connect-device" && !autoOpenedSheet.current) {
      autoOpenedSheet.current = true
      setShowPairSheet(true)
    }
  }, [fromPet, user, step])


  const handleConnect = async (replace = false) => {
    if (!deviceCode || !petName) {
      alert("Please enter a device code and pet name")
      return
    }
    // Whose pet this becomes isn't known until a restored "viewing as"
    // account is verified
    if (user && !accountResolved) {
      toast.error("One moment", { description: "Still loading your account. Please try again." })
      return
    }
    
    setIsConnecting(true)
    setCodeError(null)
    
    try {
      const response = await fetch('/api/device/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          deviceCode: deviceCode.toUpperCase(),
          petName,
          petType: selectedPet,
          targetUserId: activeUserId || user?.id || null,
          replace,
        }),
      })

      const result = await response.json()

      if (result.success) {
        setReplacePetName(null)
        toast.success("Pet Connected!", {
          description: result.message,
        })
        // Redirect to profile page to see the new pet
        router.push('/profile')
      } else if (response.status === 409 && result.code === 'HAS_PET') {
        // Each account has one pet: confirm before replacing it
        setReplacePetName(result.existingPetName || 'your current pet')
      } else if (response.status === 400 || response.status === 409) {
        // Wrong code, or a pet that's someone else's: say so under the field
        setReplacePetName(null)
        setCodeError(result.error || "That code didn't work. Check the pet's screen and try again.")
      } else {
        setReplacePetName(null)
        toast.error("Connection Failed", {
          description: result.error,
        })
      }
    } catch (error) {
      console.error('Connection error:', error)
      toast.error("Connection Error", {
        description: "Failed to connect device. Please try again.",
      })
    } finally {
      setIsConnecting(false)
    }
  }

  const getPetIcon = (petType: string, size: number = 80, color: string = "white") => {
    const iconProps = { size, color, strokeWidth: 1.5 }
    switch (petType) {
      case 'dog': return <Dog {...iconProps} />
      case 'rabbit': return <Rabbit {...iconProps} />
      case 'squirrel': return <Squirrel {...iconProps} />
      case 'turtle': return <Turtle {...iconProps} />
      case 'owl': return <OwlIcon size={size} color={color} />
      default: return <Cat {...iconProps} />
    }
  }

  const getCurrentBalance = () => {
    return profile?.balance || 0
  }

  const getAccountStatus = () => {
    if (isConnectedAccount) {
      return `Connected Account (${profile?.name || 'Unknown'})`
    }
    return `Main Account (${user?.user_metadata?.full_name || 'You'})`
  }

  const handleNext = () => {
    if (step === 'get-started') setStep('choose-pet')
    else if (step === 'choose-pet') setStep('name-pet')
    else if (step === 'name-pet') setStep('connect-device')
  }

  const handleBack = () => {
    if (step === 'choose-pet') setStep('get-started')
    else if (step === 'name-pet') setStep('choose-pet')
    else if (step === 'connect-device') setStep('name-pet')
    else if (hasInAppHistory()) router.back()
    else router.push('/profile') // Opened in a fresh tab: Back would leave the app
  }

  const hasInAppHistory = () => {
    if (typeof window === 'undefined' || window.history.length <= 1) return false
    try {
      return !!document.referrer && new URL(document.referrer).origin === window.location.origin
    } catch {
      return false
    }
  }

  const canProceed = () => {
    if (step === 'get-started') return true
    if (step === 'choose-pet') return selectedPet
    if (step === 'name-pet') return petName.trim().length > 0
    if (step === 'connect-device') return deviceCode.length === PAIRING_CODE_LENGTH
    return false
  }

  const getStepTitle = () => {
    switch (step) {
      case 'get-started': return 'Satoshi Pet'
      case 'choose-pet': return 'Choose Your Pet'
      case 'name-pet': return 'Name Your Pet'
      case 'connect-device': return 'Connect Pet'
      default: return 'Satoshi Pet'
    }
  }

  const getStepDescription = () => {
    switch (step) {
      case 'get-started': return 'Make Bitcoin physical and fun'
      case 'choose-pet': return null
      case 'name-pet': return null
      case 'connect-device': return null
      default: return ''
    }
  }

  // Wait for the session before choosing between the flow and "sign in first"
  if (!sessionLoaded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background" aria-busy="true">
        <span className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground/25 border-t-green-500" />
      </div>
    )
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-background">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Back"
          onClick={() => (hasInAppHistory() ? router.back() : router.push('/'))}
          className="fixed top-4 left-4 z-50 bg-background/80 backdrop-blur-sm border shadow-sm"
        >
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <SignInFirst fromPet={fromPet} />
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-background">
      {/* Floating Back Button */}
      <Button 
        variant="ghost" 
        size="icon" 
        onClick={handleBack}
        className="fixed top-[calc(1rem+var(--viewing-as-h))] left-4 z-50 bg-background/80 backdrop-blur-sm border shadow-sm"
      >
        <ArrowLeft className="h-5 w-5" />
      </Button>

      <div className="max-w-md mx-auto p-4 pt-16 min-h-screen flex flex-col">
        {/* Step Content */}
        <div className="flex-1 flex flex-col space-y-8">
          {step === 'get-started' && (
            <div className="space-y-8">
              {/* Hero Visual */}
              <div className="text-center space-y-4">
                <div className="relative w-32 h-32 mx-auto">
                  {/* Bitcoin Coins - Raining down into cat's circle */}
                  {/* Left coin */}
                  <div className="absolute w-6 h-6 border-2 border-white rounded-full flex items-center justify-center text-xs font-bold text-white top-0 transform -translate-x-1/2" style={{ left: '15%', animation: 'coinRain 3s ease-in-out infinite, coinFade 3s ease-in-out infinite', opacity: 0 }}>
                    ₿
                  </div>
                  
                  {/* Center coin */}
                  <div className="absolute w-6 h-6 border-2 border-white rounded-full flex items-center justify-center text-xs font-bold text-white top-0 left-1/2 transform -translate-x-1/2" style={{ animation: 'coinRain 3s ease-in-out infinite, coinFade 3s ease-in-out infinite', animationDelay: '1s, 1s', opacity: 0 }}>
                    ₿
                  </div>
                  
                  {/* Right coin */}
                  <div className="absolute w-6 h-6 border-2 border-white rounded-full flex items-center justify-center text-xs font-bold text-white top-0 transform -translate-x-1/2" style={{ left: '75%', animation: 'coinRain 3s ease-in-out infinite, coinFade 3s ease-in-out infinite', animationDelay: '2s, 2s', opacity: 0 }}>
                    ₿
                  </div>

                  {/* Main Cat Circle */}
                  <div className="relative w-32 h-32 bg-gradient-to-br from-purple-400 to-blue-500 rounded-full flex items-center justify-center overflow-hidden">
                    {/* Subtle background glow effect */}
                    <div className="absolute inset-2 bg-white/10 rounded-full animate-pulse" style={{ animationDuration: '3s' }}></div>
                    
                    {/* Animated Cat Icon */}
                    <div 
                      className="relative z-10"
                      style={{
                        animation: 'float 4s ease-in-out infinite, wiggle 6s ease-in-out infinite'
                      }}
                    >
                      <Cat size={80} color="white" strokeWidth={1.5} />
                    </div>
                  </div>
                </div>
                <div>
                  <h1 className="text-2xl font-bold">{getStepTitle()}</h1>
                  <p className="text-muted-foreground">{getStepDescription()}</p>
                </div>
              </div>

              {/* Custom CSS for animations */}
              <style jsx>{`
                @keyframes float {
                  0%, 100% { transform: translateY(0px) scale(1); }
                  25% { transform: translateY(-3px) scale(1.02); }
                  50% { transform: translateY(-6px) scale(1.05); }
                  75% { transform: translateY(-3px) scale(1.02); }
                }
                
                @keyframes wiggle {
                  0%, 100% { transform: translateX(0px) rotate(0deg); }
                  10% { transform: translateX(-5px) rotate(-3deg); }
                  20% { transform: translateX(5px) rotate(3deg); }
                  30% { transform: translateX(-3px) rotate(-1.5deg); }
                  40% { transform: translateX(3px) rotate(1.5deg); }
                  50% { transform: translateX(0px) rotate(0deg); }
                  60% { transform: translateX(-3px) rotate(-1.5deg); }
                  70% { transform: translateX(3px) rotate(1.5deg); }
                  80% { transform: translateX(-5px) rotate(-3deg); }
                  90% { transform: translateX(5px) rotate(3deg); }
                }
                
                @keyframes coinRain {
                  0% { transform: translateY(-60px); }
                  100% { transform: translateY(80px); }
                }
                
                @keyframes coinFade {
                  0% { opacity: 0; }
                  20% { opacity: 1; }
                  80% { opacity: 1; }
                  100% { opacity: 0; }
                }
                

              `}</style>

              {/* Features */}
              <div className="space-y-4">
                <div className="flex items-center space-x-3">
                  <div className="w-10 h-10 bg-green-100 rounded-full flex items-center justify-center">
                    <Heart className="h-5 w-5 text-green-600" />
                  </div>
                  <p className="text-sm text-muted-foreground">Your pet reacts when you earn or spend sats</p>
                </div>
                <div className="flex items-center space-x-3">
                  <div className="w-10 h-10 bg-blue-100 rounded-full flex items-center justify-center">
                    <Zap className="h-5 w-5 text-blue-600" />
                  </div>
                  <p className="text-sm text-muted-foreground">Kids learn Bitcoin concepts through play</p>
                </div>
                <div className="flex items-center space-x-3">
                  <div className="w-10 h-10 bg-purple-100 rounded-full flex items-center justify-center">
                    <Wifi className="h-5 w-5 text-purple-600" />
                  </div>
                  <p className="text-sm text-muted-foreground">Carry Bitcoin everywhere as a physical reminder</p>
                </div>
              </div>
            </div>
          )}

          {step !== 'get-started' && (
            <>
              {/* Header for other steps */}
              <div className="text-center space-y-2 mb-4">
                <h1 className="text-2xl font-bold">{getStepTitle()}</h1>
                {getStepDescription() && (
                  <p className="text-muted-foreground">{getStepDescription()}</p>
                )}
              </div>
            </>
          )}

          {step === 'choose-pet' && (
            <div className="space-y-6">
              {/* Pet Visual */}
              <div className="text-center">
                <div className="w-32 h-32 mx-auto bg-gradient-to-br from-purple-400 to-blue-500 rounded-full flex items-center justify-center mb-4">
                  {getPetIcon(selectedPet)}
                </div>
              </div>

              {/* Pet Selection */}
              <div className="grid grid-cols-3 gap-3">
                {(['cat', 'dog', 'rabbit', 'squirrel', 'turtle', 'owl'] as const).map((pet) => (
                  <button
                    key={pet}
                    onClick={() => setSelectedPet(pet)}
                    className={`p-5 rounded-lg border-2 transition-all flex items-center justify-center ${
                      selectedPet === pet 
                        ? 'border-purple-500 bg-purple-50 dark:bg-purple-950 text-purple-600 dark:text-purple-300' 
                        : 'border-gray-200 hover:border-gray-300 text-gray-600 dark:text-gray-300'
                    }`}
                  >
                    {getPetIcon(pet, 40, "currentColor")}
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === 'name-pet' && (
            <div className="space-y-6">
              {/* Pet Visual */}
              <div className="text-center">
                <div className="w-32 h-32 mx-auto bg-gradient-to-br from-purple-400 to-blue-500 rounded-full flex items-center justify-center mb-4">
                  {getPetIcon(selectedPet)}
                </div>
              </div>

              {/* Pet name, with Continue right under it so the keyboard never covers it */}
              <div className="space-y-phi-3">
                <Input
                  id="petNickname"
                  value={petName}
                  onChange={(e) => setPetName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && petName.trim().length > 0) {
                      setStep('connect-device')
                    }
                  }}
                  placeholder="Enter your pet's name..."
                  aria-label="Pet name"
                  className="h-12 text-left text-lg"
                  maxLength={30}
                  autoFocus
                  autoComplete="off"
                  autoCorrect="off"
                  enterKeyHint="next"
                />
                <Button
                  onClick={handleNext}
                  disabled={!canProceed()}
                  className="w-full h-12 text-lg text-white"
                >
                  Continue
                </Button>
              </div>
            </div>
          )}

          {step === 'connect-device' && (
            <div className="space-y-6">
              {/* Pet Visual */}
              <div className="text-center">
                <div className="relative mx-auto mb-4" style={{ width: '128px', height: '128px' }}>
                  {/* Sonar Rings */}
                  <div className="absolute inset-0 rounded-full border-2 border-purple-400/30 animate-ping" style={{ animationDuration: '2s' }}></div>
                  <div className="absolute inset-0 rounded-full border-2 border-purple-500/20 animate-ping" style={{ animationDuration: '2.5s', animationDelay: '0.5s' }}></div>
                  <div className="absolute inset-0 rounded-full border-2 border-blue-400/20 animate-ping" style={{ animationDuration: '3s', animationDelay: '1s' }}></div>
                  
                  {/* Main Pet Circle */}
                  <div className="w-32 h-32 bg-gradient-to-br from-purple-400 to-blue-500 rounded-full flex items-center justify-center relative z-10">
                    {getPetIcon(selectedPet)}
                  </div>
                </div>
                <p className="text-lg font-medium">{petName}</p>
                <p className="text-sm text-foreground animate-pulse">Ready to connect</p>
              </div>

              <div className="space-y-4">
                <Button
                  onClick={() => setShowPairSheet(true)}
                  className="w-full h-12 text-lg text-white"
                >
                  <Wifi className="h-5 w-5 mr-2" />
                  Pair My Pet
                </Button>
                <Button
                  variant="outline"
                  onClick={() => window.open(SATOSHI_PET_STORE_URL, '_blank', 'noopener,noreferrer')}
                  className="w-full h-12 text-lg"
                >
                  <Package className="h-5 w-5 mr-2" />
                  Order a pet
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Bottom Action Button */}
        <div className="mt-auto pb-32">
          {step === 'get-started' || step === 'choose-pet' ? (
            <Button 
              onClick={handleNext} 
              disabled={!canProceed()}
              className="w-full h-12 text-lg text-white"
            >
              {step === 'get-started' && 'Get Started'}
              {step === 'choose-pet' && 'Continue'}
            </Button>
          ) : null}
        </div>
      </div>

      <ConnectPetSheet
        open={showPairSheet}
        onOpenChange={(open) => {
          setShowPairSheet(open)
          if (!open) {
            setReplacePetName(null)
            setCodeError(null)
          }
        }}
        petName={petName}
        petIcon={getPetIcon(selectedPet, 55)}
        code={deviceCode}
        onCodeChange={(c) => {
          setDeviceCode(c)
          setCodeError(null)
        }}
        onConnect={() => handleConnect()}
        isConnecting={isConnecting}
        codeError={codeError}
        replacePetName={replacePetName}
        onConfirmReplace={() => handleConnect(true)}
        onCancelReplace={() => setReplacePetName(null)}
      />
    </div>
  )
}
