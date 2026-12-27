/**
 * @vitest-environment jsdom
 *
 * The order page for a card order paid by bank transfer (through Link) that
 * is still clearing: a clear "Payment clearing" state, and no endless
 * "Confirming payment" polling. Also the hand-off from confirming to
 * clearing, and a failed bank payment.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'

const h = vi.hoisted(() => ({
  getOrderByNumber: vi.fn(),
  checkPetCardPayment: vi.fn(),
}))
vi.mock('@/app/actions/pet-order-actions', () => ({
  getOrderByNumber: h.getOrderByNumber,
  checkPetCardPayment: h.checkPetCardPayment,
  checkOrderPaymentStatus: vi.fn(),
  renewPetOrderInvoice: vi.fn(),
}))
vi.mock('@/components/ui/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
vi.mock('@/components/qr-code', () => ({ default: () => null }))

import OrderView from '@/app/satoshi-pet/order/[orderNumber]/order-view'

function cardOrder(paymentStatus: string, orderStatus = 'pending') {
  return {
    orderNumber: 'SP-CARD22', paymentMethod: 'card', paymentStatus, orderStatus,
    totalPriceSats: 0, totalUsdCents: 5600, createdAt: new Date().toISOString(), city: 'Austin', state: 'TX', maskedEmail: 'b***@example.com',
    email: 'buyer@example.com', fullName: 'Alice Buyer', devicePriceSats: 0, shippingPriceSats: 0, referralDiscountSats: 0,
    devicePriceUsdCents: 5000, shippingUsdCents: 600, referralDiscountUsdCents: 0, taxUsdCents: 0, refundedUsdCents: null,
    shippingAddress: { line1: '1 Main St', city: 'Austin', state: 'TX', postalCode: '78701' },
    trackingNumber: null, trackingCarrier: null, trackingUrl: null, shippedAt: null,
    paymentRequest: null, paymentHash: null, invoiceExpiresAt: null,
  }
}

beforeEach(() => {
  h.getOrderByNumber.mockReset()
  h.checkPetCardPayment.mockReset()
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as any
})
afterEach(() => {
  vi.useRealTimers()
})

describe('order page: a bank payment clearing', () => {
  it('shows "Payment clearing" with the 3–5 business days copy, and never polls', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    h.getOrderByNumber.mockResolvedValue({ success: true, hasAccess: true, order: cardOrder('processing') })
    render(<OrderView orderNumber="SP-CARD22" accessToken="tok" />)

    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Payment clearing')
    expect(screen.getByTestId('order-subtext')).toHaveTextContent(
      "Bank payments take 3\u20135 business days. We'll email you and ship as soon as it clears."
    )
    // The shimmering status pill
    const pill = screen.getByTestId('order-card').querySelector('.so-shimmer')
    expect(pill).toHaveTextContent('Payment clearing')
    expect(screen.queryByText('Confirming payment')).toBeNull()

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(h.checkPetCardPayment).not.toHaveBeenCalled()
    expect(h.getOrderByNumber).toHaveBeenCalledTimes(1)
  })

  it('confirming a card payment that turns out to be a clearing bank payment: reloads once and stops polling', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    h.getOrderByNumber
      .mockResolvedValueOnce({ success: true, hasAccess: true, order: cardOrder('pending') })
      .mockResolvedValue({ success: true, hasAccess: true, order: cardOrder('processing') })
    h.checkPetCardPayment.mockResolvedValue({ success: true, paid: false, processing: true })
    render(<OrderView orderNumber="SP-CARD22" accessToken="tok" />)

    expect(await screen.findByText('Confirming payment')).toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Payment clearing'))
    expect(h.checkPetCardPayment).toHaveBeenCalledTimes(1)

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(h.checkPetCardPayment).toHaveBeenCalledTimes(1)
  })

  it('a failed bank payment: says so and offers a new order', async () => {
    h.getOrderByNumber.mockResolvedValue({ success: true, hasAccess: true, order: cardOrder('failed', 'cancelled') })
    render(<OrderView orderNumber="SP-CARD22" accessToken="tok" />)
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Payment didn\u2019t go through')
    expect(screen.getByText('Payment failed')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Start a new order' })).toHaveAttribute('href', '/')
  })

  it('without the access token, the public view still shows the clearing status', async () => {
    const { email, fullName, ...rest } = cardOrder('processing') as any
    h.getOrderByNumber.mockResolvedValue({ success: true, hasAccess: false, order: { orderNumber: rest.orderNumber, paymentMethod: 'card', paymentStatus: 'processing', orderStatus: 'pending', totalPriceSats: 0, totalUsdCents: 5600, createdAt: rest.createdAt, city: 'Austin', state: 'TX', maskedEmail: 'b***@example.com' } })
    render(<OrderView orderNumber="SP-CARD22" accessToken={null} />)
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Payment clearing')
  })
})
