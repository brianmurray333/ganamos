import { getPublicPostPreview } from "@/lib/post-preview"
import { loadImage, renderPostCard } from "@/lib/og-post-card"

/**
 * Link-preview image for a post (1200x630): the post's photo, title, reward
 * and place, or before/after photos once it's fixed. Private posts (group,
 * family, assigned) and unknown ids get the generic Ganamos card, with no
 * details. See lib/post-preview.ts and lib/og-post-card.tsx.
 */
export const runtime = "edge"

export async function GET(req: Request, { params }: { params: { id: string } }) {
  const origin = new URL(req.url).origin
  const post = await getPublicPostPreview(params.id, { withImages: true, timeoutMs: 4000 })
  const [before, after] = await Promise.all([
    loadImage(post?.imageUrl ?? null),
    loadImage(post?.fixed ? post.fixedImageUrl : null),
  ])
  return renderPostCard(post, { origin, before, after })
}
