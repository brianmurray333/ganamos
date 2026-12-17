import { isAuthorizedCronRequest } from "@/lib/cron-auth"
import { NextRequest, NextResponse } from "next/server"
import { sendEconomyReviewEmail } from "@/lib/economy-review-email"

/**
 * Twice a year (Vercel Cron, Jan 1 and Jul 1): email the admin how bitcoin's
 * price has moved the pet coin economy, with suggested price changes.
 */
async function handle(request: NextRequest) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    const result = await sendEconomyReviewEmail(process.env.ADMIN_EMAIL || "admin@example.com")
    if (!result.success) {
      return NextResponse.json({ error: "Failed to send email", details: result.error }, { status: 500 })
    }
    return NextResponse.json({ success: true, messageId: result.messageId, btcUsd: result.btcUsd })
  } catch (error) {
    console.error("Economy review error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function GET(request: NextRequest) {
  return handle(request)
}

export async function POST(request: NextRequest) {
  return handle(request)
}
