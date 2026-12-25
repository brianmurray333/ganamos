import { describe, it, expect } from 'vitest'
import { renderOrderShippedEmail } from '@/lib/pet-order-shipping'
import { renderEmail } from '@/lib/email-layout'
import { normalizeTrackingNumber, trackingUrl } from '@/lib/pet-order-shipping-shared'

const base = {
  id: 'o1',
  order_number: 'SP-ABC234',
  email: 'buyer@example.com',
  full_name: 'Sam <b>Buyer</b>',
  access_token: 'f'.repeat(64),
  order_status: 'shipped',
}

describe('renderOrderShippedEmail', () => {
  it('with tracking: order number, carrier, USPS tracking link, order button, setup and support', () => {
    const { subject, html } = renderOrderShippedEmail({ ...base, tracking_number: '9400111899223', tracking_carrier: 'USPS' })
    expect(subject).toBe('Your Satoshi Pet is on its way! 🐾')
    expect(html).toContain('Your Satoshi Pet is on its way!')
    expect(html).toContain('Hello Sam,')
    expect(html).toContain('SP-ABC234')
    expect(html).toContain('USPS')
    expect(html).toContain('href="https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223"')
    expect(html).toContain(`href="https://satoshipet.com/order/SP-ABC234?t=${'f'.repeat(64)}"`)
    expect(html).toContain('View your order')
    expect(html).toContain('href="https://satoshipet.com/setup"')
    expect(html).toContain('mailto:support@ganamos.earth')
    // No delivery-time promise
    expect(html).not.toMatch(/business days|arrive (by|in|within)|\d+\s*days/i)
  })

  it('without tracking: no tracking row or link, the rest is there', () => {
    const { html } = renderOrderShippedEmail({ ...base, tracking_number: null, tracking_carrier: null })
    expect(html).toContain('SP-ABC234')
    expect(html).not.toContain('Tracking')
    expect(html).not.toContain('tools.usps.com')
    expect(html).toContain('View your order')
    expect(html).toContain('https://satoshipet.com/setup')
    expect(html).toContain('support@ganamos.earth')
  })

  it('escapes names and shows a number without a link for carrier "Other"', () => {
    const { html } = renderOrderShippedEmail({ ...base, full_name: '<img src=x>', tracking_number: 'ABC-1', tracking_carrier: 'Other' })
    expect(html).not.toContain('<img src=x>')
    expect(html).toContain('ABC-1')
    expect(html).not.toContain('tLabels=')
  })
})

describe('Satoshi Pet branding', () => {
  it('uses the hosted Satoshi Pet logo and store colours, not the Ganamos band', () => {
    const { html } = renderOrderShippedEmail({ ...base, tracking_number: null })
    expect(html).toContain('src="https://www.ganamos.earth/email/satoshipet-logo.png"')
    expect(html).toContain('alt="SatoshiPet"')
    expect(html).toContain('href="https://satoshipet.com"')
    expect(html).toContain('background:#FFF7E8')
    expect(html).toContain('background:#f7931a')
    expect(html).not.toContain('logo-wordmark.png')
  })

  it('leaves other emails on the Ganamos brand', () => {
    const html = renderEmail({ title: 'Bitcoin Received', button: { label: 'Open', href: 'https://www.ganamos.earth' } })
    expect(html).toContain('https://www.ganamos.earth/email/logo-wordmark.png')
    expect(html).toContain('background:#16a34a')
    expect(html).not.toContain('satoshipet-logo.png')
  })
})

describe('tracking helpers', () => {
  it('builds carrier links', () => {
    expect(trackingUrl('USPS', '94001')).toBe('https://tools.usps.com/go/TrackConfirmAction?tLabels=94001')
    expect(trackingUrl(null, '94001')).toContain('tools.usps.com')
    expect(trackingUrl('UPS', '1Z9')).toBe('https://www.ups.com/track?tracknum=1Z9')
    expect(trackingUrl('Other', '1')).toBeNull()
    expect(trackingUrl('USPS', null)).toBeNull()
  })

  it('normalizes tracking numbers', () => {
    expect(normalizeTrackingNumber(' 9400 1000 ')).toEqual({ ok: true, value: '94001000' })
    expect(normalizeTrackingNumber('')).toEqual({ ok: true, value: null })
    expect(normalizeTrackingNumber('a"b').ok).toBe(false)
    expect(normalizeTrackingNumber('9'.repeat(61)).ok).toBe(false)
  })
})
