import { NextRequest, NextResponse } from "next/server"
import { parsePetKind, parseStickerArt } from "@/lib/pet-stickers"
import { renderStickerGif } from "@/lib/pet-stickers/render"

export const runtime = "nodejs"

// 9 pets x 8 pictures at most; each is drawn once per server instance
const cache = new Map<string, Buffer>()

/**
 * GET /api/pet-sticker?pet=dog&s=ma: a pet sticker as an animated GIF, for the
 * "Ask for more jobs" email. Public (email clients fetch it without a login)
 * and holds nothing about anyone: only the pet kind and sticker, both checked
 * against fixed lists.
 */
export async function GET(request: NextRequest) {
  const pet = parsePetKind(request.nextUrl.searchParams.get("pet"))
  const art = parseStickerArt(request.nextUrl.searchParams.get("s"))
  if (!pet || !art) return NextResponse.json({ error: "Unknown sticker" }, { status: 404 })

  const key = `${pet}:${art}`
  let gif = cache.get(key)
  if (!gif) {
    gif = renderStickerGif(pet, art)
    cache.set(key, gif)
  }
  return new NextResponse(new Uint8Array(gif), {
    headers: {
      "Content-Type": "image/gif",
      "Cache-Control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=604800",
    },
  })
}
