/**
 * The admin Orders page's per-row Actions menu: which items an order gets and
 * which are disabled. Pure (no server imports), so the page and unit tests
 * share it. This only decides what the menu offers; every action is checked
 * again on the server (admin check, conditional ship, refund claim, reopen check).
 */
import { cardRefundEligibility, type PetOrderMoneyRow } from "@/lib/pet-order-money"

// pet_orders.order_status values, per the table's CHECK constraint
export const ORDER_STATUSES = ["pending", "confirmed", "processing", "shipped", "delivered", "cancelled"] as const
export type OrderStatus = (typeof ORDER_STATUSES)[number]

/** Statuses that need a recorded payment */
export const PAID_ONLY_STATUSES: OrderStatus[] = ["shipped", "delivered"]
/** Orders that can be marked shipped (or re-marked, to add or fix tracking) */
export const SHIPPABLE_STATUSES: OrderStatus[] = ["pending", "confirmed", "processing", "shipped"]

export interface MenuOrder extends PetOrderMoneyRow {
  order_status: OrderStatus | string
  shipped_email_sent_at?: string | null
}

export interface StatusMenuItem {
  value: OrderStatus
  current: boolean
  disabled: boolean
}

export interface OrderActionMenu {
  /** The whole menu trigger is disabled (an action on this order is running) */
  disabled: boolean
  /** "Mark shipped" for an unshipped paid order, "Edit tracking" for a shipped one; null when neither applies */
  ship: { label: "Mark shipped" | "Edit tracking"; disabled: boolean } | null
  statuses: StatusMenuItem[]
  /** Statuses submenu disabled (a refund is pending) */
  statusesDisabled: boolean
  /** Send / resend the shipping email, for shipped orders */
  email: { label: "Send shipping email" | "Resend shipping email"; disabled: boolean } | null
  /** Refund… for eligible card orders; hidden while one is pending */
  refund: { disabled: boolean } | null
}

export function orderActionMenu(
  order: MenuOrder,
  opts: { refundPending?: boolean; busy?: boolean } = {}
): OrderActionMenu {
  const refundPending = !!opts.refundPending
  const busy = !!opts.busy
  const isPaid = order.payment_status === "paid"
  const status = order.order_status as OrderStatus

  const ship =
    isPaid && SHIPPABLE_STATUSES.includes(status)
      ? { label: status === "shipped" ? ("Edit tracking" as const) : ("Mark shipped" as const), disabled: refundPending }
      : null

  const statuses = ORDER_STATUSES.map(value => ({
    value,
    current: value === status,
    disabled: value === status || (!isPaid && PAID_ONLY_STATUSES.includes(value)),
  }))

  const email =
    status === "shipped"
      ? { label: order.shipped_email_sent_at ? ("Resend shipping email" as const) : ("Send shipping email" as const), disabled: false }
      : null

  const refund = !refundPending && cardRefundEligibility(order).eligible ? { disabled: false } : null

  return { disabled: busy, ship, statuses, statusesDisabled: refundPending, email, refund }
}

/**
 * The payment badge's text. 'processing' is a card order paid by bank
 * transfer (through Link) that hasn't cleared: no Mark shipped (not paid),
 * not counted as revenue.
 */
export function paymentStatusLabel(status: string): string {
  if (status === "paid") return "Paid"
  if (status === "pending") return "Unpaid"
  if (status === "processing") return "Payment clearing (bank)"
  return status
}

/* --------------------------- refund pending polling --------------------------- */

/** How often, and for how long, the page re-fetches after a refund until its webhook is recorded */
export const REFUND_POLL_INTERVAL_MS = 2_000
export const REFUND_POLL_TIMEOUT_MS = 30_000

/** The webhook has recorded the refund: more is refunded than before it was sent */
export function refundRecorded(order: { refunded_usd_cents?: number | null } | undefined, refundedBeforeCents: number): boolean {
  if (!order) return false
  return (Number(order.refunded_usd_cents) || 0) > refundedBeforeCents
}

/**
 * Call `check` every `intervalMs` until it returns true or `timeoutMs` has
 * passed. Resolves true if `check` succeeded, false on timeout or when
 * `isCancelled()` turns true (e.g. the page unmounted). A failing check
 * counts as "not yet".
 */
export async function pollUntil(
  check: () => Promise<boolean>,
  opts: { intervalMs: number; timeoutMs: number; isCancelled?: () => boolean; now?: () => number; sleep?: (ms: number) => Promise<void> }
): Promise<boolean> {
  const now = opts.now ?? Date.now
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  const deadline = now() + opts.timeoutMs
  while (now() < deadline) {
    await sleep(opts.intervalMs)
    if (opts.isCancelled?.()) return false
    try {
      if (await check()) return true
    } catch {
      // try again on the next tick
    }
  }
  return false
}
