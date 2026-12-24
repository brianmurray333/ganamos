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
    // The town or city only (never a street address or coordinates)
    const place = str(p.locality) ?? cityFromAddress(str(p.location))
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

/**
 * Title and reward of any live post, for a token-holder's preview. Read with
 * the service role (private posts aren't visible to anon); nothing else is
 * returned. Call only after verifyPostPreviewToken (lib/post-share-link.ts).
 */
export async function getSharedPostPreview(postId: string, { timeoutMs = 2500 } = {}): Promise<PostPreview | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_API_KEY
  if (!url || !key || !UUID.test(postId)) return null
  try {
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
    const { data, error } = await db
      .from("posts")
      .select("title, reward, fixed, under_review")
      .eq("id", postId)
      .is("deleted_at", null)
      .abortSignal(AbortSignal.timeout(timeoutMs))
      .maybeSingle()
    if (error || !data) return null
    const p = data as Record<string, unknown>
    const title = typeof p.title === "string" && p.title.trim() ? p.title.trim() : "A job"
    return {
      title,
      reward: typeof p.reward === "number" ? p.reward : Number(p.reward) || 0,
      fixed: p.fixed === true,
      underReview: p.under_review === true,
      place: null,
      imageUrl: null,
      fixedImageUrl: null,
    }
  } catch {
    return null
  }
}

/** Link-preview crawlers (they get post details; people navigating don't wait on the lookup) */
export const PREVIEW_BOT_UA =
  /facebookexternalhit|facebot|twitterbot|slackbot|slack-imgproxy|discordbot|telegrambot|whatsapp|linkedinbot|skypeuripreview|pinterest|redditbot|embedly|iframely|applebot|googlebot|bingbot|signal|mastodon|bluesky|vkshare|w3c_validator|quora link preview|nuzzel|outbrain|tumblr|bitlybot|ia_archiver|petalbot|yandex|duckduckbot/i

const COUNTRIES = new Set([
  "usa", "us", "united states", "united states of america", "canada", "mexico", "uk", "united kingdom",
  "japan", "france", "germany", "spain", "italy", "australia", "new zealand", "ireland", "netherlands",
  "portugal", "brazil", "argentina", "india", "china", "south korea", "el salvador", "guatemala",
])
const US_STATE = /^[A-Z]{2}(\s+\d{5}(-\d{4})?)?$/

/**
 * The town or city in a geocoded address, e.g. "Oakland" from
 * "Chimpanzees, Golf Links Road, Oakland, CA, USA" or "Hakone" from
 * "Togendai Boathouse, Hakone, Kanagawa". Addresses end in
 * [..., city, state or region, country]: drop the country, then the city is
 * the part before the state or region. Null for coordinates or nothing usable.
 */
export function cityFromAddress(address: string | null): string | null {
  if (!address || /^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(address.trim())) return null
  const parts = address.split(",").map((s) => s.trim()).filter(Boolean)
  if (parts.length > 1 && COUNTRIES.has(parts[parts.length - 1].toLowerCase())) parts.pop()
  let city: string | undefined
  if (parts.length >= 3) city = parts[parts.length - 2]
  else if (parts.length === 2) city = US_STATE.test(parts[1]) ? parts[0] : parts[1]
  else city = parts[0]
  // Not a street number, a postcode or something long
  if (!city || /^\d/.test(city) || city.length > 40) return null
  return city
}
