"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Clock, Package, Loader2, Copy, Check, Wallet } from "lucide-react"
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
import { GANAMOS_SIGNUP_FOR_PET_URL, formatUsdCents } from "@/lib/pet-order-constants"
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

// The invoice field shows its start and end ("lnbc1020590n1p…q8x7kz3d") until expanded
const INVOICE_HEAD = 14
const INVOICE_TAIL = 10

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
  // A bank payment (through Link) is clearing: days, not seconds. No polling; we email when it clears
  const clearingCard = isCard && order.paymentStatus === "processing" && order.orderStatus !== "cancelled"
  // The bank payment failed: the order was cancelled
  const cardFailed = isCard && order.paymentStatus === "failed"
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
    : cardFailed ? "Payment failed"
    : order.orderStatus === "cancelled" ? "Cancelled"
    : clearingCard ? "Payment clearing"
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
    : cardFailed ? "Payment didn\u2019t go through"
    : statusLabel

  // Short lines, so none ends with one word on its own (text-wrap: pretty helps too)
  const subtext = isPaid
    ? order.orderStatus === "cancelled"
      ? refunded ? "This order was cancelled and your card was refunded." : "This order was cancelled."
      : order.orderStatus === "delivered" ? "Thanks for your order. Time to set it up!"
      : isShipped ? "Your Satoshi Pet has shipped. Thanks for your order!"
      : "Order confirmed. We'll email you when your pet ships."
    : canPay
      ? "Pay the Lightning invoice below to confirm your order."
      : confirmingCard
        ? cardSlow
          ? "Taking a little longer than usual. We'll email you once it's confirmed."
          : "Confirming your card payment. This page updates by itself."
        : cardExpired
          ? "This checkout closed before it was paid, so you weren't charged."
          : clearingCard
            ? "Bank payments take 3\u20135 business days. We'll email you and ship as soon as it clears."
            : cardFailed
              ? "Your bank payment didn't go through, so this order was cancelled and won't ship."
              : "This order hasn't been paid yet."

  // Waiting on a payment (or a bank payment clearing): the status text shimmers
  const pending = order.paymentStatus === "pending" || clearingCard

  const total = isCard && order.totalUsdCents != null
    ? formatUsdCents(order.totalUsdCents + (full?.taxUsdCents ?? 0))
    : `${order.totalPriceSats.toLocaleString()} sats`
  const shipsTo = full
    ? `${full.fullName}, ${full.shippingAddress.city}, ${full.shippingAddress.state}`
    : `${order.city}, ${order.state}`

  const orderCard = (
    <div className="rounded-[28px] bg-white px-5 py-4 text-left shadow-[0_8px_0_#F1E6D2]" data-testid="order-card">
      <div className="flex items-center justify-between gap-3">
        <p className="font-mono text-lg font-bold text-[#a35400]">{order.orderNumber}</p>
        <span className={`inline-flex flex-none items-center rounded-full px-3 py-0.5 text-sm font-extrabold ${
          isPaid && order.orderStatus !== "cancelled" ? "bg-[#DCF5E5] text-[#15803d]" : "bg-[#FFE9CC] text-[#a35400]"
        }`}>
          <span className="sr-only">Status: </span>
          <span className={pending ? "so-shimmer" : undefined}>{statusLabel}</span>
        </span>
      </div>
      <p className="mt-1 text-[26px] font-extrabold leading-tight [font-family:var(--spv-baloo),sans-serif]">
        {total}
        <span className="ml-2 align-middle text-sm font-bold text-[#6B6680] [font-family:var(--spv-nunito),sans-serif]">{isCard ? "Card" : "Lightning"}</span>
      </p>
      <p className="mt-1 text-sm text-[#6B6680]">Ships to {shipsTo}</p>
      {isShipped && full && (full.trackingUrl || full.trackingNumber) && (
        <p className="mt-2 text-sm font-extrabold">
          {full.trackingUrl ? (
            <a href={full.trackingUrl} target="_blank" rel="noopener noreferrer" className="text-[#c26a00] hover:underline">
              Track package <span aria-hidden="true">{"\u2192"}</span>
            </a>
          ) : (
            <span className="text-[#6B6680]">Tracking {full.trackingNumber}</span>
          )}
        </p>
      )}
    </div>
  )

  return (
    <div className={`${pageClass} flex flex-col`}>
      <OrderSiteHeader />

      <main className="mx-auto w-full max-w-[560px] flex-1 px-4 pb-8 text-center">
        {celebrating ? (
          <PetStage mood="happy" celebrate={celebrate && !isShipped} />
        ) : confirmingCard || clearingCard ? (
          <PetStage mood="waiting" />
        ) : canPay ? (
          <PetStage mood="waiting" />
        ) : (
          <div className={`mx-auto my-4 flex h-16 w-16 items-center justify-center rounded-full ${isPaid ? "bg-[#EDE6FF]" : "bg-[#FFE9CC]"}`}>
            {isPaid ? <Package className="h-8 w-8 text-[#6d28d9]" aria-hidden="true" /> : <Clock className="h-8 w-8 text-[#c26a00]" aria-hidden="true" />}
          </div>
        )}

        <h1 className="mt-2 text-[34px] font-extrabold leading-[1.1] [font-family:var(--spv-baloo),sans-serif] [text-wrap:balance] sm:text-[40px]">{heading}</h1>
        <p className="mx-auto mt-1 max-w-[30em] text-[14px] text-[#3d3760] [text-wrap:pretty] sm:text-[16px]" role={confirmingCard || clearingCard ? "status" : undefined} data-testid="order-subtext">{subtext}</p>

        {canPay && full ? (
          <div className="mt-5">
            <PaymentPanel
              orderNumber={order.orderNumber}
              accessToken={accessToken!}
              totalSats={order.totalPriceSats}
              totalUsdCents={order.totalUsdCents}
              initialPaymentRequest={full.paymentRequest!}
              initialPaymentHash={full.paymentHash!}
              initialExpiresAt={full.invoiceExpiresAt!}
              initiallyExpired={isExpired}
              onPaid={loadOrder}
            />
            <div className="mt-3 flex items-center justify-between gap-3 rounded-[22px] bg-white px-5 py-3 text-left shadow-[0_6px_0_#F1E6D2]" data-testid="order-card">
              <div className="min-w-0">
                <p className="font-mono font-bold text-[#a35400]">{order.orderNumber}</p>
                <p className="text-sm font-bold text-[#6B6680]">{total}</p>
              </div>
              <span className="inline-flex flex-none items-center rounded-full bg-[#FFE9CC] px-3 py-0.5 text-sm font-extrabold">
                <span className="sr-only">Status: </span>
                <span className={isExpired ? "text-[#a35400]" : "so-shimmer"}>{statusLabel}</span>
              </span>
            </div>
          </div>
        ) : (
          <div className="mt-5">
            {orderCard}
            {isPaid && full && (
              <p className="mt-2.5 text-[13px] text-[#6B6680] [overflow-wrap:anywhere]">Confirmation sent to {full.email}</p>
            )}
            {!full && (
              <p className="mt-2.5 text-[13px] text-[#6B6680] [text-wrap:pretty]">Open the link from your confirmation email to see your full order.</p>
            )}
          </div>
        )}

        {!canPay && (
          <div className="mt-6 flex flex-col items-center">
            <a
              href={cardExpired || cardFailed ? "/" : "/satoshi-pet/setup"}
              className="inline-flex h-12 min-w-[240px] items-center justify-center rounded-full bg-[#f7931a] px-8 text-base font-extrabold !text-white no-underline hover:bg-[#e8850f]"
            >
              {cardExpired || cardFailed ? "Start a new order" : "View setup guide"}
            </a>
          </div>
        )}

        {celebrating && (
          <section aria-labelledby="next-steps" className="mt-6 text-left">
            <h2 id="next-steps" className="mb-2 text-center text-lg font-extrabold [font-family:var(--spv-baloo),sans-serif]">What's next</h2>
            <ol className="space-y-2.5 rounded-[24px] bg-white px-5 py-4 text-sm shadow-[0_6px_0_#F1E6D2]">
              {[
                {
                  title: <a href={GANAMOS_SIGNUP_FOR_PET_URL} className="underline underline-offset-2">Create your free Ganamos account</a>,
                  text: "Your pet shows the sats in that wallet.",
                },
                isShipped
                  ? { title: "Your pet is on its way", text: "Tracking is in your shipping email." }
                  : { title: "We'll ship your Satoshi Pet", text: "You'll get an email with tracking." },
                { title: "Connect your pet", text: "Plug it in, join Wi\u2011Fi, then connect your pet." },
              ].map((st, i) => (
                <li key={i} className="flex gap-2">
                  <span className="font-extrabold">{i + 1}.</span>
                  <div className="min-w-0 [text-wrap:pretty]">
                    <p className="font-extrabold">{st.title}</p>
                    <p className="text-[#6B6680]">{st.text}</p>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        )}

        {confirmingCard && (
          <CardPaymentWatcher orderNumber={order.orderNumber} accessToken={accessToken!} onChange={loadOrder} />
        )}
      </main>

      <OrderSiteFooter />
    </div>
  )
}

/**
 * While a card payment is being confirmed: ask the server to look the
 * Stripe session up (it records the payment with the same checks as the
 * webhook) and reload the order once it is paid, clearing (a bank payment:
 * the page then shows that state and stops checking) or expired. A
 * setTimeout chain, never overlapping; paused while the tab is hidden.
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
        if (result.success && (result.paid || result.processing || result.expired)) {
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
  totalSats: number
  /** The order total in US cents (null for orders priced in sats) */
  totalUsdCents: number | null
  initialPaymentRequest: string
  initialPaymentHash: string
  initialExpiresAt: string
  initiallyExpired: boolean
  onPaid: () => void
}) {
  const { orderNumber, accessToken, totalSats, totalUsdCents, onPaid } = props
  const [paymentRequest, setPaymentRequest] = useState(props.initialPaymentRequest)
  const [paymentHash, setPaymentHash] = useState(props.initialPaymentHash)
  const [expiresAt, setExpiresAt] = useState(() => new Date(props.initialExpiresAt).getTime())
  const [expired, setExpired] = useState(props.initiallyExpired || Date.now() >= new Date(props.initialExpiresAt).getTime())
  const [now, setNow] = useState(() => Date.now())
  const [renewing, setRenewing] = useState(false)
  const [copied, setCopied] = useState(false)
  const [invoiceOpen, setInvoiceOpen] = useState(false)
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
          <p className="text-sm text-[#3d3760] mb-4 [text-wrap:pretty]">
            No payment was received for it. You can get a new invoice for the same order and amount.
          </p>
          <Button className="w-full h-12 rounded-full bg-[#f7931a] text-lg font-extrabold text-white hover:bg-[#e8850f]" onClick={renew} disabled={renewing}>
            {renewing ? <Loader2 className="h-4 w-4 animate-spin mr-2" aria-hidden="true" /> : null}
            Create new invoice
          </Button>
        </div>
      ) : (
        <>
          <div className="mt-2 flex items-center justify-center gap-2 text-[#a35400]" role="status">
            <CoinSpinner />
            <span className="so-shimmer text-sm font-bold">Waiting for payment...</span>
            <span className="text-sm text-[#3d3760]">
              · expires in <span className="font-mono">{formatCountdown(expiresAt - now)}</span>
            </span>
          </div>
          <a href={lightningUri} className="mt-1 inline-block rounded-xl bg-white p-2" aria-label="Open invoice in your Lightning wallet">
            <QRCode data={paymentRequest} size={210} />
          </a>


          <div className="mt-2 flex items-start gap-1 rounded-2xl border-2 border-[#EADFCB] bg-[#FFF7E8] py-1.5 pl-3 pr-1.5 text-left">
            <p className="min-w-0 flex-1 py-1 font-mono text-xs leading-5 text-[#6B6680] [word-break:break-all]">
              {invoiceOpen ? (
                <>
                  {paymentRequest}{" "}
                  <button type="button" onClick={() => setInvoiceOpen(false)} aria-expanded="true" className="font-sans font-bold text-[#1F1A3D] underline underline-offset-2">
                    Show less
                  </button>
                </>
              ) : (
                <>
                  {paymentRequest.slice(0, INVOICE_HEAD)}
                  <button
                    type="button"
                    onClick={() => setInvoiceOpen(true)}
                    aria-expanded="false"
                    aria-label="Show the full invoice"
                    title="Show the full invoice"
                    className="rounded px-0.5 font-bold text-[#1F1A3D] hover:bg-[#EADFCB]"
                  >
                    {"\u2026"}
                  </button>
                  {paymentRequest.slice(-INVOICE_TAIL)}
                </>
              )}
            </p>
            <button
              type="button"
              onClick={copyInvoice}
              aria-label={copied ? "Invoice copied" : "Copy invoice"}
              title="Copy invoice"
              className="flex h-8 flex-none items-center gap-1 rounded-full px-2 text-xs font-extrabold text-[#1F1A3D] hover:bg-[#EADFCB]"
            >
              {copied ? <><Check className="h-4 w-4 text-[#15803d]" aria-hidden="true" />Copied</> : <Copy className="h-4 w-4" aria-hidden="true" />}
            </button>
          </div>

          <a href={lightningUri} className="mt-3 inline-flex h-12 w-full items-center justify-center whitespace-nowrap rounded-full bg-[#f7931a] px-4 text-base font-extrabold !text-white no-underline hover:bg-[#e8850f]">
            <Wallet className="h-4 w-4 mr-2" aria-hidden="true" />
            Open in wallet
          </a>
          <p className="mt-2 whitespace-nowrap text-[13px] text-[#6B6680]">You can close this page after paying.</p>

        </>
      )}
    </div>
  )
}
