"use client"

/**
 * The satoshipet.com store: the landing page and the checkout form. Rendered
 * at "/" and, with `referral`, at satoshipet.com/<username> (a friend's
 * referral link: the Holo foil banner and the friend price). The server
 * decides the real price when the order is created (createPetOrder, or
 * createPetCardCheckout for card); the prices here are for display.
 *
 * Paying by card (Stripe Checkout) is offered only when the server says it is
 * enabled (`cardCheckout`, from lib/stripe.ts); bitcoin stays the default and
 * the headline price.
 */
import { useState, useEffect, useRef, type ReactNode } from "react"
import { RETURNS_POLICY_HREF, STORE_POLICY_LINKS } from "@/lib/store-policies"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ArrowLeft, ArrowRight, Loader2 } from "lucide-react"
import { toast } from "@/components/ui/toast"
import { SatoshiPetLanding } from "./landing"
import { ReferralBanner } from "./referral-banner"
import {
  createPetOrder,
  createPetCardCheckout,
  calculateShippingCost,
} from "@/app/actions/pet-order-actions"
import { getCookieReferral } from "@/app/actions/referral-actions"
import {
  PET_LIST_PRICE_USD_CENTS,
  BITCOIN_PRICE_USD_CENTS,
  BITCOIN_DISCOUNT_USD_CENTS,
  REFERRAL_DISCOUNT_USD_CENTS,
  REFERRAL_REWARD_USD_CENTS,
  SHIPPING_US_USD_CENTS,
  SHIPPING_AK_HI_USD_CENTS,
  formatUsdCents,
  petCardDevicePriceUsdCents,
  SUPPORT_EMAIL,
  GANAMOS_CONNECT_PET_URL,
  GANAMOS_SIGNUP_FOR_PET_URL,
} from "@/lib/pet-order-constants"
import type { PublicReferral } from "@/lib/referral-types"
import { petBitcoinPriceSats, shippingRoundSats } from "@/lib/pet-pricing"
import {
  PET_ORDER_FIELD_LIMITS,
  US_ZIP_REGEX,
  validatePetOrderShipping,
  type PetOrderField,
} from "@/lib/pet-order-validation"
import { US_STATES, stateTypeAhead } from "@/lib/us-states"

type CheckoutStep = 'landing' | 'shipping'
type PayMethod = 'bitcoin' | 'card'

/** Whether card checkout is offered (decided on the server: lib/stripe.ts) */
export interface CardCheckoutOptions {
  enabled: boolean
  /** Stripe Tax is on: sales tax may be added on the card checkout page */
  taxEnabled: boolean
}

type FieldErrors = Partial<Record<PetOrderField, string>>

// The referral cookie (lib/referrals.ts REFERRAL_COOKIE): the friend's
// username, so the friend price survives moving around the site. The server
// checks it again when the order is created.
const REFERRAL_COOKIE = "sp_ref"
const REFERRAL_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 3600

/** The State select's down chevron (#6B6680), as a CSS background */
const SELECT_CHEVRON =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%236B6680' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")"

export function SatoshiPetStore({
  referral: referralProp = null,
  cardCheckout = { enabled: false, taxEnabled: false },
}: {
  referral?: PublicReferral | null
  cardCheckout?: CardCheckoutOptions
}) {
  const router = useRouter()
  const cardEnabled = cardCheckout.enabled
  const [referral, setReferral] = useState<PublicReferral | null>(referralProp)

  // A referral link: remember it. The plain homepage: pick up a remembered one.
  useEffect(() => {
    if (referralProp) {
      const secure = location.protocol === "https:" ? "; Secure" : ""
      document.cookie = `${REFERRAL_COOKIE}=${encodeURIComponent(referralProp.username)}; Max-Age=${REFERRAL_COOKIE_MAX_AGE_SECONDS}; Path=/; SameSite=Lax${secure}`
      return
    }
    if (!document.cookie.split("; ").some((c) => c.startsWith(`${REFERRAL_COOKIE}=`))) return
    let cancelled = false
    getCookieReferral()
      .then((r) => { if (!cancelled && r) setReferral(r) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [referralProp])

  // Display prices (the server decides the real one when the order is
  // created): the bitcoin price in dollars, less the friend discount
  const discountUsdCents = referral?.discountUsdCents ?? 0
  const DEVICE_PRICE_USD_CENTS = BITCOIN_PRICE_USD_CENTS - discountUsdCents
  // By card: the list price, less the same friend discount
  const CARD_DEVICE_PRICE_USD_CENTS = petCardDevicePriceUsdCents(discountUsdCents > 0)
  const [payMethod, setPayMethod] = useState<PayMethod>('bitcoin')
  const payingByCard = cardEnabled && payMethod === 'card'
  const devicePriceForMethod = payingByCard ? CARD_DEVICE_PRICE_USD_CENTS : DEVICE_PRICE_USD_CENTS

  // Back from Stripe's checkout page without paying
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("checkout") !== "cancelled") return
    toast("Card payment cancelled", { description: "You weren't charged. You can try again or pay with bitcoin." })
    window.history.replaceState(null, "", window.location.pathname)
  }, [])
  const [step, setStep] = useState<CheckoutStep>('landing')
  const [bitcoinPrice, setBitcoinPrice] = useState<number | null>(null)
  const [isLoadingPrice, setIsLoadingPrice] = useState(true)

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
  const stateSearch = useRef({ text: "", at: 0 })
  
  // Order state
  const [isCalculatingShipping, setIsCalculatingShipping] = useState(false)
  const [shippingUsdCents, setShippingUsdCents] = useState<number | null>(null)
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

  // The bitcoin prices in round sats at the live rate, as the order will be
  // charged (lib/pet-pricing.ts; the server prices the order itself). Null
  // while the rate is unknown: the dollars are shown instead.
  const fmtSats = (n: number) => n.toLocaleString("en-US")
  const deviceSats = petBitcoinPriceSats(discountUsdCents > 0, bitcoinPrice)
  const regularSats = petBitcoinPriceSats(false, bitcoinPrice)
  const shippingSats = shippingUsdCents !== null ? shippingRoundSats(shippingUsdCents, bitcoinPrice) : null
  const friendDiscountSats = deviceSats !== null && regularSats !== null && discountUsdCents > 0 ? regularSats - deviceSats : null

  // Calculate shipping once the state and a valid ZIP are entered
  useEffect(() => {
    if (!state || !US_ZIP_REGEX.test(postalCode.trim())) {
      setShippingUsdCents(null)
      return
    }
    let cancelled = false
    const calcShipping = async () => {
      setIsCalculatingShipping(true)
      try {
        const result = await calculateShippingCost(state, postalCode.trim())
        if (cancelled) return
        if (result.success) {
          setShippingUsdCents(result.shippingUsdCents!)
        } else {
          setShippingUsdCents(null)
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
  // A field's error shows only once the buyer has left the field (or tried to
  // submit), never while they're still typing. Once a shown error is fixed it
  // goes away at once, and the field is quiet again until the next blur.
  const fieldError = (field: PetOrderField): string | undefined =>
    serverErrors[field] || (touched[field] ? clientErrors[field] : undefined)
  const markTouched = (field: PetOrderField) => setTouched(t => ({ ...t, [field]: true }))
  const clientErrorKey = (Object.keys(clientErrors) as PetOrderField[]).sort().join(",")
  useEffect(() => {
    setTouched(t => {
      const fixed = (Object.keys(t) as PetOrderField[]).filter(f => t[f] && !clientErrors[f])
      if (fixed.length === 0) return t
      const next = { ...t }
      for (const f of fixed) delete next[f]
      return next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientErrorKey, touched])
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
    return err ? <p id={`${field}-error`} className="mt-1.5 text-sm font-bold text-[#e11d48]">{err}</p> : null
  }

  // A server-reported field error goes away once the buyer edits the form
  useEffect(() => {
    setServerErrors({})
  }, [email, fullName, addressLine1, addressLine2, city, state, postalCode])

  // Check if form is valid
  const isFormValid = validation.ok && shippingUsdCents !== null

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
      const shipping = validation.value.addressLine2 === null
        ? { ...validation.value, addressLine2: undefined }
        : { ...validation.value, addressLine2: validation.value.addressLine2 }
      if (payingByCard) {
        const card = await createPetCardCheckout({ ...shipping, referral: referral?.username ?? null })
        if (card.success && card.checkoutUrl) {
          window.location.assign(card.checkoutUrl)
          return // keep the button disabled while leaving for Stripe
        }
        setServerErrors((card.fieldErrors || {}) as FieldErrors)
        toast.error("Card checkout failed", { description: card.error })
        setIsCreatingOrder(false)
        return
      }
      const result = await createPetOrder({ ...shipping, referral: referral?.username ?? null })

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


  const faqs: { q: string; a: ReactNode }[] = [
    {
      q: "How much is it?",
      a: `${regularSats !== null
          ? `About ${fmtSats(regularSats)} sats (≈ ${formatUsdCents(BITCOIN_PRICE_USD_CENTS)}) in bitcoin`
          : `${formatUsdCents(BITCOIN_PRICE_USD_CENTS)} in bitcoin`}${cardEnabled
          ? `, or ${formatUsdCents(PET_LIST_PRICE_USD_CENTS)} by card.`
          : ` (${formatUsdCents(PET_LIST_PRICE_USD_CENTS)} regular price).`} Shipping is ${formatUsdCents(SHIPPING_US_USD_CENTS)}, or ${formatUsdCents(SHIPPING_AK_HI_USD_CENTS)} to Alaska and Hawaii. In bitcoin it's the live rate when you order, rounded to the nearest 1,000 sats.`,
    },
    {
      q: "Does my kid get a share link?",
      a: `Yes: satoshipet.com/their-username. ${formatUsdCents(REFERRAL_DISCOUNT_USD_CENTS)} off for your friend, ${formatUsdCents(REFERRAL_REWARD_USD_CENTS)} in bitcoin for you.`,
    },
    {
      q: "What's in the box?",
      a: "A SatoshiPet device in its case, with a rechargeable battery and USB-C charging.",
    },
    {
      q: "When will it ship?",
      a: `Devices are in stock and ready to ship. We ship orders quickly and email you when yours is on its way.${cardEnabled
          ? " Paying by bank transfer (through Link)? It usually clears in 3–5 business days, and we ship as soon as it does."
          : ""}`,
    },
    {
      q: "Can I get a refund?",
      a: (
        <>
          All sales are final, but you won&apos;t be stuck. Cancel before it ships for a full refund. If your pet
          arrives damaged or doesn&apos;t work, tell us within 14 days and we&apos;ll replace it (or refund you if we
          can&apos;t). Lost packages are replaced or refunded too. Email {SUPPORT_EMAIL} with your order number, and
          see{" "}
          <a href={RETURNS_POLICY_HREF} style={{ fontWeight: 800, textDecoration: "underline", whiteSpace: "nowrap" }}>Shipping &amp; Returns</a>.
        </>
      ),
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

  const banner = referral ? (
    <ReferralBanner
      friendName={referral.friendName}
      petName={referral.petName}
      petType={referral.petType}
      wearing={referral.wearing}
      discountUsdCents={referral.discountUsdCents}
      discountSats={friendDiscountSats}
      petArt={referral.petArt}
    />
  ) : null

  if (step === 'landing') {
    return (
      <SatoshiPetLanding
        onOrder={() => setStep('shipping')}
        orderWord="Order"
        price={formatUsdCents(DEVICE_PRICE_USD_CENTS)}
        wasPrice={discountUsdCents > 0 ? formatUsdCents(BITCOIN_PRICE_USD_CENTS) : undefined}
        wasSats={discountUsdCents > 0 && regularSats !== null ? fmtSats(regularSats) : null}
        priceNote={cardEnabled
          ? `or ${formatUsdCents(CARD_DEVICE_PRICE_USD_CENTS)} by card`
          : `${formatUsdCents(BITCOIN_DISCOUNT_USD_CENTS)} off with bitcoin`}
        banner={banner}
        sats={deviceSats !== null ? fmtSats(deviceSats) : null}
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
    <div className="spv min-h-screen bg-[#FFF7E8] text-[#1F1A3D]" style={{ fontFamily: "var(--spv-nunito), Nunito, system-ui, sans-serif" }}>
      {banner}
      {/* Header (checkout steps; the landing page has its own) */}
      <header className="mx-auto flex max-w-[1200px] items-center justify-between gap-4 px-4 pt-5 pb-2 sm:px-6">
        <a
          href="/"
          onClick={(e) => { e.preventDefault(); setStep('landing') }}
          aria-label="SatoshiPet home"
          className="inline-flex -rotate-3 items-center gap-2.5 rounded-[20px] border-4 border-[#1F1A3D] bg-white py-1.5 pl-2 pr-4 no-underline shadow-[4px_4px_0_#1F1A3D]"
        >
          <span className="grid h-10 w-10 flex-none place-items-center rounded-full bg-[#8b5cf6]">
            <img src="/satoshi-pet/v2/paw.svg" alt="" width={24} height={24} className="h-6 w-6" />
          </span>
          <span className="text-[26px] font-extrabold text-[#1F1A3D]" style={{ fontFamily: "var(--spv-baloo), sans-serif" }}>SatoshiPet</span>
        </a>
        <a href={`mailto:${SUPPORT_EMAIL}`} className="text-sm font-extrabold">Need help?</a>
      </header>

      <main>
        {/* Shipping Form Step */}
        {step === 'shipping' && (
          <section className="px-4 pt-6 pb-16 sm:pt-10">
            <div className="mx-auto max-w-lg">
              <div className="rounded-[36px] bg-white p-6 shadow-[0_10px_0_#F1E6D2] sm:p-9">
                {/* Product Summary, with the way back to the store at its left */}
                <div className="mb-7 flex items-center gap-2 sm:gap-3">
                  <button
                    type="button"
                    onClick={() => setStep('landing')}
                    aria-label="Back"
                    title="Back"
                    className="-ml-2 grid h-10 w-10 flex-none place-items-center rounded-full text-[#1F1A3D] hover:bg-[#FFF4E5] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#8b5cf6] sm:-ml-3"
                  >
                    <ArrowLeft className="h-5 w-5" aria-hidden="true" strokeWidth={2.75} />
                  </button>
                  {/* The pet picture: on a phone the row needs its room for the name and price */}
                  <span className="hidden h-16 w-16 flex-none place-items-center rounded-3xl bg-[#FFE9C7] sm:grid sm:h-[72px] sm:w-[72px]" aria-hidden="true">
                    <svg width="56" height="44" viewBox="0 0 300 180">
                      <rect x="8" y="8" width="284" height="164" rx="56" fill="#f7931a" stroke="#1F1A3D" strokeWidth="12" />
                      <rect x="52" y="38" width="156" height="104" rx="18" fill="#1F1A3D" />
                      <circle cx="106" cy="84" r="9" fill="#FFE2BD" /><circle cx="154" cy="84" r="9" fill="#FFE2BD" />
                      <path d="M116 108q14 12 28 0" stroke="#FFE2BD" strokeWidth="8" fill="none" strokeLinecap="round" />
                      <circle cx="250" cy="62" r="16" fill="#fff" stroke="#1F1A3D" strokeWidth="8" />
                    </svg>
                  </span>
                  <div className="min-w-0">
                    <h2 className="m-0 !whitespace-nowrap text-[24px] font-extrabold leading-tight" style={{ fontFamily: "var(--spv-baloo), sans-serif" }}>Satoshi Pet</h2>
                  </div>
                  <div className="ml-auto text-right" data-checkout-price="">
                    {discountUsdCents > 0 && (() => {
                      const was = !payingByCard && regularSats !== null
                        ? `${fmtSats(regularSats)} sats`
                        : formatUsdCents(payingByCard ? PET_LIST_PRICE_USD_CENTS : BITCOIN_PRICE_USD_CENTS)
                      return <p className="m-0 text-sm font-bold text-[#6B6680] line-through" aria-label={`Was ${was}`}>{was}</p>
                    })()}
                    <p className={`m-0 inline-flex items-center gap-1.5 !whitespace-nowrap font-extrabold ${!payingByCard && deviceSats !== null ? 'text-[20px] sm:text-[22px]' : 'text-[22px]'}`} style={{ fontFamily: "var(--spv-baloo), sans-serif" }}>
                      {/* On a phone the sats need the room the coin takes */}
                      {!payingByCard && <img src="/satoshi-pet/v2/coin.png" alt="" width={20} height={20} className={`h-5 w-5 ${deviceSats !== null ? 'hidden sm:inline' : ''}`} />}
                      {!payingByCard && deviceSats !== null ? <span className="!whitespace-nowrap">{fmtSats(deviceSats)}<span className="text-[15px]"> sats</span></span> : formatUsdCents(devicePriceForMethod)}
                    </p>
                    <p className="m-0 text-sm font-bold text-[#6B6680]">
                      {payingByCard ? "by card" : deviceSats !== null ? `≈ ${formatUsdCents(DEVICE_PRICE_USD_CENTS)}` : "in bitcoin"}
                    </p>
                  </div>
                </div>

                <h3 className="mb-4 text-2xl font-extrabold" style={{ fontFamily: "var(--spv-baloo), sans-serif" }}>Where should we send it?</h3>

                  <form
                    className="space-y-4"
                    noValidate
                    onSubmit={(e) => { e.preventDefault(); handleCreateOrder() }}
                  >
                    <div>
                      <Label htmlFor="email" className="text-[15px] font-extrabold text-[#1F1A3D]">Email</Label>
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
                        className="mt-1.5 h-12 rounded-2xl border-2 border-[#E7DFF5] bg-white px-4 text-base text-[#1F1A3D] placeholder:text-[#A9A3BD] focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:border-[#8b5cf6] aria-[invalid=true]:border-[#e11d48]"
                      />
                      {renderFieldError('email')}
                      <p className="mt-1.5 text-sm text-[#6B6680]">We&apos;ll send your order confirmation and shipping updates here.</p>
                    </div>

                    <div>
                      <Label htmlFor="fullName" className="text-[15px] font-extrabold text-[#1F1A3D]">Full Name</Label>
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
                        className="mt-1.5 h-12 rounded-2xl border-2 border-[#E7DFF5] bg-white px-4 text-base text-[#1F1A3D] placeholder:text-[#A9A3BD] focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:border-[#8b5cf6] aria-[invalid=true]:border-[#e11d48]"
                      />
                      {renderFieldError('fullName')}
                    </div>

                    <div>
                      <Label htmlFor="addressLine1" className="text-[15px] font-extrabold text-[#1F1A3D]">Address</Label>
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
                        className="mt-1.5 h-12 rounded-2xl border-2 border-[#E7DFF5] bg-white px-4 text-base text-[#1F1A3D] placeholder:text-[#A9A3BD] focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:border-[#8b5cf6] aria-[invalid=true]:border-[#e11d48]"
                      />
                      {renderFieldError('addressLine1')}
                    </div>

                    <div>
                      <Label htmlFor="addressLine2" className="text-[15px] font-extrabold text-[#1F1A3D]">Apartment, suite, etc. (optional)</Label>
                      <Input
                        id="addressLine2"
                        name="address-line2"
                        autoComplete="address-line2"
                        maxLength={PET_ORDER_FIELD_LIMITS.addressLine2}
                        value={addressLine2}
                        onChange={(e) => setAddressLine2(e.target.value)}
                        {...fieldProps('addressLine2')}
                        placeholder="Apt 4B"
                        className="mt-1.5 h-12 rounded-2xl border-2 border-[#E7DFF5] bg-white px-4 text-base text-[#1F1A3D] placeholder:text-[#A9A3BD] focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:border-[#8b5cf6] aria-[invalid=true]:border-[#e11d48]"
                      />
                      {renderFieldError('addressLine2')}
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <Label htmlFor="city" className="text-[15px] font-extrabold text-[#1F1A3D]">City</Label>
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
                          className="mt-1.5 h-12 rounded-2xl border-2 border-[#E7DFF5] bg-white px-4 text-base text-[#1F1A3D] placeholder:text-[#A9A3BD] focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:border-[#8b5cf6] aria-[invalid=true]:border-[#e11d48]"
                        />
                        {renderFieldError('city')}
                      </div>
                      <div>
                        <Label htmlFor="state" className="text-[15px] font-extrabold text-[#1F1A3D]">State</Label>
                        <select
                          id="state"
                          name="address-level1"
                          autoComplete="address-level1"
                          required
                          aria-required="true"
                          value={state}
                          onChange={(e) => setState(e.target.value)}
                          onKeyDown={(e) => {
                            // Letters jump to the matching state (stateTypeAhead)
                            if (e.altKey || e.ctrlKey || e.metaKey || e.key.length !== 1 || !/[a-z ]/i.test(e.key)) return
                            const now = Date.now()
                            const search = stateSearch.current
                            search.text = (now - search.at < 1000 ? search.text : "") + e.key
                            search.at = now
                            const code = stateTypeAhead(search.text.trimStart(), state)
                            if (!code) return
                            e.preventDefault()
                            setState(code)
                          }}
                          {...fieldProps('state')}
                          // Own chevron, inset like the text (the browser's arrow hugs the edge)
                          style={{
                            backgroundImage: SELECT_CHEVRON,
                            backgroundRepeat: "no-repeat",
                            backgroundPosition: "right 16px center",
                            backgroundSize: "16px 16px",
                          }}
                          className="mt-1.5 w-full h-12 appearance-none pl-4 pr-11 rounded-2xl border-2 border-[#E7DFF5] bg-white text-base text-[#1F1A3D] outline-none focus:border-[#8b5cf6] aria-[invalid=true]:border-[#e11d48]"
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
                      <Label htmlFor="postalCode" className="text-[15px] font-extrabold text-[#1F1A3D]">ZIP Code</Label>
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
                        className="mt-1.5 h-12 rounded-2xl border-2 border-[#E7DFF5] bg-white px-4 text-base text-[#1F1A3D] placeholder:text-[#A9A3BD] focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:border-[#8b5cf6] aria-[invalid=true]:border-[#e11d48]"
                        maxLength={PET_ORDER_FIELD_LIMITS.postalCode}
                      />
                      {renderFieldError('postalCode')}
                    </div>

                    {cardEnabled && (
                      <fieldset className="mt-8" data-pay-method="">
                        <legend className="mb-2 text-[15px] font-extrabold text-[#1F1A3D]">How would you like to pay?</legend>
                        <div className="grid gap-3">
                          {([
                            {
                              value: 'bitcoin',
                              label: 'Bitcoin',
                              icon: <img src="/satoshi-pet/v2/coin.png" alt="" width={22} height={22} className="h-[22px] w-[22px] flex-none" />,
                              detail: null,
                              price: deviceSats !== null ? `${fmtSats(deviceSats)} sats` : formatUsdCents(DEVICE_PRICE_USD_CENTS),
                              subPrice: deviceSats !== null ? `≈ ${formatUsdCents(DEVICE_PRICE_USD_CENTS)}` : 'in sats',
                            },
                            {
                              value: 'card',
                              label: 'Card',
                              icon: null,
                              // Card brands Stripe Checkout takes (self-hosted badges: public/satoshi-pet/v2/pay)
                              detail: (
                                <span className="mt-1 flex items-center gap-1.5">
                                  {[['visa', 'Visa'], ['mastercard', 'Mastercard'], ['amex', 'American Express']].map(([file, name]) => (
                                    <img key={file} src={`/satoshi-pet/v2/pay/${file}.svg`} alt={name} title={name} width={32} height={20} className="h-5 w-8" />
                                  ))}
                                </span>
                              ),
                              price: formatUsdCents(CARD_DEVICE_PRICE_USD_CENTS),
                              subPrice: null,
                            },
                          ] as const).map(({ value, label, icon, detail, price, subPrice }) => (
                            <label
                              key={value}
                              className={`flex cursor-pointer items-center gap-3 rounded-2xl border-2 bg-white px-4 py-3 ${payMethod === value ? 'border-[#8b5cf6] shadow-[0_0_0_2px_#8b5cf6_inset]' : 'border-[#E7DFF5]'}`}
                            >
                              <input
                                type="radio"
                                name="payMethod"
                                value={value}
                                checked={payMethod === value}
                                onChange={() => setPayMethod(value)}
                                className="h-5 w-5 flex-none cursor-pointer appearance-none rounded-full border-2 border-[#C9BFE0] bg-white checked:border-[#8b5cf6] checked:bg-[#8b5cf6] checked:shadow-[inset_0_0_0_3px_#fff] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#8b5cf6]"
                              />
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-2 text-[16px] font-extrabold text-[#1F1A3D]">{icon}{label}</span>
                                {detail}
                              </span>
                              <span className="flex-none text-right">
                                <span className="block !whitespace-nowrap text-[18px] font-extrabold leading-tight text-[#1F1A3D]">{price}</span>
                                {subPrice && <span className="block !whitespace-nowrap text-sm font-bold text-[#6B6680]">{subPrice}</span>}
                              </span>
                            </label>
                          ))}
                        </div>
                      </fieldset>
                    )}

                    {/* Order Summary. In bitcoin: the round sats the order will be charged
                        (lib/pet-pricing.ts), with the dollars beside them; by card (or
                        before the rate is known): the dollars. */}
                    {!payingByCard && deviceSats !== null ? (
                    <div className={`${cardEnabled ? 'mt-5' : 'mt-8'} rounded-3xl bg-[#FFF7E8] p-5 space-y-3`} data-order-summary="" data-summary-sats="">
                      <div className="flex justify-between gap-3 text-[15px] font-bold text-[#1F1A3D]">
                        <span>Satoshi Pet{discountUsdCents > 0 ? ' (friend price)' : ''}</span>
                        <span className="text-right">{fmtSats(deviceSats)} sats <span className="text-[#6B6680]">≈ {formatUsdCents(DEVICE_PRICE_USD_CENTS)}</span></span>
                      </div>
                      <p className="text-sm font-bold text-[#15803d]">
                        {formatUsdCents(BITCOIN_DISCOUNT_USD_CENTS)} off for paying in bitcoin{discountUsdCents > 0 && referral ? `, plus ${formatUsdCents(discountUsdCents)} off from ${referral.friendName}` : ''}
                      </p>
                      <div className="flex justify-between gap-3 text-[15px] font-bold text-[#1F1A3D]">
                        <span>Shipping (US)</span>
                        {isCalculatingShipping ? (
                          <span className="flex items-center text-[#6B6680]">
                            <Loader2 className="h-3 w-3 animate-spin mr-1" aria-hidden="true" />
                            Calculating...
                          </span>
                        ) : shippingUsdCents !== null && shippingSats !== null ? (
                          <span className="text-right">{fmtSats(shippingSats)} sats <span className="text-[#6B6680]">≈ {formatUsdCents(shippingUsdCents)}</span></span>
                        ) : (
                          <span className="text-[#6B6680]">Enter address</span>
                        )}
                      </div>
                      <div className="flex justify-between pt-3 border-t-2 border-dashed border-[#EADFCB] text-xl font-extrabold text-[#1F1A3D] [font-family:var(--spv-baloo),sans-serif]">
                        <span>Total</span>
                        <div className="text-right" data-summary-total="">
                          <span>{fmtSats(deviceSats + (shippingSats ?? 0))} sats</span>
                          <p className="text-sm font-bold text-[#6B6680] [font-family:var(--spv-nunito),sans-serif]">
                            ≈ {formatUsdCents(DEVICE_PRICE_USD_CENTS + (shippingUsdCents ?? 0))}{shippingSats === null ? ' plus shipping' : ''}
                          </p>
                        </div>
                      </div>
                    </div>
                    ) : (
                    <div className={`${cardEnabled ? 'mt-5' : 'mt-8'} rounded-3xl bg-[#FFF7E8] p-5 space-y-3`} data-order-summary="">
                      <div className="flex justify-between text-[15px] font-bold text-[#1F1A3D]">
                        <span>Satoshi Pet</span>
                        <span>{formatUsdCents(PET_LIST_PRICE_USD_CENTS)}</span>
                      </div>
                      {!payingByCard && (
                        <div className="flex justify-between text-[15px] font-bold text-[#15803d]">
                          <span>Paying in bitcoin</span>
                          <span>-{formatUsdCents(BITCOIN_DISCOUNT_USD_CENTS)}</span>
                        </div>
                      )}
                      {discountUsdCents > 0 && referral && (
                        <div className="flex justify-between text-[15px] font-bold text-[#15803d]">
                          <span>Friend discount ({referral.friendName})</span>
                          <span>-{formatUsdCents(discountUsdCents)}</span>
                        </div>
                      )}
                      <div className="flex justify-between text-[15px] font-bold text-[#1F1A3D]">
                        <span>Shipping (US)</span>
                        {isCalculatingShipping ? (
                          <span className="flex items-center text-[#6B6680]">
                            <Loader2 className="h-3 w-3 animate-spin mr-1" aria-hidden="true" />
                            Calculating...
                          </span>
                        ) : shippingUsdCents !== null ? (
                          <span>{formatUsdCents(shippingUsdCents)}</span>
                        ) : (
                          <span className="text-[#6B6680]">Enter address</span>
                        )}
                      </div>
                      <div className="flex justify-between pt-3 border-t-2 border-dashed border-[#EADFCB] text-xl font-extrabold text-[#1F1A3D] [font-family:var(--spv-baloo),sans-serif]">
                        <span>Total</span>
                        <div className="text-right">
                          <span>{formatUsdCents(devicePriceForMethod + (shippingUsdCents ?? 0))}</span>
                          {payingByCard && cardCheckout.taxEnabled && (
                            <p className="text-sm font-bold text-[#6B6680] [font-family:var(--spv-nunito),sans-serif]">plus sales tax, if any</p>
                          )}
                        </div>
                      </div>
                    </div>
                    )}

                    <Button
                      type="submit"
                      className="w-full h-14 mt-6 rounded-full text-lg font-extrabold bg-[#f7931a] text-white hover:bg-[#e8850f] disabled:bg-[#f7931a]/45 disabled:opacity-100"
                      disabled={!isFormValid || isCreatingOrder}
                      aria-busy={isCreatingOrder}
                    >
                      {payingByCard ? "Continue to card payment" : "Continue to Payment"}
                      {isCreatingOrder ? (
                        <Loader2 className="ml-2 h-4 w-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <ArrowRight className="ml-2 h-4 w-4" aria-hidden="true" />
                      )}
                    </Button>
                  </form>

                <p className="mt-4 text-center text-sm text-[#6B6680]" data-checkout-fine-print="">
                  {payingByCard
                    ? <>You&apos;ll pay on Stripe&apos;s secure checkout page next; we never see your card number.</>
                    : <>You&apos;ll pay in sats with Bitcoin Lightning on the next step, at the rate when you place the order.</>}
                  {" "}All sales final; damaged or not working on arrival? We&apos;ll replace it.
                  {" "}See <a href={RETURNS_POLICY_HREF} className="font-bold underline">Shipping &amp; Returns</a>,
                  {" "}our <a href="/privacy" className="font-bold underline">Privacy Policy</a>
                  {" "}and <a href="/terms" className="font-bold underline">Terms</a>.
                </p>
              </div>
            </div>
          </section>
        )}
      </main>

      {/* Footer */}
      <footer className="bg-[#f7931a] px-4 py-10 text-center text-white">
        <nav aria-label="Footer" className="mb-4 flex flex-wrap justify-center gap-x-5 gap-y-2 text-[15px] font-bold">
          <a href="#faq" onClick={(e) => goToSection(e, 'faq')} className="text-white hover:underline">FAQ</a>
          {STORE_POLICY_LINKS.map((l) => (
            <a key={l.href} href={l.href} className="text-white hover:underline">{l.label}</a>
          ))}
          <a href={`mailto:${SUPPORT_EMAIL}`} className="text-white hover:underline">{SUPPORT_EMAIL}</a>
        </nav>
        <p className="m-0 text-sm">© {new Date().getFullYear()} SatoshiPet · A product by <a href="https://ganamos.earth" className="text-white underline">Ganamos</a></p>
      </footer>
    </div>
  )
}
