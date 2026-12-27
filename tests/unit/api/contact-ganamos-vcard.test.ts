/**
 * GET /api/contact/ganamos: the Ganamos contact card (vCard 3.0), and the
 * phone number formatting used next to it.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { GET } from '@/app/api/contact/ganamos/route'
import { buildGanamosVCard } from '@/lib/ganamos-vcard'
import { GANAMOS_CONTACT_PHOTO_PNG_BASE64 } from '@/lib/ganamos-contact-photo'
import { formatPhoneForDisplay, smsHref } from '@/lib/phone-display'

const saved = process.env.TWILIO_FROM_NUMBER
afterEach(() => {
  if (saved === undefined) delete process.env.TWILIO_FROM_NUMBER
  else process.env.TWILIO_FROM_NUMBER = saved
})

/** Unfolds RFC 2425 continuation lines */
const unfold = (s: string) => s.replace(/\r\n /g, '')

describe('GET /api/contact/ganamos', () => {
  it('serves ganamos.vcf with the name, number, website and icon', async () => {
    process.env.TWILIO_FROM_NUMBER = '+15713434293'
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/^text\/vcard/)
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="ganamos.vcf"')
    expect(res.headers.get('cache-control')).toMatch(/public, max-age=\d+/)
    const body = await res.text()
    expect(body.length).toBeLessThan(100_000)
    const lines = unfold(body).split('\r\n')
    expect(lines[0]).toBe('BEGIN:VCARD')
    expect(lines).toContain('VERSION:3.0')
    expect(lines).toContain('FN:Ganamos!')
    expect(lines).toContain('N:Ganamos!;;;;')
    expect(lines.some((l) => l.startsWith('ORG:'))).toBe(false)
    expect(lines).toContain('TEL;TYPE=CELL:+15713434293')
    expect(lines).toContain('URL:https://www.ganamos.earth')
    expect(lines).toContain(`PHOTO;ENCODING=b;TYPE=PNG:${GANAMOS_CONTACT_PHOTO_PNG_BASE64}`)
    expect(lines.filter(Boolean).at(-1)).toBe('END:VCARD')
    // Folded to 75 characters a line
    for (const raw of body.split('\r\n')) expect(raw.length).toBeLessThanOrEqual(75)
  })

  it('404s when the Ganamos number is not configured', async () => {
    delete process.env.TWILIO_FROM_NUMBER
    const res = await GET()
    expect(res.status).toBe(404)
  })

  it('embeds a real PNG', () => {
    const png = Buffer.from(GANAMOS_CONTACT_PHOTO_PNG_BASE64, 'base64')
    expect(png.subarray(1, 4).toString()).toBe('PNG')
    expect(png.readUInt32BE(16)).toBe(256) // width
    expect(png.readUInt32BE(20)).toBe(256) // height
  })

  it('keeps only digits and + in the number', () => {
    expect(unfold(buildGanamosVCard(' +1 (571) 343-4293 '))).toContain('TEL;TYPE=CELL:+15713434293\r\n')
  })
})

describe('formatPhoneForDisplay', () => {
  it('formats North American numbers', () => {
    expect(formatPhoneForDisplay('+15713434293')).toBe('(571) 343-4293')
    expect(formatPhoneForDisplay('15713434293')).toBe('(571) 343-4293')
    expect(formatPhoneForDisplay('5713434293')).toBe('(571) 343-4293')
  })
  it('leaves other numbers alone', () => {
    expect(formatPhoneForDisplay('+447700900123')).toBe('+447700900123')
    expect(formatPhoneForDisplay('12345')).toBe('12345')
    expect(formatPhoneForDisplay(null)).toBe('')
  })
  it('builds sms: links', () => {
    expect(smsHref('+1 (571) 343-4293')).toBe('sms:+15713434293')
    expect(smsHref('5713434293')).toBe('sms:5713434293')
  })
})
