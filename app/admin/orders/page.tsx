"use client"

import { useEffect, useRef, useState } from "react"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  Package,
  Search,
  RefreshCw,
  Bitcoin,
  Truck,
  Mail,
  Undo2,
  ChevronDown,
  ListChecks,
} from "lucide-react"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { getAdminOrders, markOrderShipped, refundCardOrder, resendShippedEmail, updateOrderStatus } from "@/app/actions/admin-actions"
import { cardRefundEligibility, countsAsPaidOrder, summarizePetOrderRevenue } from "@/lib/pet-order-money"
import { DEFAULT_SHIPPING_CARRIER, SHIPPING_CARRIERS, trackingUrl } from "@/lib/pet-order-shipping-shared"
import { toast } from "@/components/ui/toast"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  ORDER_STATUSES,
  PAID_ONLY_STATUSES,
  REFUND_POLL_INTERVAL_MS,
  REFUND_POLL_TIMEOUT_MS,
  orderActionMenu,
  paymentStatusLabel,
  pollUntil,
  refundRecorded,
  type OrderStatus,
} from "@/lib/pet-order-admin-menu"

// pet_orders.payment_status, per the table's CHECK constraint (order_status: lib/pet-order-admin-menu.ts).
// processing: a card order paid by bank transfer (through Link) that is still clearing; not shippable
// and not counted as revenue until it is paid
type PaymentStatus = "pending" | "paid" | "expired" | "failed" | "processing"

interface Order {
  id: string
  order_number: string
  email: string
  full_name: string
  address_line1: string
  address_line2: string | null
  city: string
  state: string
  postal_code: string
  total_price_sats: number
  payment_status: PaymentStatus
  paid_at: string | null
  order_status: OrderStatus
  is_preorder: boolean
  referral_discount_sats?: number | null
  /** "card" for Stripe card orders; Lightning otherwise (rows from before card payments have none) */
  payment_method?: "lightning" | "card" | null
  price_usd_cents?: number | null
  shipping_usd_cents?: number | null
  referral_discount_usd_cents?: number | null
  amount_paid_usd_cents?: number | null
  tax_usd_cents?: number | null
  refunded_usd_cents?: number | null
  stripe_payment_intent_id?: string | null
  dispute_status?: string | null
  created_at: string
  tracking_number?: string | null
  tracking_carrier?: string | null
  shipped_at?: string | null
  shipped_email_sent_at?: string | null
}

const statusColors: Record<OrderStatus, string> = {
  pending: "bg-yellow-500/20 text-yellow-400 border-yellow-500/30",
  confirmed: "bg-emerald-500/20 text-emerald-400 border-emerald-500/30",
  processing: "bg-blue-500/20 text-blue-400 border-blue-500/30",
  shipped: "bg-purple-500/20 text-purple-400 border-purple-500/30",
  delivered: "bg-emerald-500/20 text-emerald-400 border-emerald-500/30",
  cancelled: "bg-red-500/20 text-red-400 border-red-500/30",
}

const paymentColors: Record<PaymentStatus, string> = {
  paid: "bg-emerald-500 text-white border-emerald-400",
  pending: "bg-yellow-500/20 text-yellow-300 border-yellow-500/30",
  expired: "bg-gray-500/20 text-gray-300 border-gray-500/30",
  failed: "bg-red-500/20 text-red-400 border-red-500/30",
  processing: "bg-blue-500/20 text-blue-300 border-blue-500/30",
}

export default function AdminOrdersPage() {
  const [orders, setOrders] = useState<Order[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState("")
  const [paymentFilter, setPaymentFilter] = useState<string>("paid")
  const [statusFilter, setStatusFilter] = useState<string>("all")
  const [updatingOrderId, setUpdatingOrderId] = useState<string | null>(null)
  const [shipOrder, setShipOrder] = useState<Order | null>(null)
  const [trackingInput, setTrackingInput] = useState("")
  const [carrierInput, setCarrierInput] = useState<string>(DEFAULT_SHIPPING_CARRIER)
  const [isShipping, setIsShipping] = useState(false)
  const [refundOrder, setRefundOrder] = useState<Order | null>(null)
  const [isRefunding, setIsRefunding] = useState(false)
  // Refunds sent to Stripe whose webhook hasn't recorded them yet: order id -> refunded cents
  // before the refund, and whether the page gave up waiting (then it says "Refresh in a moment")
  const [pendingRefunds, setPendingRefunds] = useState<Record<string, { before: number; timedOut: boolean }>>({})
  const mounted = useRef(true)

  const usd = (cents: unknown) => `$${((Number(cents) || 0) / 100).toFixed(2)}`
  // A refund is pending until the webhook records more refunded than before
  const isRefundPending = (o: Order) => o.id in pendingRefunds && !refundRecorded(o, pendingRefunds[o.id].before)

  const fetchOrders = async () => {
    setIsLoading(true)
    try {
      const result = await getAdminOrders()
      if (result.success && result.orders) {
        setOrders(result.orders as Order[])
      } else {
        toast.error("Failed to fetch orders")
      }
    } catch (error) {
      console.error("Error fetching orders:", error)
      toast.error("Error loading orders")
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    mounted.current = true
    fetchOrders()
    return () => { mounted.current = false }
  }, [])

  const clearPendingRefund = (orderId: string) =>
    setPendingRefunds(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => id !== orderId)))

  /** After a refund: quietly re-fetch until the webhook records it, then the row shows Refunded and cancelled */
  const waitForRefund = async (orderId: string, before: number) => {
    const recorded = await pollUntil(
      async () => {
        const result = await getAdminOrders()
        if (!result.success || !result.orders || !mounted.current) return false
        const list = result.orders as Order[]
        setOrders(list)
        return refundRecorded(list.find(o => o.id === orderId), before)
      },
      { intervalMs: REFUND_POLL_INTERVAL_MS, timeoutMs: REFUND_POLL_TIMEOUT_MS, isCancelled: () => !mounted.current }
    )
    if (!mounted.current) return
    if (recorded) clearPendingRefund(orderId)
    else setPendingRefunds(prev => (prev[orderId] ? { ...prev, [orderId]: { ...prev[orderId], timedOut: true } } : prev))
  }

  const openShipDialog = (order: Order) => {
    if (isRefundPending(order)) return
    setShipOrder(order)
    setTrackingInput(order.tracking_number || "")
    setCarrierInput(order.tracking_carrier || DEFAULT_SHIPPING_CARRIER)
  }

  const applyShipResult = (orderId: string, patch: Partial<Order>) => {
    setOrders(prev => prev.map(o => (o.id === orderId ? { ...o, ...patch } as Order : o)))
  }

  const handleMarkShipped = async () => {
    if (!shipOrder || isShipping) return
    setIsShipping(true)
    try {
      const result = await markOrderShipped(shipOrder.id, trackingInput, carrierInput)
      if (result.order) applyShipResult(shipOrder.id, result.order as Partial<Order>)
      if (result.success) {
        toast.success(
          result.emailSent
            ? `${shipOrder.order_number} marked shipped. Shipping email sent to ${shipOrder.email}.`
            : `${shipOrder.order_number} updated. The shipping email was already sent, so none was sent now.`
        )
        setShipOrder(null)
      } else {
        toast.error(result.error || "Failed to mark shipped")
      }
    } catch {
      toast.error("Error marking the order shipped")
    } finally {
      setIsShipping(false)
    }
  }

  const handleResendEmail = async (order: Order) => {
    if (!window.confirm(`Send the shipping email to ${order.email} again?`)) return
    setUpdatingOrderId(order.id)
    try {
      const result = await resendShippedEmail(order.id)
      if (result.order) applyShipResult(order.id, result.order as Partial<Order>)
      if (result.success) toast.success(`Shipping email sent to ${order.email}`)
      else toast.error(result.error || "Failed to resend the shipping email")
    } catch {
      toast.error("Error resending the shipping email")
    } finally {
      setUpdatingOrderId(null)
    }
  }

  const handleRefund = async () => {
    if (!refundOrder || isRefunding) return
    const order = refundOrder
    setIsRefunding(true)
    try {
      // Only the order id goes to the server: it loads the order and works out the amount itself
      const result = await refundCardOrder(order.id)
      if (result.success) {
        toast.success(`Refund of ${usd(result.amountCents)} sent to Stripe for ${result.orderNumber}. The order updates when Stripe confirms it.`)
        const before = Number(order.refunded_usd_cents) || 0
        setPendingRefunds(prev => ({ ...prev, [order.id]: { before, timedOut: false } }))
        setRefundOrder(null)
        void waitForRefund(order.id, before)
      } else {
        toast.error(result.error || "Refund failed")
        // The order may have been cancelled for the refund: show its current state
        await fetchOrders()
      }
    } catch {
      toast.error("Error refunding the order")
    } finally {
      setIsRefunding(false)
    }
  }

  const handleStatusChange = async (order: Order, newStatus: OrderStatus) => {
    if (isRefundPending(order)) {
      toast.error("A refund is pending for this order. Wait for Stripe to confirm it.")
      return
    }
    if (PAID_ONLY_STATUSES.includes(newStatus) && order.payment_status !== "paid") {
      toast.error("Only paid orders can be marked shipped or delivered")
      return
    }
    // Shipping goes through the Mark shipped dialog, which also emails the buyer
    if (newStatus === "shipped") {
      openShipDialog(order)
      return
    }
    setUpdatingOrderId(order.id)
    try {
      const result = await updateOrderStatus(order.id, newStatus)
      if (result.success) {
        setOrders(prev => prev.map(o =>
          o.id === order.id ? { ...o, order_status: newStatus } : o
        ))
        toast.success(`Order status updated to ${newStatus}`)
      } else {
        toast.error(result.error || "Failed to update status")
      }
    } catch (error) {
      toast.error("Error updating order status")
    } finally {
      setUpdatingOrderId(null)
    }
  }

  const q = searchQuery.toLowerCase()
  const filteredOrders = orders.filter(order => {
    const matchesSearch =
      (order.order_number || "").toLowerCase().includes(q) ||
      (order.email || "").toLowerCase().includes(q) ||
      (order.full_name || "").toLowerCase().includes(q)
    const matchesPayment = paymentFilter === "all" || order.payment_status === paymentFilter
    const matchesStatus = statusFilter === "all" || order.order_status === statusFilter
    return matchesSearch && matchesPayment && matchesStatus
  })

  const paidOrders = orders.filter(o => o.payment_status === "paid")
  const isCard = (o: Order) => o.payment_method === "card"
  // Paid orders and revenue leave out cancelled and fully refunded orders; card revenue is after partial refunds
  const revenue = summarizePetOrderRevenue(orders)
  const totalRevenue = revenue.sats
  const cardRevenueCents = revenue.cardUsdCents
  const toShipCount = paidOrders.filter(countsAsPaidOrder).filter(o => ["pending", "confirmed", "processing"].includes(o.order_status)).length

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-white">Pet Orders</h1>
          <p className="text-gray-400 mt-1">Manage Satoshi Pet orders</p>
        </div>
        <Button onClick={fetchOrders} variant="outline" className="gap-2">
          <RefreshCw className={`w-4 h-4 ${isLoading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="bg-gray-900 border-gray-800">
          <CardContent className="p-6 flex items-center gap-4">
            <div className="p-3 rounded-lg bg-orange-400/10">
              <Package className="w-6 h-6 text-orange-400" />
            </div>
            <div>
              <p className="text-sm text-gray-400">Paid Orders</p>
              <p className="text-2xl font-bold text-white">{revenue.paidOrders}</p>
              <p className="text-xs text-gray-500">{orders.length} total incl. unpaid, cancelled and refunded</p>
            </div>
          </CardContent>
        </Card>
        <Card className="bg-gray-900 border-gray-800">
          <CardContent className="p-6 flex items-center gap-4">
            <div className="p-3 rounded-lg bg-yellow-400/10">
              <Package className="w-6 h-6 text-yellow-400" />
            </div>
            <div>
              <p className="text-sm text-gray-400">Paid, to ship</p>
              <p className="text-2xl font-bold text-white">{toShipCount}</p>
            </div>
          </CardContent>
        </Card>
        <Card className="bg-gray-900 border-gray-800">
          <CardContent className="p-6 flex items-center gap-4">
            <div className="p-3 rounded-lg bg-emerald-400/10">
              <Bitcoin className="w-6 h-6 text-emerald-400" />
            </div>
            <div>
              <p className="text-sm text-gray-400">Revenue (paid)</p>
              <p className="text-2xl font-bold text-white">{totalRevenue.toLocaleString()} sats</p>
              {cardRevenueCents > 0 && <p className="text-sm font-semibold text-white">+ {usd(cardRevenueCents)} by card</p>}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-4">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
          <Input
            placeholder="Search orders..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-10 bg-gray-900 border-gray-800 text-white"
          />
        </div>
        <Select value={paymentFilter} onValueChange={setPaymentFilter}>
          <SelectTrigger className="w-44 bg-gray-900 border-gray-800 text-white" aria-label="Payment status">
            <SelectValue placeholder="Payment" />
          </SelectTrigger>
          <SelectContent className="bg-gray-900 border-gray-800">
            <SelectItem value="paid">Paid only</SelectItem>
            <SelectItem value="pending">Awaiting payment</SelectItem>
            <SelectItem value="processing">Payment clearing (bank)</SelectItem>
            <SelectItem value="expired">Expired (unpaid)</SelectItem>
            <SelectItem value="failed">Failed</SelectItem>
            <SelectItem value="all">All payments</SelectItem>
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-40 bg-gray-900 border-gray-800 text-white" aria-label="Order status">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent className="bg-gray-900 border-gray-800">
            <SelectItem value="all">All Status</SelectItem>
            {ORDER_STATUSES.map(s => (
              <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Orders Table */}
      <Card className="bg-gray-900 border-gray-800">
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-8 text-center">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-emerald-500 mx-auto"></div>
              <p className="text-gray-400 mt-4">Loading orders...</p>
            </div>
          ) : filteredOrders.length === 0 ? (
            <div className="p-8 text-center">
              <Package className="w-12 h-12 text-gray-600 mx-auto mb-4" />
              <p className="text-gray-400">No orders found</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-gray-800">
                    <th className="text-left p-4 text-sm font-medium text-gray-400">Order</th>
                    <th className="text-left p-4 text-sm font-medium text-gray-400">Payment</th>
                    <th className="text-left p-4 text-sm font-medium text-gray-400">Customer</th>
                    <th className="text-left p-4 text-sm font-medium text-gray-400">Ship to</th>
                    <th className="text-left p-4 text-sm font-medium text-gray-400">Amount</th>
                    <th className="text-left p-4 text-sm font-medium text-gray-400">Status</th>
                    <th className="text-left p-4 text-sm font-medium text-gray-400">Date</th>
                    <th className="text-left p-4 text-sm font-medium text-gray-400">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredOrders.map((order) => {
                    const isPaid = order.payment_status === "paid"
                    const refundPending = isRefundPending(order)
                    const menu = orderActionMenu(order, { refundPending, busy: updatingOrderId === order.id || isRefunding })
                    return (
                      <tr key={order.id} className="border-b border-gray-800 hover:bg-gray-800/50 align-top">
                        <td className="p-4">
                          <p className="font-mono text-sm text-white">{order.order_number}</p>
                          {Number(order.referral_discount_sats) > 0 && (
                            <p className="text-xs text-gray-500">Referral (-{Number(order.referral_discount_sats).toLocaleString()} sats)</p>
                          )}
                          {isCard(order) && Number(order.referral_discount_usd_cents) > 0 && (
                            <p className="text-xs text-gray-500">Referral (-{usd(order.referral_discount_usd_cents)})</p>
                          )}
                        </td>
                        <td className="p-4">
                          <Badge className={`${paymentColors[order.payment_status] || ""} uppercase font-bold`}>
                            {paymentStatusLabel(order.payment_status)}
                          </Badge>
                          <p className="text-xs text-gray-400 mt-1">{isCard(order) ? "Card" : "Lightning"}</p>
                          {isPaid && order.paid_at && (
                            <p className="text-xs text-gray-500 mt-1">{new Date(order.paid_at).toLocaleString()}</p>
                          )}
                          {Number(order.refunded_usd_cents) > 0 && (
                            <p className="text-xs text-red-400 mt-1">Refunded {usd(order.refunded_usd_cents)}</p>
                          )}
                          {refundPending && (
                            <p className="text-xs text-yellow-400 mt-1">
                              Refund pending…{pendingRefunds[order.id]?.timedOut ? " Refresh in a moment." : ""}
                            </p>
                          )}
                          {order.dispute_status && (
                            <p className="text-xs text-red-400 mt-1">Dispute: {order.dispute_status}</p>
                          )}
                        </td>
                        <td className="p-4">
                          <p className="text-white">{order.full_name}</p>
                          <p className="text-sm text-gray-400">{order.email}</p>
                        </td>
                        <td className="p-4 text-sm text-gray-300">
                          <p>{order.address_line1}</p>
                          {order.address_line2 && <p>{order.address_line2}</p>}
                          <p>{order.city}, {order.state} {order.postal_code}</p>
                        </td>
                        <td className="p-4">
                          {isCard(order) ? (
                            <>
                              <p className="text-white">
                                {usd(order.amount_paid_usd_cents != null
                                  ? Number(order.amount_paid_usd_cents) + (Number(order.tax_usd_cents) || 0)
                                  : (Number(order.price_usd_cents) || 0) + (Number(order.shipping_usd_cents) || 0))}
                              </p>
                              <p className="text-xs text-gray-500">
                                {usd(order.price_usd_cents)} + {usd(order.shipping_usd_cents)} shipping
                                {Number(order.tax_usd_cents) > 0 ? ` + ${usd(order.tax_usd_cents)} tax` : ""}
                              </p>
                            </>
                          ) : (
                            <p className="text-white">{(order.total_price_sats || 0).toLocaleString()} sats</p>
                          )}
                        </td>
                        <td className="p-4">
                          <Badge className={statusColors[order.order_status] || ""}>
                            {order.order_status}
                          </Badge>
                          {order.tracking_number && (() => {
                            const url = trackingUrl(order.tracking_carrier, order.tracking_number)
                            return (
                              <p className="text-xs text-gray-500 mt-1 font-mono">
                                {order.tracking_carrier ? `${order.tracking_carrier} ` : ""}
                                {url ? (
                                  <a href={url} target="_blank" rel="noopener noreferrer" className="underline hover:text-gray-300">{order.tracking_number}</a>
                                ) : order.tracking_number}
                              </p>
                            )
                          })()}
                          {["shipped", "delivered"].includes(order.order_status) && (
                            <p className="text-xs text-gray-500 mt-1">
                              {order.shipped_email_sent_at
                                ? `Email sent ${new Date(order.shipped_email_sent_at).toLocaleString()}`
                                : "Shipping email not sent"}
                            </p>
                          )}
                        </td>
                        <td className="p-4 text-sm text-gray-400">
                          {new Date(order.created_at).toLocaleDateString()}
                        </td>
                        <td className="p-4">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-8 gap-1.5 text-xs bg-gray-800 border-gray-700"
                                disabled={menu.disabled}
                                aria-label={`Actions for ${order.order_number}`}
                              >
                                Actions
                                <ChevronDown className="w-3.5 h-3.5" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-52 bg-gray-900 border-gray-800 text-white">
                              {menu.ship && (
                                <DropdownMenuItem disabled={menu.ship.disabled} onSelect={() => openShipDialog(order)}>
                                  <Truck className="w-4 h-4" />
                                  {menu.ship.label}
                                </DropdownMenuItem>
                              )}
                              <DropdownMenuSub>
                                <DropdownMenuSubTrigger disabled={menu.statusesDisabled}>
                                  <ListChecks className="w-4 h-4" />
                                  Change status
                                </DropdownMenuSubTrigger>
                                <DropdownMenuSubContent className="bg-gray-900 border-gray-800 text-white">
                                  {menu.statuses.map(st => (
                                    <DropdownMenuItem
                                      key={st.value}
                                      className="capitalize"
                                      disabled={st.disabled}
                                      onSelect={() => handleStatusChange(order, st.value)}
                                    >
                                      {st.value}{st.current ? " (current)" : ""}
                                    </DropdownMenuItem>
                                  ))}
                                </DropdownMenuSubContent>
                              </DropdownMenuSub>
                              {menu.email && (
                                <DropdownMenuItem disabled={menu.email.disabled} onSelect={() => handleResendEmail(order)}>
                                  <Mail className="w-4 h-4" />
                                  {menu.email.label}
                                </DropdownMenuItem>
                              )}
                              {menu.refund && (
                                <>
                                  <DropdownMenuSeparator className="bg-gray-800" />
                                  <DropdownMenuItem
                                    disabled={menu.refund.disabled}
                                    className="text-red-400 focus:text-red-300"
                                    onSelect={() => setRefundOrder(order)}
                                  >
                                    <Undo2 className="w-4 h-4" />
                                    Refund…
                                  </DropdownMenuItem>
                                </>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!shipOrder} onOpenChange={(open) => { if (!open && !isShipping) setShipOrder(null) }}>
        <DialogContent className="bg-gray-900 border-gray-800 text-white">
          <DialogHeader>
            <DialogTitle>
              {shipOrder?.order_status === "shipped" ? "Edit tracking" : "Mark shipped"}: {shipOrder?.order_number}
            </DialogTitle>
            <DialogDescription className="text-gray-400">
              {shipOrder?.shipped_email_sent_at
                ? "The shipping email was already sent, so saving won't email the buyer again. Use Resend email for that."
                : `Saves the order as shipped and emails ${shipOrder?.email ?? "the buyer"} once, with the tracking link if you add a number.`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="ship-tracking">Tracking number (optional)</Label>
              <Input
                id="ship-tracking"
                value={trackingInput}
                onChange={(e) => setTrackingInput(e.target.value)}
                placeholder="9400 1000 0000 0000 0000 00"
                autoComplete="off"
                className="bg-gray-800 border-gray-700 text-white font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ship-carrier">Carrier</Label>
              <Select value={carrierInput} onValueChange={setCarrierInput}>
                <SelectTrigger id="ship-carrier" className="bg-gray-800 border-gray-700 text-white">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="bg-gray-900 border-gray-800">
                  {SHIPPING_CARRIERS.map(c => (
                    <SelectItem key={c} value={c}>{c}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShipOrder(null)} disabled={isShipping}>
              Cancel
            </Button>
            <Button onClick={handleMarkShipped} disabled={isShipping} className="gap-2 bg-purple-600 hover:bg-purple-700 text-white">
              <Truck className="w-4 h-4" />
              {isShipping
                ? "Saving..."
                : shipOrder?.shipped_email_sent_at
                  ? "Save tracking"
                  : "Mark shipped & email buyer"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!refundOrder} onOpenChange={(open) => { if (!open && !isRefunding) setRefundOrder(null) }}>
        <DialogContent className="bg-gray-900 border-gray-800 text-white">
          <DialogHeader>
            <DialogTitle>Refund {refundOrder?.order_number}</DialogTitle>
            <DialogDescription className="text-gray-400">
              {(() => {
                const e = refundOrder ? cardRefundEligibility(refundOrder) : null
                const amount = e?.eligible ? usd(e.amountCents) : ""
                return refundOrder && ["shipped", "delivered"].includes(refundOrder.order_status)
                  ? `Refund ${amount} to the buyer's card? The order has already shipped, so it stays as it is.`
                  : `Refund ${amount} to the buyer's card? This cancels the order.`
              })()}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRefundOrder(null)} disabled={isRefunding}>
              Cancel
            </Button>
            <Button onClick={handleRefund} disabled={isRefunding} className="gap-2 bg-red-600 hover:bg-red-700 text-white">
              <Undo2 className="w-4 h-4" />
              {isRefunding ? "Refunding..." : "Refund"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
