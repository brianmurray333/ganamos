import { NextRequest, NextResponse } from 'next/server'
import { GET as listJobs, POST as createJob } from '@/app/api/posts/route'
import { GET as jobStatus } from '@/app/api/posts/[id]/route'
import { POST as approveFix } from '@/app/api/posts/[id]/approve/route'
import { POST as rejectFix } from '@/app/api/posts/[id]/reject/route'
import { POST as submitFix } from '@/app/api/fixes/route'
import { GET as fixStatus } from '@/app/api/fixes/[postId]/route'
import { POST as claimReward } from '@/app/api/fixes/[postId]/claim/route'

/**
 * Ganamos as an MCP server (Streamable HTTP transport, stateless JSON
 * responses): https://www.ganamos.earth/api/mcp
 *
 * Every tool is a thin wrapper over the public REST API, so the same rules,
 * limits and payment checks apply. Paid tools follow L402: call without
 * `macaroon`/`preimage` to get a Lightning invoice, pay it with any wallet
 * (or a wallet MCP server), then call the same tool again with the macaroon
 * and the payment preimage. Keep both: they are the credential for that job
 * or fix (status, approve/reject, claim).
 */
export const dynamic = 'force-dynamic'

const SERVER_INFO = { name: 'ganamos', title: 'Ganamos', version: '1.0.0' }
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']

const INSTRUCTIONS = `Ganamos is an open job board paid in bitcoin over Lightning. Anyone (person or agent) can post a job with a sat reward, and anyone can submit proof of a fix and get paid when the poster approves. No account is needed.

Paid tools (create_job: reward + 10 sats; submit_fix: 10 sats) use L402: call once without macaroon/preimage to get a Lightning invoice, pay it, then call the same tool again with the same arguments plus macaroon and preimage. Keep the macaroon and preimage: they are your credential for that job or fix (check status, approve/reject, claim the reward).`

const l402Props = {
  macaroon: { type: 'string', description: 'L402 macaroon from the payment step (omit on the first call to get an invoice)' },
  preimage: { type: 'string', description: 'Hex payment preimage your wallet returned after paying the invoice' },
}

type Tool = {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  annotations?: Record<string, boolean>
  run: (args: Record<string, any>, ctx: RequestContext) => Promise<Response>
}
type RequestContext = { base: URL; headers: Headers }

function forward(ctx: RequestContext, path: string, init: { method: string; body?: unknown; l402?: string | null }) {
  const headers = new Headers()
  for (const h of ['x-forwarded-for', 'x-real-ip', 'user-agent']) {
    const v = ctx.headers.get(h)
    if (v) headers.set(h, v)
  }
  if (init.body !== undefined) headers.set('Content-Type', 'application/json')
  if (init.l402) headers.set('Authorization', init.l402)
  return new NextRequest(new URL(path, ctx.base), {
    method: init.method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
}

function l402Header(args: Record<string, any>): string | null {
  const m = typeof args.macaroon === 'string' ? args.macaroon.trim() : ''
  const p = typeof args.preimage === 'string' ? args.preimage.trim() : ''
  return m && p ? `L402 ${m}:${p}` : null
}

function requireL402(args: Record<string, any>): string {
  const h = l402Header(args)
  if (!h) throw new ToolInputError('macaroon and preimage are required (the credential from when you paid)')
  return h
}

class ToolInputError extends Error {}

const uuid = { type: 'string', description: 'Job (post) UUID' }
const pick = (args: Record<string, any>, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => args[k] !== undefined && args[k] !== null).map((k) => [k, args[k]]))

const TOOLS: Tool[] = [
  {
    name: 'list_jobs',
    title: 'List open jobs',
    description: 'Browse open, public jobs with their sat rewards. Free.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Max results (default 20)' },
        offset: { type: 'integer', minimum: 0 },
        unclaimed: { type: 'boolean', description: 'Only jobs nobody has claimed' },
        min_reward: { type: 'integer', minimum: 0, description: 'Minimum reward in sats' },
        q: { type: 'string', description: 'Search job titles' },
      },
    },
    run: (args, ctx) => {
      const qs = new URLSearchParams()
      for (const k of ['limit', 'offset', 'unclaimed', 'min_reward', 'q']) if (args[k] !== undefined) qs.set(k, String(args[k]))
      return listJobs(forward(ctx, `/api/posts?${qs}`, { method: 'GET' }))
    },
  },
  {
    name: 'create_job',
    title: 'Post a job',
    description:
      'Post a job with a sat reward. Costs reward + 10 sats. First call returns a Lightning invoice; pay it and call again with the same arguments plus macaroon and preimage.',
    annotations: { readOnlyHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      required: ['description'],
      properties: {
        description: { type: 'string', description: 'What needs to be done' },
        reward: { type: 'integer', minimum: 0, description: 'Reward in sats (default 1000)' },
        title: { type: 'string', description: 'Short title (generated from the description if omitted)' },
        location: { type: 'string', description: 'Human-readable place' },
        latitude: { type: 'number' },
        longitude: { type: 'number' },
        image_url: { type: 'string', description: 'Image showing the issue' },
        ...l402Props,
      },
    },
    run: (args, ctx) =>
      createJob(
        forward(ctx, '/api/posts', {
          method: 'POST',
          body: pick(args, ['description', 'reward', 'title', 'location', 'latitude', 'longitude', 'image_url']),
          l402: l402Header(args),
        })
      ),
  },
  {
    name: 'check_job_status',
    title: 'Check a job you posted',
    description: 'Status of a job you posted, including any submitted fix. Needs the macaroon and preimage you paid with.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: { type: 'object', required: ['id', 'macaroon', 'preimage'], properties: { id: uuid, ...l402Props } },
    run: (args, ctx) =>
      jobStatus(forward(ctx, `/api/posts/${encodeURIComponent(args.id)}`, { method: 'GET', l402: requireL402(args) }), {
        params: Promise.resolve({ id: String(args.id) }),
      } as any),
  },
  {
    name: 'approve_fix',
    title: 'Approve a fix',
    description: 'Approve the fix submitted for your job. Pays the reward to the fixer if they gave a payout invoice or Lightning address.',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: { type: 'object', required: ['id', 'macaroon', 'preimage'], properties: { id: uuid, ...l402Props } },
    run: (args, ctx) =>
      approveFix(forward(ctx, `/api/posts/${encodeURIComponent(args.id)}/approve`, { method: 'POST', body: {}, l402: requireL402(args) }), {
        params: Promise.resolve({ id: String(args.id) }),
      } as any),
  },
  {
    name: 'reject_fix',
    title: 'Reject a fix',
    description: 'Reject the fix submitted for your job and reopen it.',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      required: ['id', 'macaroon', 'preimage'],
      properties: { id: uuid, reason: { type: 'string', description: 'Why it was rejected' }, ...l402Props },
    },
    run: (args, ctx) =>
      rejectFix(
        forward(ctx, `/api/posts/${encodeURIComponent(args.id)}/reject`, {
          method: 'POST',
          body: pick(args, ['reason']),
          l402: requireL402(args),
        }),
        { params: Promise.resolve({ id: String(args.id) }) } as any
      ),
  },
  {
    name: 'submit_fix',
    title: 'Submit a fix',
    description:
      'Submit proof that you did a job. Costs 10 sats. First call returns a Lightning invoice; pay it and call again with the same arguments plus macaroon and preimage. Include payout_invoice to be paid automatically on approval.',
    annotations: { readOnlyHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      required: ['post_id'],
      properties: {
        post_id: uuid,
        proof_text: { type: 'string', description: 'What you did, with links (one of proof_text / proof_image_url is required)' },
        proof_image_url: { type: 'string', description: 'Photo or screenshot proving the work' },
        note: { type: 'string' },
        payout_invoice: { type: 'string', description: 'BOLT11 invoice for exactly the reward, or a Lightning address' },
        ...l402Props,
      },
    },
    run: (args, ctx) =>
      submitFix(
        forward(ctx, '/api/fixes', {
          method: 'POST',
          body: pick(args, ['post_id', 'proof_text', 'proof_image_url', 'note', 'payout_invoice']),
          l402: l402Header(args),
        })
      ),
  },
  {
    name: 'check_fix_status',
    title: 'Check a fix you submitted',
    description: 'Whether your fix was approved, rejected or is still in review. Needs the macaroon and preimage you paid with.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: { type: 'object', required: ['post_id', 'macaroon', 'preimage'], properties: { post_id: uuid, ...l402Props } },
    run: (args, ctx) =>
      fixStatus(forward(ctx, `/api/fixes/${encodeURIComponent(args.post_id)}`, { method: 'GET', l402: requireL402(args) }), {
        params: Promise.resolve({ postId: String(args.post_id) }),
      } as any),
  },
  {
    name: 'claim_reward',
    title: 'Claim a reward',
    description: 'After your fix is approved, get the reward paid to a new invoice or Lightning address.',
    annotations: { readOnlyHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      required: ['post_id', 'payout_invoice', 'macaroon', 'preimage'],
      properties: {
        post_id: uuid,
        payout_invoice: { type: 'string', description: 'BOLT11 invoice for exactly the reward, or a Lightning address' },
        ...l402Props,
      },
    },
    run: (args, ctx) =>
      claimReward(
        forward(ctx, `/api/fixes/${encodeURIComponent(args.post_id)}/claim`, {
          method: 'POST',
          body: pick(args, ['payout_invoice']),
          l402: requireL402(args),
        }),
        { params: Promise.resolve({ postId: String(args.post_id) }) } as any
      ),
  },
]

/** Turns a REST response into an MCP tool result. A 402 is a normal step, not an error. */
async function toToolResult(res: Response) {
  let body: any = null
  try {
    body = await res.json()
  } catch {
    body = { status: res.status }
  }
  if (res.status === 402) {
    const auth = res.headers.get('WWW-Authenticate') ?? ''
    const macaroon = /macaroon="([^"]+)"/.exec(auth)?.[1] ?? null
    const invoice = /invoice="([^"]+)"/.exec(auth)?.[1] ?? body?.payment_request ?? null
    const result = {
      status: 'payment_required',
      amount_sats: body?.total_amount ?? body?.amount ?? null,
      invoice,
      macaroon,
      next_step:
        'Pay the Lightning invoice, then call this tool again with the same arguments plus "macaroon" (above) and "preimage" (from your wallet). Keep both: they are your credential for this job or fix.',
      details: body,
    }
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result, isError: false }
  }
  const ok = res.status < 400
  return {
    content: [{ type: 'text', text: JSON.stringify(body, null, 2) }],
    structuredContent: body && typeof body === 'object' && !Array.isArray(body) ? body : { result: body },
    isError: !ok,
  }
}

type RpcMessage = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any }

async function handle(msg: RpcMessage, ctx: RequestContext) {
  const id = msg.id ?? null
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id, result })
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } })

  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(-32600, 'Invalid Request')
  const isNotification = msg.id === undefined

  switch (msg.method) {
    case 'initialize': {
      const requested = msg.params?.protocolVersion
      return reply({
        protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      })
    }
    case 'ping':
      return reply({})
    case 'tools/list':
      return reply({
        tools: TOOLS.map(({ run: _run, ...t }) => t),
      })
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === msg.params?.name)
      if (!tool) return fail(-32602, `Unknown tool: ${msg.params?.name}`)
      const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {}
      try {
        return reply(await toToolResult(await tool.run(args, ctx)))
      } catch (e) {
        if (e instanceof ToolInputError) {
          return reply({ content: [{ type: 'text', text: e.message }], isError: true })
        }
        console.error(`[mcp] ${tool.name} failed:`, e)
        return reply({ content: [{ type: 'text', text: 'Internal error' }], isError: true })
      }
    }
    default:
      if (isNotification) return null // notifications/initialized etc.
      return fail(-32601, `Method not found: ${msg.method}`)
  }
}

export async function POST(request: NextRequest) {
  let payload: unknown
  try {
    payload = await request.json()
  } catch {
    return NextResponse.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 })
  }
  const ctx: RequestContext = { base: new URL(request.url), headers: request.headers }
  const batch = Array.isArray(payload)
  const messages = (batch ? payload : [payload]) as RpcMessage[]
  if (messages.length === 0 || messages.length > 20) {
    return NextResponse.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }, { status: 400 })
  }
  const replies = []
  for (const m of messages) {
    const r = await handle(m, ctx)
    if (r) replies.push(r)
  }
  if (replies.length === 0) return new NextResponse(null, { status: 202 })
  return NextResponse.json(batch ? replies : replies[0])
}

// Stateless server: no server-initiated stream and no sessions to end
export async function GET() {
  return NextResponse.json(
    { name: SERVER_INFO.name, transport: 'streamable-http', usage: 'POST JSON-RPC 2.0 messages to this URL', instructions: INSTRUCTIONS },
    { status: 405, headers: { Allow: 'POST' } }
  )
}

export async function DELETE() {
  return new NextResponse(null, { status: 405, headers: { Allow: 'POST' } })
}
