/**
 * @vitest-environment jsdom
 *
 * "Pay with…" for a Lightning invoice: River first; apps without an invoice
 * link get the invoice copied and steps to paste it; Cash App opens with it.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { PayWithWalletSheet, WALLET_APPS } from '@/components/pay-with-wallet-sheet'

const INVOICE = 'lnbc10u1ptestinvoice'
let writeText: ReturnType<typeof vi.fn>

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as any
  writeText = vi.fn().mockResolvedValue(undefined)
  Object.assign(navigator, { clipboard: { writeText } })
})

describe('PayWithWalletSheet', () => {
  it('lists River first and leaves out Robinhood (it cannot pay Lightning)', () => {
    render(<PayWithWalletSheet open onOpenChange={vi.fn()} invoice={INVOICE} />)
    const names = screen.getAllByRole('listitem').map((li) => li.textContent || '')
    expect(names[0]).toContain('River')
    expect(names.join(' ')).not.toMatch(/Robinhood/)
    expect(WALLET_APPS.map((a) => a.name)).toEqual(['River', 'Cash App', 'Coinbase', 'Strike'])
  })

  it('River: copies the invoice and says where to paste it', async () => {
    render(<PayWithWalletSheet open onOpenChange={vi.fn()} invoice={INVOICE} />)
    fireEvent.click(screen.getByRole('button', { name: /River/ }))
    expect(await screen.findByText('Open River, tap Send, and paste.')).toBeInTheDocument()
    expect(writeText).toHaveBeenCalledWith(INVOICE)
    expect(screen.getByText(/Copied/)).toBeInTheDocument()
  })

  it('Cash App and other wallets get the invoice in their link', () => {
    expect(WALLET_APPS.find((a) => a.id === 'cashapp')!.payLink!(INVOICE)).toBe(`https://cash.app/launch/lightning/${INVOICE}`)
    render(<PayWithWalletSheet open onOpenChange={vi.fn()} invoice={INVOICE} />)
    const other = screen.getByRole('link', { name: /Another Lightning wallet/ })
    expect(other).toHaveAttribute('href', `lightning:${INVOICE}`)
  })
})
