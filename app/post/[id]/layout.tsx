import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { getPublicPostPreview, getSharedPostPreview, PREVIEW_BOT_UA } from '@/lib/post-preview'
import { PREVIEW_TOKEN_HEADER, verifyPostPreviewToken } from '@/lib/post-share-link'

type Props = {
  params: { id: string }
  children: React.ReactNode
}

// Link previews. People navigating get static metadata (no database call, so
// navigation stays instant). Link-preview crawlers (iMessage, Slack, X, ...)
// get the post's own title, reward and place. The preview image comes from
// /api/og/post/[id] either way. Only public posts get details: group, family
// and assigned posts get the generic card (lib/post-preview.ts), unless the
// link carries a valid share token (?p=, lib/post-share-link.ts, e.g. the
// texted-chore confirmation): then the title and reward only.
export async function generateMetadata({ params }: { params: { id: string } }): Promise<Metadata> {
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL ||
                  (process.env.NODE_ENV === 'production' ? 'https://www.ganamos.earth' : 'http://localhost:3457')
  const url = `${baseUrl}/post/${params.id}`
  const h = headers()
  const rawToken = h.get(PREVIEW_TOKEN_HEADER)
  const token = rawToken && (await verifyPostPreviewToken(params.id, rawToken)) ? rawToken : null
  const image = `${baseUrl}/api/og/post/${encodeURIComponent(params.id)}${token ? `?p=${token}` : ''}`

  let title = 'Fix issues. Earn bitcoin.'
  let description = 'Post a job with a reward in sats. Whoever fixes it gets paid.'
  let alt = 'Ganamos - Fix issues, earn Bitcoin'
  const ua = h.get('user-agent') || ''
  if (PREVIEW_BOT_UA.test(ua)) {
    const post = await getPublicPostPreview(params.id)
    const shared = !post && token ? await getSharedPostPreview(params.id) : null
    if (shared) {
      // A shared private job: what it is and what it pays, nothing else
      const sats = `${shared.reward.toLocaleString('en-US')} sats`
      title = shared.title
      description = shared.fixed ? `Done and paid ${sats} on Ganamos.` : `A job on Ganamos for ${sats}.`
      alt = `${shared.title}: ${shared.fixed ? 'earned' : 'reward'} ${sats}`
    } else if (post) {
      const sats = `${post.reward.toLocaleString('en-US')} sats`
      title = post.title
      description = post.fixed
        ? `Fixed${post.place ? ` in ${post.place}` : ''} and paid ${sats} on Ganamos.`
        : `Earn ${sats} for fixing this${post.place ? ` in ${post.place}` : ''}. Post jobs, fix your community, get paid in Bitcoin.`
      alt = `${post.title}: ${post.fixed ? 'fixed, earned' : 'reward'} ${sats}${post.place ? `, ${post.place}` : ''}`
    }
  }

  return {
    title: `${title} | Ganamos!`,
    description,
    openGraph: {
      title,
      description,
      url,
      siteName: 'Ganamos!',
      images: [{ url: image, width: 1200, height: 630, alt }],
      locale: 'en_US',
      type: 'website',
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [image],
    },
    alternates: {
      canonical: url,
    },
  }
}

export default function PostLayout({ children }: Props) {
  return <>{children}</>
}

