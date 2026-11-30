/**
 * /api/mcp: JSON-RPC over Streamable HTTP, wrapping the public REST API.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const createJob = vi.fn()
const listJobs = vi.fn()
const jobStatus = vi.fn()
vi.mock('@/app/api/posts/route', () => ({ GET: (...a: unknown[]) => listJobs(...a), POST: (...a: unknown[]) => createJob(...a) }))
vi.mock('@/app/api/posts/[id]/route', () => ({ GET: (...a: unknown[]) => jobStatus(...a) }))
vi.mock('@/app/api/posts/[id]/approve/route', () => ({ POST: vi.fn() }))
vi.mock('@/app/api/posts/[id]/reject/route', () => ({ POST: vi.fn() }))
vi.mock('@/app/api/fixes/route', () => ({ POST: vi.fn() }))
vi.mock('@/app/api/fixes/[postId]/route', () => ({ GET: vi.fn() }))
vi.mock('@/app/api/fixes/[postId]/claim/route', () => ({ POST: vi.fn() }))

import { POST, GET } from '@/app/api/mcp/route'

const rpc = (body: unknown, headers: Record<string, string> = {}) =>
  POST(new NextRequest('https://www.ganamos.earth/api/mcp', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers } }))

beforeEach(() => vi.clearAllMocks())

describe('/api/mcp', () => {
  it('initializes with the requested protocol version', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } })
    const body = await res.json()
    expect(body.result).toMatchObject({ protocolVersion: '2025-03-26', serverInfo: { name: 'ganamos' }, capabilities: { tools: {} } })
  })

  it('acknowledges notifications with 202 and no body', async () => {
    const res = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })
    expect(res.status).toBe(202)
  })

  it('lists the job tools with input schemas', async () => {
    const body = await (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()
    const names = body.result.tools.map((t: any) => t.name)
    expect(names).toEqual(['list_jobs', 'create_job', 'check_job_status', 'approve_fix', 'reject_fix', 'submit_fix', 'check_fix_status', 'claim_reward'])
    for (const t of body.result.tools) {
      expect(t.inputSchema.type).toBe('object')
      expect(t).not.toHaveProperty('run')
    }
  })

  it('list_jobs forwards filters to GET /api/posts', async () => {
    listJobs.mockResolvedValue(NextResponse.json({ posts: [], total: 0 }))
    const body = await (await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_jobs', arguments: { unclaimed: true, limit: 5 } } })).json()
    const req = listJobs.mock.calls[0][0] as NextRequest
    expect(req.nextUrl.pathname).toBe('/api/posts')
    expect(req.nextUrl.searchParams.get('unclaimed')).toBe('true')
    expect(req.nextUrl.searchParams.get('limit')).toBe('5')
    expect(body.result.isError).toBe(false)
  })

  it('create_job without payment returns the invoice and macaroon as a normal step', async () => {
    createJob.mockResolvedValue(
      NextResponse.json(
        { error: 'Payment required to post job', total_amount: 1010, payment_request: 'lnbc1010' },
        { status: 402, headers: { 'WWW-Authenticate': 'L402 macaroon="MAC", invoice="lnbc1010"' } }
      )
    )
    const body = await (await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'create_job', arguments: { description: 'Fix bench', reward: 1000 } } }, { 'x-forwarded-for': '1.2.3.4' })).json()
    expect(body.result.isError).toBe(false)
    expect(body.result.structuredContent).toMatchObject({ status: 'payment_required', amount_sats: 1010, invoice: 'lnbc1010', macaroon: 'MAC' })
    const req = createJob.mock.calls[0][0] as NextRequest
    expect(req.headers.get('authorization')).toBeNull()
    expect(req.headers.get('x-forwarded-for')).toBe('1.2.3.4') // per-IP limits still apply
    expect(await req.json()).toEqual({ description: 'Fix bench', reward: 1000 })
  })

  it('create_job with macaroon and preimage sends the L402 header', async () => {
    createJob.mockResolvedValue(NextResponse.json({ success: true, post_id: 'p1' }, { status: 201 }))
    await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'create_job', arguments: { description: 'x', macaroon: 'MAC', preimage: 'abcd' } } })
    const req = createJob.mock.calls[0][0] as NextRequest
    expect(req.headers.get('authorization')).toBe('L402 MAC:abcd')
    expect(await req.json()).toEqual({ description: 'x' }) // credentials never go in the body
  })

  it('credential-only tools refuse to run without macaroon and preimage', async () => {
    const body = await (await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'check_job_status', arguments: { id: 'p1' } } })).json()
    expect(body.result.isError).toBe(true)
    expect(jobStatus).not.toHaveBeenCalled()
  })

  it('reports unknown tools and methods as JSON-RPC errors', async () => {
    expect((await (await rpc({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'nope' } })).json()).error.code).toBe(-32602)
    expect((await (await rpc({ jsonrpc: '2.0', id: 8, method: 'resources/list' })).json()).error.code).toBe(-32601)
  })

  it('rejects malformed JSON and does not offer a GET stream', async () => {
    const bad = await POST(new NextRequest('https://www.ganamos.earth/api/mcp', { method: 'POST', body: '{', headers: { 'Content-Type': 'application/json' } }))
    expect(bad.status).toBe(400)
    expect((await GET()).status).toBe(405)
  })
})
