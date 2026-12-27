import { NextResponse } from "next/server"
import { checkPostBroadcastable } from "@/lib/public-broadcast"
import { postToNostr } from "@/lib/nostr"

/**
 * API route to publish a Ganamos post to Nostr
 * Called after a new post is successfully created
 */
export async function POST(request: Request) {
  try {
    const body = await request.json()
    const { title, description, location, city, latitude, longitude, reward, postId, imageUrl } = body

    if (!title || !description || !postId) {
      return NextResponse.json(
        { success: false, error: "Missing required parameters" },
        { status: 400 }
      )
    }

    // Decided from the stored post, not the request: only public posts, and
    // never a kid account's (lib/public-broadcast.ts)
    const decision = await checkPostBroadcastable(postId)
    if (!decision.allowed) {
      console.log(`[NOSTR] Not publishing post ${postId}: ${decision.reason}`)
      return NextResponse.json(
        { success: false, error: "This post isn't published outside Ganamos" },
        { status: decision.status }
      )
    }

    // Publish to Nostr asynchronously
    const result = await postToNostr({
      title,
      description,
      location,
      city,
      latitude,
      longitude,
      reward,
      postId,
      imageUrl
    })

    if (result.success) {
      console.log(`[NOSTR] Successfully published post ${postId} to Nostr`)
      return NextResponse.json({
        success: true,
        eventId: result.eventId,
        relaysPublished: result.relaysPublished
      })
    } else {
      console.error(`[NOSTR] Failed to publish post ${postId}:`, result.error)
      return NextResponse.json(
        { success: false, error: result.error },
        { status: 500 }
      )
    }
  } catch (error) {
    console.error("[NOSTR] Error in publish-post route:", error)
    return NextResponse.json(
      { success: false, error: "Failed to publish to Nostr" },
      { status: 500 }
    )
  }
}

