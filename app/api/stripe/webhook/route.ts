import { NextRequest, NextResponse } from "next/server"
import Stripe from "stripe"
import { createServerSupabaseClient } from "@/lib/supabase"
import { processStripeEvent } from "@/lib/pet-card-checkout"
import { getStripe, stripeWebhookSecret } from "@/lib/stripe"

/**
 * Stripe webhook for Satoshi Pet card payments. Configure the endpoint at
 * https://www.ganamos.earth/api/stripe/webhook (the bare domain redirects, and
 * Stripe doesn't follow redirects) with the events in HANDLED_STRIPE_EVENTS.
 *
 * Every request must carry a valid Stripe-Signature for the raw body. With no
 * STRIPE_WEBHOOK_SECRET set, every request is refused; there is no unsigned
 * fallback. A verified event is applied once (lib/pet-card-checkout.ts); a
 * failure answers 500 so Stripe retries. Raw bodies are never logged.
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 512 * 1024

export async function POST(request: NextRequest) {
  const secret = stripeWebhookSecret()
  if (!secret) {
    console.error("[stripe] Webhook refused: STRIPE_WEBHOOK_SECRET is not set")
    return NextResponse.json({ error: "Not configured" }, { status: 503 })
  }
  const signature = request.headers.get("stripe-signature")
  if (!signature) return NextResponse.json({ error: "Missing signature" }, { status: 400 })

  const body = await request.text()
  if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 })
  }

  let event: Stripe.Event
  try {
    // Static helper: verifying a signature needs no API key
    event = Stripe.webhooks.constructEvent(body, signature, secret)
  } catch {
    console.warn("[stripe] Webhook signature check failed")
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 })
  }

  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SECRET_API_KEY) {
    console.error("[stripe] Webhook: database configuration missing")
    return NextResponse.json({ error: "Not configured" }, { status: 500 })
  }

  try {
    const supabase = createServerSupabaseClient({ supabaseKey: process.env.SUPABASE_SECRET_API_KEY })
    // The Stripe client finds the order of a refund or dispute that arrives before its payment is recorded
    const { outcome } = await processStripeEvent(supabase, event, getStripe())
    console.log(`[stripe] ${event.type} ${event.id}: ${outcome}`)
    return NextResponse.json({ received: true })
  } catch (e) {
    console.error(`[stripe] Failed to process ${event.type} ${event.id}:`, e instanceof Error ? e.message : e)
    return NextResponse.json({ error: "Processing failed" }, { status: 500 })
  }
}
