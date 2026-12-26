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
import { OrderSiteFooter, OrderSiteHeader } from "./site-chrome"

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

const cardClass = "rounded-[32px] border-0 bg-white text-[#1F1A3D] shadow-[0_10px_0_#F1E6D2]"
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

  const heading = isPaid
    ? order.orderStatus === "cancelled" ? statusLabel
      : order.orderStatus === "delivered" ? "Your pet has arrived!"
      : isShipped ? "Your pet is on its way!"
      : "You're all set!"
    : canPay ? "Complete your payment"
    : confirmingCard ? "Almost there\u2026"
    : statusLabel

  const subtext = isPaid
    ? order.orderStatus === "cancelled"
      ? refunded ? "This order was cancelled and your card was refunded." : "This order was cancelled."
      : isShipped
        ? `Your Satoshi Pet ${order.orderStatus === "delivered" ? "was delivered" : "has shipped"}. Thanks for your order!`
        : "Your order is confirmed. We'll email you when your Satoshi Pet ships."
    : canPay
      ? "Pay the Lightning invoice to confirm your order."
      : confirmingCard
        ? cardSlow
          ? "Taking a little longer than usual. This page updates by itself, or close it: we'll email you once it's confirmed."
          : "Confirming your card payment. This takes a few seconds and the page updates by itself."
        : cardExpired
          ? "This card checkout closed before it was paid, so you weren't charged. You can place a new order any time."
          : "This order hasn't been paid yet."

  // Total, with the price breakdown folded in as small text
  const totalMain = isCard && order.totalUsdCents != null
    ? formatUsdCents(order.totalUsdCents + (full?.taxUsdCents ?? 0))
    : `${order.totalPriceSats.toLocaleString()} sats`
  const friend = full ? (isCard ? full.referralDiscountUsdCents > 0 : full.referralDiscountSats > 0) : false
  const totalDetail = full && full.devicePriceUsdCents != null && full.shippingUsdCents != null
    ? (friend ? "Friend price: " : "") + (isCard
      ? `${formatUsdCents(full.devicePriceUsdCents)} + ${formatUsdCents(full.shippingUsdCents)} shipping${(full.taxUsdCents ?? 0) > 0 ? ` + ${formatUsdCents(full.taxUsdCents!)} tax` : ""}`
      : `${full.devicePriceSats.toLocaleString()} + ${full.shippingPriceSats.toLocaleString()} sats shipping \u2248 ${formatUsdCents(full.devicePriceUsdCents + full.shippingUsdCents)}`)
    : full && full.referralDiscountSats > 0
      ? `Includes -${full.referralDiscountSats.toLocaleString()} sats friend discount`
      : !isCard && order.totalUsdCents != null ? `\u2248 ${formatUsdCents(order.totalUsdCents)}` : null

  const orderCard = (
    <div className={`${cardClass} p-5 sm:p-6`} data-testid="order-card">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-[#6B6680]">Order number</p>
          <p className="font-mono text-xl font-bold text-[#a35400]">{order.orderNumber}</p>
        </div>
        <span className={`mt-1 inline-flex flex-none items-center rounded-full px-3 py-1 text-sm font-extrabold ${
          isPaid && order.orderStatus !== "cancelled" ? "bg-[#DCF5E5] text-[#15803d]" : "bg-[#FFE9CC] text-[#a35400]"
        }`}>
          <span className="sr-only">Status: </span>{statusLabel}
        </span>
      </div>

      <div className="mt-4 flex items-end justify-between gap-4 border-t-2 border-[#F1ECE4] pt-4">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-wide text-[#6B6680]">Total</p>
          <p className="text-[26px] font-extrabold leading-tight [font-family:var(--spv-baloo),sans-serif]">{totalMain}</p>
          {totalDetail && <p className="text-[13px] font-bold text-[#6B6680]">{totalDetail}</p>}
        </div>
        <div className="flex-none text-right">
          <p className="text-xs font-bold uppercase tracking-wide text-[#6B6680]">{isPaid ? "Paid with" : "Paying with"}</p>
          <p className="font-extrabold">{isCard ? "Card" : "Lightning"}</p>
        </div>
      </div>

      {isShipped && (
        <p className="mt-4 rounded-2xl bg-[#EDE6FF] px-4 py-2.5 text-sm font-bold text-[#5b21b6]">
          {full?.shippedAt ? `Shipped ${new Date(full.shippedAt).toLocaleDateString()}` : order.orderStatus === "delivered" ? "Delivered" : "Shipped"}
          {full?.trackingNumber && (
            <>
              {" \u00b7 "}
              {full.trackingCarrier ? `${full.trackingCarrier} ` : "Tracking "}
              {full.trackingUrl ? (
                <a href={full.trackingUrl} target="_blank" rel="noopener noreferrer" className="break-all font-mono text-[#6d28d9] underline">{full.trackingNumber}</a>
              ) : (
                <span className="break-all font-mono">{full.trackingNumber}</span>
              )}
            </>
          )}
        </p>
      )}

      <div className="mt-4 grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-4 border-t-2 border-[#F1ECE4] pt-4 text-sm">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-[#6B6680]">Shipping to</p>
          {full ? (
            <p className="leading-snug">
              <span className="font-bold">{full.fullName}</span><br />
              {full.shippingAddress.line1}{full.shippingAddress.line2 ? `, ${full.shippingAddress.line2}` : ""}<br />
              {full.shippingAddress.city}, {full.shippingAddress.state} {full.shippingAddress.postalCode}
            </p>
          ) : (
            <p className="leading-snug">{order.city}, {order.state}</p>
          )}
        </div>
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-wide text-[#6B6680]">Ordered</p>
          <p>{new Date(order.createdAt).toLocaleDateString()}</p>
          {!(isPaid && full) && (
            <>
              <p className="mt-1.5 text-xs font-bold uppercase tracking-wide text-[#6B6680]">Email</p>
              <p className="[overflow-wrap:anywhere]">{full ? full.email : order.maskedEmail}</p>
            </>
          )}
        </div>
      </div>

      {!full && (
        <p className="mt-3 text-[13px] text-[#6B6680]">To see full order details, open the link from your checkout page or confirmation email.</p>
      )}
      {isPaid && full && (
        <p className="mt-4 flex items-center gap-2 text-[13px] font-bold text-[#6d28d9]">
          <Mail className="h-4 w-4 flex-none" aria-hidden="true" />
          <span className="min-w-0 [overflow-wrap:anywhere]">Confirmation sent to {full.email}</span>
        </p>
      )}
    </div>
  )

  const primaryBtn = "inline-flex h-12 flex-1 items-center justify-center whitespace-nowrap rounded-full bg-[#f7931a] px-3 text-[15px] sm:px-5 sm:text-base font-extrabold !text-white no-underline hover:bg-[#e8850f]"
  const secondaryBtn = "inline-flex h-12 flex-1 items-center justify-center whitespace-nowrap rounded-full border-[3px] border-[#1F1A3D] bg-white px-3 text-[15px] sm:px-5 sm:text-base font-extrabold !text-[#1F1A3D] no-underline hover:bg-[#FFF4E5]"
  const actions = (
    <div>
      <div className="flex gap-3">
        {cardExpired ? (
          <a href="/" className={primaryBtn}>Start a new order</a>
        ) : (
          <a href="/satoshi-pet/setup" className={primaryBtn}>View setup guide</a>
        )}
        <a href="/" className={secondaryBtn}>Back to SatoshiPet</a>
      </div>
      <p className="mt-3 text-center text-[13px] text-[#6B6680]">
        Questions? <a href={`mailto:${SUPPORT_EMAIL}`} className="font-bold text-[#6d28d9] hover:underline">{SUPPORT_EMAIL}</a>
      </p>
    </div>
  )

  const steps: { title: string; text: string; icon: React.ReactNode; action?: React.ReactNode }[] = [
    {
      title: "Create your Ganamos account",
      text: "Free. Your pet shows the sats in that wallet.",
      icon: <img src="/satoshi-pet/v2/coin.png" alt="" width={26} height={26} className="h-[26px] w-[26px]" />,
      action: (
        <a href={GANAMOS_SIGNUP_FOR_PET_URL} className="mt-1 inline-flex items-center gap-1 text-sm font-extrabold text-[#c26a00] hover:underline">
          Create account <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </a>
      ),
    },
    isShipped
      ? { title: "Your Satoshi Pet has shipped", text: full?.trackingNumber ? "Tracking is above and in your shipping email." : "It's on its way to you.", icon: <Package className="h-5 w-5 text-[#7c3aed]" aria-hidden="true" /> }
      : { title: "We'll ship your Satoshi Pet", text: "You'll get an email with tracking.", icon: <Package className="h-5 w-5 text-[#7c3aed]" aria-hidden="true" /> },
    { title: "Connect & enjoy!", text: "Plug it in, join Wi\u2011Fi, then open Connect Pet in Ganamos.", icon: <Wallet className="h-5 w-5 text-[#16a34a]" aria-hidden="true" /> },
  ]

  return (
    <div className={`${pageClass} flex flex-col`}>
      <OrderSiteHeader />

      <main className="mx-auto w-full max-w-[1200px] flex-1 px-4 pb-8 pt-1 sm:px-6 lg:pb-10 lg:pt-2">
        <div className="grid gap-4 lg:grid-cols-2 lg:gap-x-10 lg:gap-y-5">
          <section className={`flex flex-col items-center text-center ${canPay ? "" : "lg:row-span-2 lg:self-center"}`}>
            <div className="order-2 mt-3 w-full lg:order-1 lg:mt-0">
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
              ) : (
                <div className={`mx-auto my-3 flex h-20 w-20 items-center justify-center rounded-full ${isPaid ? "bg-[#EDE6FF]" : "bg-[#FFE9CC]"}`}>
                  {isPaid ? <Package className="h-10 w-10 text-[#6d28d9]" aria-hidden="true" /> : <Clock className="h-10 w-10 text-[#c26a00]" aria-hidden="true" />}
                </div>
              )}
            </div>
            <div className="order-1 lg:order-2">
              <h1 className="text-[34px] font-extrabold leading-[1.05] [font-family:var(--spv-baloo),sans-serif] lg:text-[46px]">{heading}</h1>
              <p className="mx-auto mt-1.5 max-w-[30em] text-[15px] text-[#3d3760] lg:text-[17px]" role={confirmingCard ? "status" : undefined}>{subtext}</p>
            </div>
          </section>

          {canPay && full ? (
            <div className="flex flex-col gap-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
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
              <div className="hidden lg:block">{actions}</div>
            </div>
          ) : (
            <div className="flex flex-col gap-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
              {orderCard}
              {actions}
            </div>
          )}

          {canPay && <div className="lg:col-start-1">{orderCard}</div>}

          {isPaid && order.orderStatus !== "cancelled" && (
            <section aria-labelledby="next-steps" className="lg:col-span-2">
              <h2 id="next-steps" className="mb-2 text-lg font-extrabold [font-family:var(--spv-baloo),sans-serif] lg:sr-only">What's next</h2>
              <ol className="grid gap-3 lg:grid-cols-3">
                {steps.map((st, i) => (
                  <li key={st.title} className="flex gap-3 rounded-[24px] bg-white p-4 shadow-[0_6px_0_#F1E6D2]">
                    <span className="grid h-10 w-10 flex-none place-items-center rounded-full bg-[#FFF7E8]" aria-hidden="true">{st.icon}</span>
                    <div className="min-w-0">
                      <p className="font-extrabold leading-tight"><span className="text-[#c26a00]">{i + 1}.</span> {st.title}</p>
                      <p className="text-sm text-[#6B6680]">{st.text}</p>
                      {st.action}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {confirmingCard && (
            <CardPaymentWatcher orderNumber={order.orderNumber} accessToken={accessToken!} onChange={loadOrder} />
          )}
        </div>
        {canPay && <div className="mt-4 lg:hidden">{actions}</div>}
      </main>

      <OrderSiteFooter />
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
    <div className={`${cardClass} p-5 text-center sm:p-6`}>
      <p className="text-xs font-bold uppercase tracking-wide text-[#6B6680]">Pay with Lightning</p>
      <p className="text-[28px] font-extrabold leading-tight [font-family:var(--spv-baloo),sans-serif]">
        {totalSats.toLocaleString()} sats
        {totalUsdCents != null && (
          <span className="ml-2 align-middle text-sm font-bold text-[#6B6680] [font-family:var(--spv-nunito),sans-serif]">≈ {formatUsdCents(totalUsdCents)}</span>
        )}
      </p>

      {expired ? (
        <div className="mt-4">
          <p className="text-[#a35400] font-bold mb-1">This invoice has expired.</p>
          <p className="text-sm text-[#3d3760] mb-4">
            No payment was received for it. You can get a new invoice for the same order and amount.
          </p>
          <Button className="w-full h-12 rounded-full bg-[#f7931a] text-lg font-extrabold text-white hover:bg-[#e8850f]" onClick={renew} disabled={renewing}>
            {renewing ? <Loader2 className="h-4 w-4 animate-spin mr-2" aria-hidden="true" /> : null}
            Create new invoice
          </Button>
        </div>
      ) : (
        <>
          <a href={lightningUri} className="mt-3 inline-block rounded-xl bg-white p-2" aria-label="Open invoice in your Lightning wallet">
            <QRCode data={paymentRequest} size={210} />
          </a>

          <div className="flex items-center justify-center gap-2 text-[#a35400]" role="status">
            <CoinSpinner />
            <span className="text-sm font-bold">Waiting for payment...</span>
            <span className="text-sm text-[#3d3760]">
              · expires in <span className="font-mono">{formatCountdown(expiresAt - now)}</span>
            </span>
          </div>

          <div className="mt-3 flex gap-3">
            <a href={lightningUri} className="inline-flex h-12 flex-1 items-center justify-center whitespace-nowrap rounded-full bg-[#f7931a] px-3 text-[15px] sm:px-4 sm:text-base font-extrabold !text-white no-underline hover:bg-[#e8850f]">
              <Wallet className="h-4 w-4 mr-2" aria-hidden="true" />
              Open in wallet
            </a>
            <button type="button" onClick={copyInvoice} className="inline-flex h-12 flex-1 items-center justify-center whitespace-nowrap rounded-full border-[3px] border-[#1F1A3D] bg-white px-3 text-[15px] sm:px-4 sm:text-base font-extrabold text-[#1F1A3D] hover:bg-[#FFF4E5]">
              {copied ? <Check className="h-4 w-4 mr-2" aria-hidden="true" /> : <Copy className="h-4 w-4 mr-2" aria-hidden="true" />}
              {copied ? "Copied!" : "Copy invoice"}
            </button>
          </div>

          <label htmlFor="invoice" className="mt-3 block text-left text-xs font-bold text-[#6B6680] mb-1">Lightning invoice</label>
          <textarea
            id="invoice"
            readOnly
            value={paymentRequest}
            rows={2}
            onFocus={e => e.currentTarget.select()}
            className="w-full rounded-2xl bg-[#FFF7E8] border-2 border-[#EADFCB] p-2.5 text-xs font-mono text-[#3d3760] break-all resize-none"
          />

          <p className="mt-2 text-[13px] text-[#3d3760]">
            You can close this page after paying. We'll email {email} when it's confirmed.
          </p>
        </>
      )}
    </div>
  )
}
