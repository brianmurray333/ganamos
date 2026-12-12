"use client"

import { useState, useEffect, useCallback, useRef } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Card, CardContent } from "@/components/ui/card"
import { 
  Cat, Zap, Wifi, ArrowRight, 
  ChevronDown, Loader2, CheckCircle2, Bitcoin,
  Smartphone, Link2, Github, Wrench, Cpu,
  Download, ExternalLink, ShoppingCart, Printer, GitPullRequest,
  BatteryCharging, Volume2, CircleDot, Cable
} from "lucide-react"
import { toast } from "@/components/ui/toast"
import { SatoshiPetLanding } from "./landing"
import { 
  createPetOrder, 
  calculateShippingCost,
} from "@/app/actions/pet-order-actions"
import {
  PET_DEVICE_LIST_PRICE_SATS,
  PET_DEVICE_PREORDER_PRICE_SATS,
  PET_PREORDER_ACTIVE,
  PREORDER_SHIP_ESTIMATE,
  SUPPORT_EMAIL,
  GANAMOS_CONNECT_PET_URL,
  GANAMOS_SIGNUP_FOR_PET_URL,
  currentPetDevicePriceSats,
  preorderShipEstimateText,
} from "@/lib/pet-order-constants"
import {
  PET_ORDER_FIELD_LIMITS,
  US_ZIP_REGEX,
  validatePetOrderShipping,
  type PetOrderField,
} from "@/lib/pet-order-validation"

// Format sats with k for thousands (e.g. 40000 -> "40k")
const formatSatsK = (sats: number): string => {
  if (sats >= 1000) {
    return `${Math.round(sats / 1000)}k`
  }
  return sats.toLocaleString()
}

// US States for dropdown
const US_STATES = [
  { code: 'AL', name: 'Alabama' }, { code: 'AK', name: 'Alaska' }, { code: 'AZ', name: 'Arizona' },
  { code: 'AR', name: 'Arkansas' }, { code: 'CA', name: 'California' }, { code: 'CO', name: 'Colorado' },
  { code: 'CT', name: 'Connecticut' }, { code: 'DE', name: 'Delaware' }, { code: 'DC', name: 'District of Columbia' },
  { code: 'FL', name: 'Florida' }, { code: 'GA', name: 'Georgia' }, { code: 'HI', name: 'Hawaii' },
  { code: 'ID', name: 'Idaho' }, { code: 'IL', name: 'Illinois' }, { code: 'IN', name: 'Indiana' },
  { code: 'IA', name: 'Iowa' }, { code: 'KS', name: 'Kansas' }, { code: 'KY', name: 'Kentucky' },
  { code: 'LA', name: 'Louisiana' }, { code: 'ME', name: 'Maine' }, { code: 'MD', name: 'Maryland' },
  { code: 'MA', name: 'Massachusetts' }, { code: 'MI', name: 'Michigan' }, { code: 'MN', name: 'Minnesota' },
  { code: 'MS', name: 'Mississippi' }, { code: 'MO', name: 'Missouri' }, { code: 'MT', name: 'Montana' },
  { code: 'NE', name: 'Nebraska' }, { code: 'NV', name: 'Nevada' }, { code: 'NH', name: 'New Hampshire' },
  { code: 'NJ', name: 'New Jersey' }, { code: 'NM', name: 'New Mexico' }, { code: 'NY', name: 'New York' },
  { code: 'NC', name: 'North Carolina' }, { code: 'ND', name: 'North Dakota' }, { code: 'OH', name: 'Ohio' },
  { code: 'OK', name: 'Oklahoma' }, { code: 'OR', name: 'Oregon' }, { code: 'PA', name: 'Pennsylvania' },
  { code: 'RI', name: 'Rhode Island' }, { code: 'SC', name: 'South Carolina' }, { code: 'SD', name: 'South Dakota' },
  { code: 'TN', name: 'Tennessee' }, { code: 'TX', name: 'Texas' }, { code: 'UT', name: 'Utah' },
  { code: 'VT', name: 'Vermont' }, { code: 'VA', name: 'Virginia' }, { code: 'WA', name: 'Washington' },
  { code: 'WV', name: 'West Virginia' }, { code: 'WI', name: 'Wisconsin' }, { code: 'WY', name: 'Wyoming' },
]

type CheckoutStep = 'landing' | 'shipping'

type FieldErrors = Partial<Record<PetOrderField, string>>

// Device price for a new order (pre-order pricing is decided on the server by
// the same constant; the client never sends it)
const DEVICE_PRICE_SATS = currentPetDevicePriceSats()

const PREORDER_SHIP_ESTIMATE_SENTENCE = PREORDER_SHIP_ESTIMATE
  ? `Estimated ship: ${PREORDER_SHIP_ESTIMATE}.`
  : "We'll email you a ship date before it ships."

export default function SatoshiPetPage() {
  const router = useRouter()
  const [step, setStep] = useState<CheckoutStep>('landing')
  const [bitcoinPrice, setBitcoinPrice] = useState<number | null>(null)
  const [isLoadingPrice, setIsLoadingPrice] = useState(true)
  const setupRef = useRef<HTMLDivElement>(null)

  // Checkout starts at the top of the page, not wherever the landing page was scrolled to
  useEffect(() => {
    if (step === 'shipping') window.scrollTo({ top: 0 })
  }, [step])

  
  // Form state
  const [email, setEmail] = useState("")
  const [fullName, setFullName] = useState("")
  const [addressLine1, setAddressLine1] = useState("")
  const [addressLine2, setAddressLine2] = useState("")
  const [city, setCity] = useState("")
  const [state, setState] = useState("")
  const [postalCode, setPostalCode] = useState("")
  const [touched, setTouched] = useState<Partial<Record<PetOrderField, boolean>>>({})
  const [serverErrors, setServerErrors] = useState<FieldErrors>({})
  
  // Order state
  const [isCalculatingShipping, setIsCalculatingShipping] = useState(false)
  const [shippingSats, setShippingSats] = useState<number | null>(null)
  const [estimatedDays, setEstimatedDays] = useState<string | null>(null)
  const [isCreatingOrder, setIsCreatingOrder] = useState(false)

  // Fetch Bitcoin price
  useEffect(() => {
    const fetchPrice = async () => {
      try {
        const response = await fetch("/api/bitcoin-price")
        if (response.ok) {
          const data = await response.json()
          if (data.price && typeof data.price === "number") {
            setBitcoinPrice(data.price)
          }
        }
      } catch (error) {
        console.warn("Failed to fetch Bitcoin price:", error)
      } finally {
        setIsLoadingPrice(false)
      }
    }
    fetchPrice()
    
    // Refresh price every 5 minutes
    const interval = setInterval(fetchPrice, 5 * 60 * 1000)
    return () => clearInterval(interval)
  }, [])

  // Convert sats to USD
  const satsToUsd = useCallback((sats: number): string | null => {
    if (!bitcoinPrice) return null
    const usd = (sats / 100000000) * bitcoinPrice
    return usd.toFixed(2)
  }, [bitcoinPrice])

  // Calculate shipping once the state and a valid ZIP are entered
  useEffect(() => {
    if (!state || !US_ZIP_REGEX.test(postalCode.trim())) {
      setShippingSats(null)
      setEstimatedDays(null)
      return
    }
    let cancelled = false
    const calcShipping = async () => {
      setIsCalculatingShipping(true)
      try {
        const result = await calculateShippingCost(state, postalCode.trim())
        if (cancelled) return
        if (result.success) {
          setShippingSats(result.shippingSats!)
          setEstimatedDays(result.estimatedDays!)
        } else {
          setShippingSats(null)
          setEstimatedDays(null)
        }
      } catch (error) {
        console.error("Error calculating shipping:", error)
      } finally {
        if (!cancelled) setIsCalculatingShipping(false)
      }
    }
    calcShipping()
    return () => { cancelled = true }
  }, [state, postalCode])

  // In-page section links: real anchors, smooth-scrolled (back to the landing view first if needed)
  const goToSection = (e: React.MouseEvent, id: string) => {
    e.preventDefault()
    const scroll = () => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' })
    if (step !== 'landing') {
      setStep('landing')
      setTimeout(scroll, 50)
    } else {
      scroll()
    }
  }

  // Same validation rules as the server (lib/pet-order-validation.ts)
  const validation = validatePetOrderShipping({ email, fullName, addressLine1, addressLine2, city, state, postalCode })
  const clientErrors: FieldErrors = validation.ok ? {} : validation.errors
  const fieldError = (field: PetOrderField): string | undefined =>
    serverErrors[field] || (touched[field] ? clientErrors[field] : undefined)
  const markTouched = (field: PetOrderField) => setTouched(t => ({ ...t, [field]: true }))
  const fieldProps = (field: PetOrderField) => {
    const err = fieldError(field)
    return {
      onBlur: () => markTouched(field),
      'aria-invalid': err ? true : undefined,
      'aria-describedby': err ? `${field}-error` : undefined,
    }
  }
  const renderFieldError = (field: PetOrderField) => {
    const err = fieldError(field)
    return err ? <p id={`${field}-error`} className="mt-1 text-xs text-red-400">{err}</p> : null
  }

  // A server-reported field error goes away once the buyer edits the form
  useEffect(() => {
    setServerErrors({})
  }, [email, fullName, addressLine1, addressLine2, city, state, postalCode])

  // Check if form is valid
  const isFormValid = validation.ok && shippingSats !== null

  // Create order, then continue on the order page (invoice + payment status there,
  // so a refresh or reopened link resumes checkout)
  const handleCreateOrder = async () => {
    if (!validation.ok) {
      setTouched({ email: true, fullName: true, addressLine1: true, addressLine2: true, city: true, state: true, postalCode: true })
      return
    }
    if (!isFormValid) return
    
    setIsCreatingOrder(true)
    try {
      const result = await createPetOrder(validation.value.addressLine2 === null
        ? { ...validation.value, addressLine2: undefined }
        : { ...validation.value, addressLine2: validation.value.addressLine2 })

      if (result.success && result.orderNumber && result.accessToken) {
        router.push(`/satoshi-pet/order/${encodeURIComponent(result.orderNumber)}?t=${encodeURIComponent(result.accessToken)}`)
        return // keep the button disabled while navigating
      }
      setServerErrors((result.fieldErrors || {}) as FieldErrors)
      toast.error("Order Failed", { description: result.error })
    } catch (error) {
      toast.error("Order Failed", { description: "An unexpected error occurred" })
    }
    setIsCreatingOrder(false)
  }


  const faqs: { q: string; a: string }[] = [
    {
      q: "What's in the box?",
      a: "A SatoshiPet device in its case, with a rechargeable battery and USB-C charging.",
    },
    {
      q: "How do pre-orders work?",
      a: `You pay now in sats over Lightning and we ship when devices are ready. ${PREORDER_SHIP_ESTIMATE_SENTENCE} You'll get a shipping confirmation with tracking when it's on its way.`,
    },
    {
      q: "Can I get a refund?",
      a: `Changed your mind before it ships? Email ${SUPPORT_EMAIL} for a refund in sats.`,
    },
    {
      q: "Where do you ship?",
      a: "We currently ship within the United States only (including Alaska and Hawaii).",
    },
    {
      q: "How do I get help?",
      a: `Email ${SUPPORT_EMAIL} and include your order number.`,
    },
  ]

  if (step === 'landing') {
    const savePct = ((1 - PET_DEVICE_PREORDER_PRICE_SATS / PET_DEVICE_LIST_PRICE_SATS) * 100).toFixed(0)
    return (
      <SatoshiPetLanding
        onOrder={() => setStep('shipping')}
        orderWord={PET_PREORDER_ACTIVE ? "Pre-order" : "Order"}
        price={formatSatsK(DEVICE_PRICE_SATS)}
        listPrice={formatSatsK(PET_DEVICE_LIST_PRICE_SATS)}
        savePct={savePct}
        preorder={PET_PREORDER_ACTIVE}
        usd={satsToUsd(DEVICE_PRICE_SATS)}
        faqs={faqs}
        firmwareHref="https://github.com/brianmurray333/satoshipet-firmware/archive/refs/heads/main.zip"
        stlHref="https://github.com/brianmurray333/satoshipet-firmware/raw/main/hardware/3d-models/case-v1.stl"
        signupHref={GANAMOS_SIGNUP_FOR_PET_URL}
        connectHref={GANAMOS_CONNECT_PET_URL}
        leaderboardHref="/leaderboard"
      />
    )
  }

  return (
    <div className="relative isolate min-h-screen text-white">
      {/* Starfield behind the whole page (same galaxy as the link preview) */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 -z-20 bg-[#05060b] bg-cover bg-center"
        style={{ backgroundImage: "url(/satoshi-pet/space.jpg)" }}
      />
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 bg-[#05060b]/55" />

      <style jsx global>{`
        @keyframes sp-rise {
          from { opacity: 0; transform: translateY(14px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .sp-rise { animation: sp-rise 0.9s cubic-bezier(0.2, 0.7, 0.2, 1) both; }
        .sp-glow-text { text-shadow: 0 0 28px rgba(247, 147, 26, 0.55); }
        @media (prefers-reduced-motion: reduce) {
          .sp-rise { animation: none; }
        }
      `}</style>

      {/* Header (checkout steps; the landing page has its own) */}
      <header className="fixed top-[var(--viewing-as-h)] left-0 right-0 z-50 bg-[#05060b]/85 backdrop-blur-md border-b border-white/10">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between">
          <a href="/" className="flex items-center gap-2 shrink-0">
            <img src="/satoshi-pet-favicon.svg" alt="" width={32} height={32} className="h-8 w-8 drop-shadow-[0_0_10px_rgba(139,92,246,0.55)]" />
            <span className="font-bold text-lg tracking-tight hidden md:inline">Satoshi Pet</span>
          </a>
          <nav className="flex items-center gap-0.5 sm:gap-3" aria-label="Main">
            <a
              href="#setup"
              onClick={(e) => goToSection(e, 'setup')}
              className="px-2 py-1.5 rounded-md text-sm text-white/70 hover:text-white hover:bg-white/10"
            >
              Setup
            </a>
            <Link
              href="/leaderboard"
              className="px-2 py-1.5 rounded-md text-sm text-white/70 hover:text-white hover:bg-white/10"
            >
              Leaderboard
            </Link>
            <a
              href="#diy"
              onClick={(e) => goToSection(e, 'diy')}
              aria-label="Open source"
              className="px-2 py-1.5 rounded-md text-sm text-white/70 hover:text-white hover:bg-white/10 flex items-center"
            >
              <Github className="h-4 w-4 sm:mr-1.5" aria-hidden="true" />
              <span className="hidden sm:inline">Open source</span>
            </a>
            <Button asChild size="sm" variant="outline" className="ml-1 gap-1.5 border-white/25 bg-white/5 text-white hover:bg-white/15 hover:text-white">
              <a href={GANAMOS_CONNECT_PET_URL}>
                <Cat className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
                Connect Pet
              </a>
            </Button>
          </nav>
        </div>
      </header>

      <main>

        {/* Shipping Form Step */}
        {step === 'shipping' && (
          <section className="min-h-screen pt-24 pb-8 sm:pt-32 sm:pb-16">
            <div className="max-w-lg mx-auto px-4">
              <button 
                type="button"
                onClick={() => setStep('landing')}
                className="flex items-center text-gray-400 hover:text-white mb-6"
              >
                <ChevronDown className="h-4 w-4 rotate-90 mr-1" aria-hidden="true" />
                Back
              </button>

              <Card className="shadow-xl bg-[#0b0c12]/90 border-white/10 backdrop-blur-md">
                <CardContent className="p-6 sm:p-8 text-white">
                  {/* Product Summary */}
                  <div className="flex items-center gap-4 pb-6 border-b border-gray-700 mb-6">
                    <img src="/satoshi-pet/hero-mobile.jpg" alt="" width={64} height={64} className="w-16 h-16 rounded-2xl object-cover object-[50%_45%] ring-1 ring-white/10 shrink-0" />
                    <div>
                      <h2 className="font-bold text-lg">Satoshi Pet</h2>
                      <p className="text-sm text-gray-400">{PET_PREORDER_ACTIVE ? "Pre-Order" : "Order"}</p>
                    </div>
                    <div className="ml-auto text-right">
                      <p className="font-bold">{formatSatsK(DEVICE_PRICE_SATS)} sats</p>
                      {bitcoinPrice && (
                        <p className="text-sm text-gray-400">≈ ${satsToUsd(DEVICE_PRICE_SATS)}</p>
                      )}
                    </div>
                  </div>

                  <h3 className="font-semibold mb-4">Shipping Information</h3>
                  
                  <form
                    className="space-y-4"
                    noValidate
                    onSubmit={(e) => { e.preventDefault(); handleCreateOrder() }}
                  >
                    <div>
                      <Label htmlFor="email" className="text-gray-300">Email <span aria-hidden="true">*</span></Label>
                      <Input
                        id="email"
                        name="email"
                        type="email"
                        autoComplete="email"
                        inputMode="email"
                        required
                        aria-required="true"
                        maxLength={PET_ORDER_FIELD_LIMITS.email}
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        {...fieldProps('email')}
                        placeholder="you@example.com"
                        className="mt-1 bg-gray-700 border-gray-600 text-white placeholder:text-gray-400"
                      />
                      {renderFieldError('email')}
                      <p className="mt-1 text-xs text-gray-400">We'll send your order confirmation and shipping updates here.</p>
                    </div>

                    <div>
                      <Label htmlFor="fullName" className="text-gray-300">Full Name <span aria-hidden="true">*</span></Label>
                      <Input
                        id="fullName"
                        name="name"
                        autoComplete="name"
                        required
                        aria-required="true"
                        maxLength={PET_ORDER_FIELD_LIMITS.fullName}
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        {...fieldProps('fullName')}
                        placeholder="John Doe"
                        className="mt-1 bg-gray-700 border-gray-600 text-white placeholder:text-gray-400"
                      />
                      {renderFieldError('fullName')}
                    </div>

                    <div>
                      <Label htmlFor="addressLine1" className="text-gray-300">Address <span aria-hidden="true">*</span></Label>
                      <Input
                        id="addressLine1"
                        name="address-line1"
                        autoComplete="address-line1"
                        required
                        aria-required="true"
                        maxLength={PET_ORDER_FIELD_LIMITS.addressLine1}
                        value={addressLine1}
                        onChange={(e) => setAddressLine1(e.target.value)}
                        {...fieldProps('addressLine1')}
                        placeholder="123 Main St"
                        className="mt-1 bg-gray-700 border-gray-600 text-white placeholder:text-gray-400"
                      />
                      {renderFieldError('addressLine1')}
                    </div>

                    <div>
                      <Label htmlFor="addressLine2" className="text-gray-300">Apartment, suite, etc. (optional)</Label>
                      <Input
                        id="addressLine2"
                        name="address-line2"
                        autoComplete="address-line2"
                        maxLength={PET_ORDER_FIELD_LIMITS.addressLine2}
                        value={addressLine2}
                        onChange={(e) => setAddressLine2(e.target.value)}
                        {...fieldProps('addressLine2')}
                        placeholder="Apt 4B"
                        className="mt-1 bg-gray-700 border-gray-600 text-white placeholder:text-gray-400"
                      />
                      {renderFieldError('addressLine2')}
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <Label htmlFor="city" className="text-gray-300">City <span aria-hidden="true">*</span></Label>
                        <Input
                          id="city"
                          name="address-level2"
                          autoComplete="address-level2"
                          required
                          aria-required="true"
                          maxLength={PET_ORDER_FIELD_LIMITS.city}
                          value={city}
                          onChange={(e) => setCity(e.target.value)}
                          {...fieldProps('city')}
                          placeholder="San Francisco"
                          className="mt-1 bg-gray-700 border-gray-600 text-white placeholder:text-gray-400"
                        />
                        {renderFieldError('city')}
                      </div>
                      <div>
                        <Label htmlFor="state" className="text-gray-300">State <span aria-hidden="true">*</span></Label>
                        <select
                          id="state"
                          name="address-level1"
                          autoComplete="address-level1"
                          required
                          aria-required="true"
                          value={state}
                          onChange={(e) => setState(e.target.value)}
                          {...fieldProps('state')}
                          className="mt-1 w-full h-10 px-3 rounded-md border border-gray-600 bg-gray-700 text-white text-sm"
                        >
                          <option value="">Select state</option>
                          {US_STATES.map((s) => (
                            <option key={s.code} value={s.code}>{s.name}</option>
                          ))}
                        </select>
                        {renderFieldError('state')}
                      </div>
                    </div>

                    <div>
                      <Label htmlFor="postalCode" className="text-gray-300">ZIP Code <span aria-hidden="true">*</span></Label>
                      <Input
                        id="postalCode"
                        name="postal-code"
                        autoComplete="postal-code"
                        inputMode="numeric"
                        required
                        aria-required="true"
                        pattern="\d{5}(-\d{4})?"
                        value={postalCode}
                        onChange={(e) => setPostalCode(e.target.value)}
                        {...fieldProps('postalCode')}
                        placeholder="94102"
                        className="mt-1 bg-gray-700 border-gray-600 text-white placeholder:text-gray-400"
                        maxLength={PET_ORDER_FIELD_LIMITS.postalCode}
                      />
                      {renderFieldError('postalCode')}
                    </div>

                    {/* Order Summary */}
                    <div className="mt-8 pt-6 border-t border-gray-700 space-y-3">
                      <div className="flex justify-between text-sm text-gray-300">
                        <span>Satoshi Pet{PET_PREORDER_ACTIVE ? " (Pre-Order)" : ""}</span>
                        <span>{DEVICE_PRICE_SATS.toLocaleString()} sats</span>
                      </div>
                      {PET_PREORDER_ACTIVE && (
                        <p className="text-xs text-gray-400">{preorderShipEstimateText()}</p>
                      )}
                      <div className="flex justify-between text-sm text-gray-300">
                        <span>Shipping (US)</span>
                        {isCalculatingShipping ? (
                          <span className="flex items-center text-gray-400">
                            <Loader2 className="h-3 w-3 animate-spin mr-1" aria-hidden="true" />
                            Calculating...
                          </span>
                        ) : shippingSats !== null ? (
                          <span>{shippingSats.toLocaleString()} sats</span>
                        ) : (
                          <span className="text-gray-400">Enter address</span>
                        )}
                      </div>
                      {estimatedDays && (
                        <p className="text-xs text-gray-400">Transit time after shipping: {estimatedDays}</p>
                      )}
                      <div className="flex justify-between font-bold text-lg pt-3 border-t border-gray-700">
                        <span>Total</span>
                        <div className="text-right">
                          <span>
                            {shippingSats !== null 
                              ? (DEVICE_PRICE_SATS + shippingSats).toLocaleString() 
                              : DEVICE_PRICE_SATS.toLocaleString()
                            } sats
                          </span>
                          {bitcoinPrice && shippingSats !== null && (
                            <p className="text-sm font-normal text-gray-400">
                              ≈ ${satsToUsd(DEVICE_PRICE_SATS + shippingSats)}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>

                    <Button
                      type="submit"
                      className="w-full h-12 mt-6 font-semibold bg-[#F7931A] text-[#1d1100] hover:bg-[#ffa94d]"
                      disabled={!isFormValid || isCreatingOrder}
                    >
                      {isCreatingOrder ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin mr-2" aria-hidden="true" />
                          Creating Order...
                        </>
                      ) : (
                        <>
                          Continue to Payment
                          <ArrowRight className="ml-2 h-4 w-4" aria-hidden="true" />
                        </>
                      )}
                    </Button>
                  </form>

                  <p className="text-xs text-center text-gray-400 mt-4">
                    You'll pay with Bitcoin Lightning on the next step.
                    {" "}See our <a href="https://www.ganamos.earth/privacy" className="underline hover:text-gray-300">Privacy Policy</a>
                    {" "}and <a href="https://www.ganamos.earth/terms" className="underline hover:text-gray-300">Terms</a>.
                  </p>
                </CardContent>
              </Card>
            </div>
          </section>
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-white/10 text-white/55 py-10">
        <div className="max-w-6xl mx-auto px-4 text-center">
          <div className="flex items-center justify-center gap-2 mb-4">
            <img src="/satoshi-pet-favicon.svg" alt="" width={24} height={24} className="h-6 w-6" />
            <span className="font-semibold text-white">Satoshi Pet</span>
          </div>
          <p className="text-sm mb-4">
            A product by <a href="https://ganamos.earth" className="text-white hover:underline">Ganamos</a>
          </p>
          <nav aria-label="Footer" className="flex flex-wrap justify-center gap-x-4 gap-y-2 text-sm mb-4">
            <a href="#faq" onClick={(e) => goToSection(e, 'faq')} className="hover:text-white hover:underline">FAQ</a>
            <a href="https://www.ganamos.earth/privacy" className="hover:text-white hover:underline">Privacy</a>
            <a href="https://www.ganamos.earth/terms" className="hover:text-white hover:underline">Terms</a>
            <a href={`mailto:${SUPPORT_EMAIL}`} className="hover:text-white hover:underline">{SUPPORT_EMAIL}</a>
          </nav>
          <p className="text-xs">
            © {new Date().getFullYear()} Satoshi Pet. All rights reserved.
          </p>
        </div>
      </footer>
    </div>
  )
}
