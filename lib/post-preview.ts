import { createClient } from "@supabase/supabase-js"

/**
 * Public details of a post for link previews (Open Graph). Uses the anon key
 * with no session, so the database's own row-level security decides what is
 * visible, and also filters to public posts explicitly: group, family and
 * assigned posts (and deleted ones) never get a detailed preview.
 */
export type PostPreview = {
  title: string
  reward: number
  fixed: boolean
  underReview: boolean
  place: string | null
  imageUrl: string | null
  fixedImageUrl: string | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function getPublicPostPreview(
  id: string,
  { withImages = false, timeoutMs = 2500 }: { withImages?: boolean; timeoutMs?: number } = {},
): Promise<PostPreview | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key || !UUID.test(id)) return null
  try {
    const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
    const cols = "title, reward, fixed, under_review, locality, location" + (withImages ? ", image_url, fixed_image_url" : "")
    const { data, error } = await supabase
      .from("posts")
      .select(cols)
      .eq("id", id)
      .is("group_id", null)
      .is("assigned_to", null)
      .is("deleted_at", null)
      .abortSignal(AbortSignal.timeout(timeoutMs))
      .maybeSingle()
    if (error || !data) return null
    const p = data as unknown as Record<string, unknown>
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null)
    // A place name only, like the post cards show (first part of the location,
    // never a street address or coordinates)
    const loc = str(p.location)
    const firstPart = loc && !/^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(loc) ? loc.split(",")[0].trim() : null
    const place = str(p.locality) ?? (firstPart && firstPart.length <= 40 ? firstPart : null)
    return {
      title: str(p.title) ?? "Community job",
      reward: typeof p.reward === "number" ? p.reward : Number(p.reward) || 0,
      fixed: p.fixed === true,
      underReview: p.under_review === true,
      place,
      imageUrl: withImages ? str(p.image_url) : null,
      fixedImageUrl: withImages ? str(p.fixed_image_url) : null,
    }
  } catch {
    return null
  }
}

/** Link-preview crawlers (they get post details; people navigating don't wait on the lookup) */
export const PREVIEW_BOT_UA =
  /facebookexternalhit|facebot|twitterbot|slackbot|slack-imgproxy|discordbot|telegrambot|whatsapp|linkedinbot|skypeuripreview|pinterest|redditbot|embedly|iframely|applebot|googlebot|bingbot|signal|mastodon|bluesky|vkshare|w3c_validator|quora link preview|nuzzel|outbrain|tumblr|bitlybot|ia_archiver|petalbot|yandex|duckduckbot/i
