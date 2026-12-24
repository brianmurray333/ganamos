import { getPublicPostPreview, getSharedPostPreview } from "@/lib/post-preview"
import { verifyPostPreviewToken } from "@/lib/post-share-link"
import { loadImage, renderPostCard } from "@/lib/og-post-card"

/**
 * Link-preview image for a post (1200x630): the post's photo, title, reward
 * and place, or before/after photos once it's fixed. Private posts (group,
 * family, assigned) and unknown ids get the generic Ganamos card, with no
 * details, unless ?p= is a valid share token (lib/post-share-link.ts): then
 * the title and reward only, no photo or place. See lib/post-preview.ts and
 * lib/og-post-card.tsx.
 */
export const runtime = "edge"

export async function GET(req: Request, { params }: { params: { id: string } }) {
  const origin = new URL(req.url).origin
  const token = new URL(req.url).searchParams.get("p")
  const post =
    (await getPublicPostPreview(params.id, { withImages: true, timeoutMs: 4000 })) ??
    ((await verifyPostPreviewToken(params.id, token)) ? await getSharedPostPreview(params.id, { timeoutMs: 4000 }) : null)
  const [before, after] = await Promise.all([
    loadImage(post?.imageUrl ?? null),
    loadImage(post?.fixed ? post.fixedImageUrl : null),
  ])
  return renderPostCard(post, { origin, before, after })
}
