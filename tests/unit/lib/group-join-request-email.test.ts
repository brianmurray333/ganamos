/**
 * sendGroupJoinRequestEmail (lib/transaction-emails.ts): the admin's email
 * names the requester in the subject and says it in one line.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/email', () => ({ sendEmail: vi.fn(async () => ({ success: true })) }))

import { sendGroupJoinRequestEmail } from '@/lib/transaction-emails'
import { sendEmail } from '@/lib/email'

const send = (over: Partial<Parameters<typeof sendGroupJoinRequestEmail>[0]> = {}) =>
  sendGroupJoinRequestEmail({
    toEmail: 'brian@example.com',
    adminName: 'Brian Murray',
    requesterName: 'Ben Hejna',
    groupName: 'MurHejna',
    groupId: 'g-1',
    date: new Date('2026-12-23T10:00:00Z'),
    ...over,
  })
const last = () => {
  const [to, subject, html] = vi.mocked(sendEmail).mock.calls.at(-1)!
  return { to, subject, html }
}

beforeEach(() => vi.mocked(sendEmail).mockClear())

describe('sendGroupJoinRequestEmail', () => {
  it('names the requester in the subject', async () => {
    await send()
    expect(last().to).toBe('brian@example.com')
    expect(last().subject).toBe('Ben Hejna wants to join MurHejna')
  })

  it('is short: a title, one line and Review', async () => {
    await send()
    const { html } = last()
    expect(html).toContain('Ben wants to join</h1>')
    expect(html).toContain('<strong>Ben Hejna</strong> asked to join <strong>MurHejna</strong>.')
    expect(html).toContain('>Review<')
    expect(html).toContain('/groups/g-1')
    expect(html).not.toContain('Requested By')
    expect(html).not.toContain('Hello')
  })

  it('escapes names in the HTML and keeps the subject on one line', async () => {
    await send({ requesterName: 'Eve <b>Bad</b>\r\nBcc: x@evil.test', groupName: 'Club\n<i>&</i>' })
    const { subject, html } = last()
    expect(subject).not.toMatch(/[\r\n]/)
    expect(subject).toBe('Eve <b>Bad</b> Bcc: x@evil.test wants to join Club <i>&</i>')
    expect(html).not.toContain('<b>Bad</b>')
    expect(html).not.toContain('<i>&</i>')
    expect(html).toContain('Eve &lt;b&gt;Bad&lt;/b&gt; Bcc: x@evil.test')
    expect(html).toContain('Club &lt;i&gt;&amp;&lt;/i&gt;')
  })

  it('falls back to “Someone” without a name', async () => {
    await send({ requesterName: '  ' })
    expect(last().subject).toBe('Someone wants to join MurHejna')
  })
})
