"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Clock, Package, Mail, ArrowRight, Loader2, Copy, Check, Wallet } from "lucide-react"
import { toast } from "@/components/ui/toast"
import QRCode from "@/components/qr-code"
import {
  getOrderByNumber,
  checkOrderPaymentStatus,
  checkPetCardPayment,
  renewPetOrderInvoice,
  type FullOrderView,
  type PublicOrderView,
} from "@/app/actions/pet-order-actions"
import { GANAMOS_SIGNUP_FOR_PET_URL, SHIPS_NOTICE_TEXT, SUPPORT_EMAIL, formatUsdCents } from "@/lib/pet-order-constants"
import { CoinSpinner, PetStage } from "./pet-stage"

const POLL_INTERVAL_MS = 4000
// A card payment is usually confirmed within seconds (Stripe's webhook); check
// often for the first minutes, then slowly
const CARD_POLL_FAST_MS = 3000
const CARD_POLL_SLOW_MS = 15000
const CARD_POLL_FAST_FOR_MS = 3 * 60_000
// After this long confirming a card payment, say it can take a little longer
const CARD_SLOW_NOTICE_MS = 45_000

type OrderData = PublicOrderView | FullOrderView

function isFull(order: OrderData): order is FullOrderView {
  return "fullName" in order
}

function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${s.toString().padStart(2, "0")}`
}

const cardClass = "rounded-[36px] border-0 bg-white text-[#1F1A3D] shadow-[0_10px_0_#F1E6D2]"
// Sunny playroom page shell (matches satoshipet.com); fonts come from the satoshi-pet layout
const pageClass = "spv min-h-screen bg-[#FFF7E8] text-[#1F1A3D] [font-family:var(--spv-nunito),Nunito,system-ui,sans-serif]"

export default function OrderView({ orderNumber, accessToken }: { orderNumber: string; accessToken: string | null }) {
  const [order, setOrder] = useState<OrderData | null>(null)
  const [hasAccess, setHasAccess] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [cardSlow, setCardSlow] = useState(false)
  // Confetti plays once: when this page sees the order turn paid, or the first
  // time this browser opens the paid order (remembered per order number)
  const [celebrate, setCelebrate] = useState(false)
  const sawUnpaidRef = useRef(false)

  const loadOrder = useCallback(async () => {
    try {
      const result = await getOrderByNumber(orderNumber, accessToken)
      if (result.success && result.order) {
        setOrder(result.order)
        setHasAccess(!!result.hasAccess)
        setError(null)
      } else {
        setError(result.error || "Order not found")
      }
    } catch {
      setError("Failed to load order")
    } finally {
      setIsLoading(false)
    }
  }, [orderNumber, accessToken])

  useEffect(() => {
    loadOrder()
  }, [loadOrder])

  useEffect(() => {
    if (!order) return
    if (order.paymentStatus !== "paid") {
      sawUnpaidRef.current = true
      return
    }
    if (order.orderStatus === "cancelled" || order.orderStatus === "shipped" || order.orderStatus === "delivered") return
    const key = `satoshipet:order-celebrated:${order.orderNumber}`
    let seenBefore = false
    try {
      seenBefore = window.localStorage.getItem(key) === "1"
      window.localStorage.setItem(key, "1")
    } catch {
      // Storage blocked (private mode etc.): celebrate only on a live flip
      seenBefore = true
    }
    if (sawUnpaidRef.current || !seenBefore) setCelebrate(true)
  }, [order])

  const awaitingCard = !!order && order.paymentMethod === "card" && order.paymentStatus === "pending"
  useEffect(() => {
    if (!awaitingCard) return
    const id = setTimeout(() => setCardSlow(true), CARD_SLOW_NOTICE_MS)
    return () => clearTimeout(id)
  }, [awaitingCard])

  if (isLoading) {
    return (
      <div className={`${pageClass} flex items-center justify-center`}>
        <div className="text-center" role="status">
          <Loader2 className="h-8 w-8 animate-spin text-[#8b5cf6] mx-auto mb-4" aria-hidden="true" />
          <p className="text-[#3d3760]">Loading order details...</p>
        </div>
      </div>
    )
  }

  if (error || !order) {
    return (
      <div className={`${pageClass} flex items-center justify-center px-4`}>
        <Card className={`max-w-md w-full ${cardClass}`}>
          <CardContent className="p-8 text-center">
            <div className="w-16 h-16 bg-[#FFE4E6] rounded-full flex items-center justify-center mx-auto mb-4">
              <Package className="h-8 w-8 text-[#e11d48]" aria-hidden="true" />
            </div>
            <h1 className="text-[26px] font-extrabold mb-2 [font-family:var(--spv-baloo),sans-serif]">Order Not Found</h1>
            <p className="text-[#3d3760] mb-6">{error || "We couldn't find this order."}</p>
            <Button asChild>
              <a href="/">Return to Satoshi Pet</a>
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  const isPaid = order.paymentStatus === "paid"
  const isExpired = order.paymentStatus === "expired"
  const isShipped = isPaid && (order.orderStatus === "shipped" || order.orderStatus === "delivered")
  const full = hasAccess && isFull(order) ? order : null
  const isCard = order.paymentMethod === "card"
  const canPay = !isCard && !!full && !isPaid && (order.paymentStatus === "pending" || isExpired) && !!full.paymentRequest
  // Back from Stripe: the payment is being confirmed (the webhook, or the check below)
  const confirmingCard = isCard && !!full && order.paymentStatus === "pending"
  const cardExpired = isCard && isExpired
  const refunded = isCard && !!full && (full.refundedUsdCents ?? 0) > 0

  // The happy pet: paid orders that aren't cancelled
  const celebrating = isPaid && order.orderStatus !== "cancelled"

  const statusLabel = isPaid
    ? order.orderStatus === "shipped" ? "Shipped"
      : order.orderStatus === "delivered" ? "Delivered"
      : order.orderStatus === "cancelled" ? (refunded ? "Refunded" : "Cancelled")
      : "Confirmed"
    : cardExpired ? "Checkout expired"
    : isExpired ? "Invoice expired"
    : confirmingCard ? "Confirming payment"
    : order.paymentStatus === "pending" ? "Awaiting payment"
    : "Not paid"

  return (
    <div className={pageClass}>
      <header className="mx-auto flex max-w-4xl items-center px-4 pt-5">
        <a
          href="/"
          aria-label="SatoshiPet home"
          className="inline-flex -rotate-3 items-center gap-2.5 rounded-[20px] border-4 border-[#1F1A3D] bg-white py-1.5 pl-2 pr-4 no-underline shadow-[4px_4px_0_#1F1A3D]"
        >
          <span className="grid h-10 w-10 flex-none place-items-center rounded-full bg-[#8b5cf6]">
            <img src="/satoshi-pet/v2/paw.svg" alt="" width={24} height={24} className="h-6 w-6" />
          </span>
          <span className="text-[26px] font-extrabold text-[#1F1A3D] [font-family:var(--spv-baloo),sans-serif]">SatoshiPet</span>
        </a>
      </header>

      <main className="max-w-2xl mx-auto px-4 py-10">
        <div className="text-center mb-8">
          {celebrating ? (
            <PetStage
              mood="happy"
              celebrate={celebrate && !isShipped}
              note={order.orderStatus === "delivered" ? "Delivered!" : isShipped ? "On its way to you!" : "Yay, your pet is coming!"}
              noteIcon={isShipped ? "box" : "heart"}
            />
          ) : confirmingCard ? (
            <PetStage mood="waiting" note={"Your pet is getting ready\u2026"} />
          ) : canPay ? (
            <PetStage mood="waiting" compact note="Your pet is hungry for sats" />
          ) : isPaid ? (
            <div className="w-20 h-20 bg-[#EDE6FF] rounded-full flex items-center justify-center mx-auto mb-4">
              <Package className="h-10 w-10 text-[#6d28d9]" aria-hidden="true" />
            </div>
          ) : (
            <div className="w-20 h-20 bg-[#FFE9CC] rounded-full flex items-center justify-center mx-auto mb-4">
              <Clock className="h-10 w-10 text-[#c26a00]" aria-hidden="true" />
            </div>
          )}
          <h1 className="text-[40px] leading-tight font-extrabold mb-2 [font-family:var(--spv-baloo),sans-serif]">
            {isPaid
              ? order.orderStatus === "cancelled" ? statusLabel
                : order.orderStatus === "delivered" ? "Your pet has arrived!"
                : isShipped ? "Your pet is on its way!"
                : "You're all set!"
              : canPay ? "Complete Your Payment"
              : confirmingCard ? "Almost there\u2026"
              : statusLabel}
          </h1>
          <p className="text-[#3d3760]" role={confirmingCard ? "status" : undefined}>
            {isPaid
              ? order.orderStatus === "cancelled"
                ? refunded ? "This order was cancelled and your card was refunded." : "This order was cancelled."
                : isShipped
                  ? `Your Satoshi Pet ${order.orderStatus === "delivered" ? "was delivered" : "has shipped"}. Thanks for your order!`
                  : "Your order is confirmed. Thank you! We'll email you when your Satoshi Pet is on its way."
              : canPay
                ? "Pay the Lightning invoice below to confirm your order."
                : confirmingCard
                  ? cardSlow
                    ? "This is taking a little longer than usual. This page will update by itself, or you can close it: we'll email you as soon as your payment is confirmed."
                    : "We're confirming your card payment. This usually takes a few seconds, and this page updates by itself."
                  : cardExpired
                    ? "This card checkout closed before it was paid, so you weren't charged. You can place a new order any time."
                    : "This order hasn't been paid yet."}
          </p>
        </div>

        {confirmingCard && (
          <CardPaymentWatcher orderNumber={order.orderNumber} accessToken={accessToken!} onChange={loadOrder} />
        )}

        {canPay && full && (
          <PaymentPanel
            orderNumber={order.orderNumber}
            accessToken={accessToken!}
            email={full.email}
            totalSats={order.totalPriceSats}
            totalUsdCents={order.totalUsdCents}
            initialPaymentRequest={full.paymentRequest!}
            initialPaymentHash={full.paymentHash!}
            initialExpiresAt={full.invoiceExpiresAt!}
            initiallyExpired={isExpired}
            onPaid={loadOrder}
          />
        )}

        <Card className={`${cardClass} mb-8`}>
          <CardContent className="p-6 sm:p-8">
            <div className="text-center pb-6 border-b border-[#F1ECE4]">
              <p className="text-sm text-[#6B6680] mb-1">Order Number</p>
              <p className="text-2xl font-mono font-bold text-[#a35400]">{order.orderNumber}</p>
            </div>

            <dl className="grid sm:grid-cols-2 gap-6 py-6 border-b border-[#F1ECE4]">
              <div>
                <dt className="text-sm text-[#6B6680] mb-1">Status</dt>
                <dd>
                  <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                    isPaid ? "bg-[#DCF5E5] text-[#15803d]" : "bg-[#FFE9CC] text-[#a35400]"
                  }`}>
                    {statusLabel}
                  </span>
                </dd>
              </div>
              <div>
                <dt className="text-sm text-[#6B6680] mb-1">Total</dt>
                <dd className="font-semibold">
                  {isCard && order.totalUsdCents != null ? (
                    <>
                      {formatUsdCents(order.totalUsdCents + (full?.taxUsdCents ?? 0))}
                      <span className="block text-sm font-bold text-[#6B6680]">
                        {isPaid ? "Paid by card" : "By card"}{full && (full.taxUsdCents ?? 0) > 0 ? ", including tax" : ""}
                      </span>
                    </>
                  ) : order.totalUsdCents != null ? (
                    <>
                      {order.totalPriceSats.toLocaleString()} sats
                      <span className="block text-sm font-bold text-[#6B6680]">≈ {formatUsdCents(order.totalUsdCents)}</span>
                    </>
                  ) : (
                    <>{order.totalPriceSats.toLocaleString()} sats</>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-sm text-[#6B6680] mb-1">Ordered</dt>
                <dd className="font-semibold">{new Date(order.createdAt).toLocaleDateString()}</dd>
              </div>
              <div>
                <dt className="text-sm text-[#6B6680] mb-1">Email</dt>
                <dd className="font-semibold break-all">{full ? full.email : order.maskedEmail}</dd>
              </div>
              {full && full.devicePriceUsdCents != null && full.shippingUsdCents != null && (
                <div>
                  <dt className="text-sm text-[#6B6680] mb-1">
                    {isCard
                      ? full.referralDiscountUsdCents > 0 ? "Friend price, by card" : "Price, by card"
                      : full.referralDiscountSats > 0 ? "Friend price, in bitcoin" : "Price, in bitcoin"}
                  </dt>
                  {isCard ? (
                    <dd className="font-semibold">
                      {formatUsdCents(full.devicePriceUsdCents)} + {formatUsdCents(full.shippingUsdCents)} shipping
                      {(full.taxUsdCents ?? 0) > 0 ? ` + ${formatUsdCents(full.taxUsdCents!)} tax` : ""}
                    </dd>
                  ) : (
                    <dd className="font-semibold">
                      {full.devicePriceSats.toLocaleString()} sats + {full.shippingPriceSats.toLocaleString()} sats shipping
                      <span className="block text-sm font-bold text-[#6B6680]">
                        ≈ {formatUsdCents(full.devicePriceUsdCents)} + {formatUsdCents(full.shippingUsdCents)}
                      </span>
                    </dd>
                  )}
                </div>
              )}
              {full && full.devicePriceUsdCents == null && full.referralDiscountSats > 0 && (
                <div>
                  <dt className="text-sm text-[#6B6680] mb-1">Friend discount</dt>
                  <dd className="font-semibold">-{full.referralDiscountSats.toLocaleString()} sats</dd>
                </div>
              )}
              {(isShipped || celebrating) && (
                <div className="sm:col-span-2">
                  <dt className="text-sm text-[#6B6680] mb-1">Shipping</dt>
                  <dd className="font-semibold">
                    {isShipped
                      ? full?.shippedAt
                        ? `Shipped ${new Date(full.shippedAt).toLocaleDateString()}`
                        : "Shipped"
                      : SHIPS_NOTICE_TEXT}
                  </dd>
                </div>
              )}
              {full?.trackingNumber && (
                <div className="sm:col-span-2">
                  <dt className="text-sm text-[#6B6680] mb-1">
                    Tracking{full.trackingCarrier ? ` (${full.trackingCarrier})` : ""}
                  </dt>
                  <dd className="font-semibold font-mono break-all">
                    {full.trackingUrl ? (
                      <a href={full.trackingUrl} target="_blank" rel="noopener noreferrer" className="text-[#6d28d9] underline">
                        {full.trackingNumber}
                      </a>
                    ) : (
                      full.trackingNumber
                    )}
                  </dd>
                </div>
              )}
            </dl>

            <div className="py-6">
              <p className="text-sm text-[#6B6680] mb-2">Shipping To</p>
              <div className="bg-[#FFF7E8] rounded-2xl p-4 text-[#1F1A3D]">
                {full ? (
                  <>
                    <p className="font-bold text-[#1F1A3D]">{full.fullName}</p>
                    <p>{full.shippingAddress.line1}</p>
                    {full.shippingAddress.line2 && <p>{full.shippingAddress.line2}</p>}
                    <p>
                      {full.shippingAddress.city}, {full.shippingAddress.state} {full.shippingAddress.postalCode}
                    </p>
                    <p>United States</p>
                  </>
                ) : (
                  <>
                    <p>{order.city}, {order.state}</p>
                    <p className="text-sm text-[#6B6680] mt-2">
                      To see full order details, open the link from your checkout page or confirmation email.
                    </p>
                  </>
                )}
              </div>
            </div>

            {isPaid && full && (
              <div className="flex items-start gap-3 bg-[#EDE6FF] rounded-2xl p-4">
                <Mail className="h-5 w-5 text-[#6d28d9] flex-shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="font-medium text-[#5b21b6]">Confirmation email sent</p>
                  <p className="text-sm text-[#6d28d9]">
                    We've sent order details to {full.email}. Check your inbox!
                  </p>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {isPaid && (
          <Card className={`${cardClass} mb-8`}>
            <CardContent className="p-6 sm:p-8">
              <h2 className="font-bold text-lg mb-4">What's Next?</h2>
              <ol className="space-y-4">
                {[
                  ["Create your Ganamos account", "Sign up free at ganamos.earth. Your pet shows the sats in that wallet."],
                  isShipped
                    ? ["Your Satoshi Pet has shipped", full?.trackingNumber ? "Tracking details are above and in your shipping email." : "It's on its way to you."]
                    : ["We'll ship your Satoshi Pet", "You'll receive a shipping confirmation with tracking info."],
                  ["Connect & enjoy!", "Plug it in, put it on your Wi‑Fi, then open Connect Pet in Ganamos."],
                ].map(([title, text], i) => (
                  <li key={title} className="flex gap-4">
                    <span className="w-8 h-8 bg-[#EDE6FF] rounded-full flex items-center justify-center flex-shrink-0 font-bold text-sm text-[#15803d]" aria-hidden="true">
                      {i + 1}
                    </span>
                    <div>
                      <p className="font-medium">{title}</p>
                      <p className="text-sm text-[#6B6680]">{text}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        )}

        {cardExpired && (
          <div className="mb-8">
            <Button asChild size="lg" className="w-full h-14 rounded-full bg-[#f7931a] text-lg font-extrabold text-white hover:bg-[#e8850f]">
              <a href="/">Start a new order</a>
            </Button>
          </div>
        )}

        <div className="flex flex-col sm:flex-row gap-4">
          {isPaid && (
            <Button asChild size="lg" className="sm:flex-1 h-14 rounded-full bg-[#f7931a] text-lg font-extrabold text-white hover:bg-[#e8850f]">
              <a href={GANAMOS_SIGNUP_FOR_PET_URL}>
                Create Account
                <ArrowRight className="ml-2 h-5 w-5" aria-hidden="true" />
              </a>
            </Button>
          )}
          <Button asChild variant="outline" size="lg" className="sm:flex-1 h-14 rounded-full border-2 border-[#1F1A3D] bg-white font-extrabold text-[#1F1A3D] hover:bg-[#FFF4E5]">
            <a href="/satoshi-pet/setup">View Setup Guide</a>
          </Button>
          <Button asChild variant="outline" size="lg" className="sm:flex-1 h-14 rounded-full border-2 border-[#1F1A3D] bg-white font-extrabold text-[#1F1A3D] hover:bg-[#FFF4E5]">
            <a href="/">Return to Satoshi Pet</a>
          </Button>
        </div>

        <p className="text-center text-sm text-[#6B6680] mt-8">
          Questions? Contact us at <a href={`mailto:${SUPPORT_EMAIL}`} className="text-[#6d28d9] hover:underline">{SUPPORT_EMAIL}</a>
        </p>
      </main>
    </div>
  )
}

/**
 * While a card payment is being confirmed: ask the server to look the
 * Stripe session up (it records the payment with the same checks as the
 * webhook) and reload the order once it is paid or expired. A setTimeout
 * chain, never overlapping; paused while the tab is hidden.
 */
function CardPaymentWatcher({ orderNumber, accessToken, onChange }: { orderNumber: string; accessToken: string; onChange: () => void }) {
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    let cancelled = false
    let inFlight = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const started = Date.now()

    const tick = async () => {
      if (cancelled || inFlight) return
      if (typeof document !== "undefined" && document.hidden) return
      inFlight = true
      try {
        const result = await checkPetCardPayment(orderNumber, accessToken)
        if (cancelled) return
        if (result.success && (result.paid || result.expired)) {
          if (result.paid) toast.success("Payment Received!", { description: "Your order has been confirmed" })
          onChangeRef.current()
          return
        }
      } catch (err) {
        console.error("Error checking card payment:", err)
      } finally {
        inFlight = false
      }
      if (!cancelled) timer = setTimeout(tick, Date.now() - started < CARD_POLL_FAST_FOR_MS ? CARD_POLL_FAST_MS : CARD_POLL_SLOW_MS)
    }

    const onVisibility = () => {
      if (!document.hidden && !cancelled && !inFlight) {
        clearTimeout(timer)
        tick()
      }
    }
    document.addEventListener("visibilitychange", onVisibility)
    timer = setTimeout(tick, 1500)
    return () => {
      cancelled = true
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [orderNumber, accessToken])

  return null
}

function PaymentPanel(props: {
  orderNumber: string
  accessToken: string
  email: string
  totalSats: number
  /** The order total in US cents (null for orders priced in sats) */
  totalUsdCents: number | null
  initialPaymentRequest: string
  initialPaymentHash: string
  initialExpiresAt: string
  initiallyExpired: boolean
  onPaid: () => void
}) {
  const { orderNumber, accessToken, email, totalSats, totalUsdCents, onPaid } = props
  const [paymentRequest, setPaymentRequest] = useState(props.initialPaymentRequest)
  const [paymentHash, setPaymentHash] = useState(props.initialPaymentHash)
  const [expiresAt, setExpiresAt] = useState(() => new Date(props.initialExpiresAt).getTime())
  const [expired, setExpired] = useState(props.initiallyExpired || Date.now() >= new Date(props.initialExpiresAt).getTime())
  const [now, setNow] = useState(() => Date.now())
  const [renewing, setRenewing] = useState(false)
  const [copied, setCopied] = useState(false)
  const onPaidRef = useRef(onPaid)
  onPaidRef.current = onPaid

  // Countdown
  useEffect(() => {
    if (expired) return
    const id = setInterval(() => {
      const t = Date.now()
      setNow(t)
      if (t >= expiresAt) setExpired(true)
    }, 1000)
    return () => clearInterval(id)
  }, [expired, expiresAt])

  // Poll with a setTimeout chain (never overlapping). Stops on paid, expiry and
  // while the tab is hidden; resumes when it becomes visible again.
  useEffect(() => {
    if (expired) return
    let cancelled = false
    let inFlight = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const tick = async () => {
      if (cancelled || inFlight) return
      if (typeof document !== "undefined" && document.hidden) return
      if (Date.now() >= expiresAt) {
        setExpired(true)
        return
      }
      inFlight = true
      try {
        const result = await checkOrderPaymentStatus(paymentHash)
        if (cancelled) return
        if (result.success && result.paid) {
          toast.success("Payment Received!", { description: "Your order has been confirmed" })
          onPaidRef.current()
          return
        }
        if (result.success && result.expired) {
          setExpired(true)
          return
        }
      } catch (err) {
        console.error("Error checking payment:", err)
      } finally {
        inFlight = false
      }
      if (!cancelled) timer = setTimeout(tick, POLL_INTERVAL_MS)
    }

    const onVisibility = () => {
      if (!document.hidden && !cancelled && !inFlight) {
        clearTimeout(timer)
        tick()
      }
    }
    document.addEventListener("visibilitychange", onVisibility)
    tick()
    return () => {
      cancelled = true
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [paymentHash, expiresAt, expired])

  const copyInvoice = async () => {
    try {
      await navigator.clipboard.writeText(paymentRequest)
      setCopied(true)
      toast.success("Copied to clipboard")
      setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error("Failed to copy")
    }
  }

  const renew = async () => {
    setRenewing(true)
    try {
      const result = await renewPetOrderInvoice(orderNumber, accessToken)
      if (result.success && result.paid) {
        onPaidRef.current()
      } else if (result.success && result.paymentRequest && result.paymentHash && result.invoiceExpiresAt) {
        setPaymentRequest(result.paymentRequest)
        setPaymentHash(result.paymentHash)
        setExpiresAt(new Date(result.invoiceExpiresAt).getTime())
        setNow(Date.now())
        setExpired(false)
      } else {
        toast.error("Couldn't create a new invoice", { description: result.error })
      }
    } catch {
      toast.error("Couldn't create a new invoice")
    } finally {
      setRenewing(false)
    }
  }

  const lightningUri = `lightning:${paymentRequest}`

  return (
    <Card className={`${cardClass} mb-8`}>
      <CardContent className="p-6 sm:p-8 text-center">
        <p className="text-[#3d3760] mb-1">Order #{orderNumber}</p>
        <p className={`text-[28px] font-extrabold [font-family:var(--spv-baloo),sans-serif] ${totalUsdCents != null ? "mb-0" : "mb-6"}`}>{totalSats.toLocaleString()} sats</p>
        {totalUsdCents != null && (
          <p className="text-sm font-bold text-[#6B6680] mb-6">≈ {formatUsdCents(totalUsdCents)} at the rate when you ordered</p>
        )}

        {expired ? (
          <div className="mb-2">
            <p className="text-[#a35400] font-medium mb-2">This invoice has expired.</p>
            <p className="text-sm text-[#3d3760] mb-6">
              No payment was received for it. You can get a new invoice for the same order and amount.
            </p>
            <Button className="w-full h-12 rounded-full bg-[#f7931a] text-lg font-extrabold text-white hover:bg-[#e8850f]" onClick={renew} disabled={renewing}>
              {renewing ? <Loader2 className="h-4 w-4 animate-spin mr-2" aria-hidden="true" /> : null}
              Create new invoice
            </Button>
          </div>
        ) : (
          <>
            <a href={lightningUri} className="bg-white p-4 rounded-xl inline-block mb-4" aria-label="Open invoice in your Lightning wallet">
              <QRCode data={paymentRequest} size={240} />
            </a>

            <div className="flex items-center justify-center gap-2 text-[#a35400] mb-1" role="status">
              <CoinSpinner />
              <span className="text-sm font-bold">Waiting for payment...</span>
            </div>
            <p className="text-sm text-[#3d3760] mb-6">
              Invoice expires in <span className="font-mono">{formatCountdown(expiresAt - now)}</span>
            </p>

            <Button asChild className="w-full h-12 mb-3 rounded-full bg-[#f7931a] text-lg font-extrabold text-white hover:bg-[#e8850f]">
              <a href={lightningUri}>
                <Wallet className="h-4 w-4 mr-2" aria-hidden="true" />
                Open in wallet
              </a>
            </Button>
            <Button variant="outline" className="w-full mb-4 rounded-full border-2 border-[#1F1A3D] bg-white font-extrabold text-[#1F1A3D] hover:bg-[#FFF4E5]" onClick={copyInvoice}>
              {copied ? <Check className="h-4 w-4 mr-2" aria-hidden="true" /> : <Copy className="h-4 w-4 mr-2" aria-hidden="true" />}
              {copied ? "Copied!" : "Copy Invoice"}
            </Button>

            <label htmlFor="invoice" className="block text-left text-xs text-[#6B6680] mb-1">Lightning invoice</label>
            <textarea
              id="invoice"
              readOnly
              value={paymentRequest}
              rows={4}
              onFocus={e => e.currentTarget.select()}
              className="w-full mb-4 rounded-2xl bg-[#FFF7E8] border-2 border-[#EADFCB] p-3 text-xs font-mono text-[#3d3760] break-all resize-none"
            />

            <p className="text-sm text-[#3d3760]">
              You can close this page after paying. We'll email {email} when the payment is confirmed.
              Keep this page's link to check your order later.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  )
}
