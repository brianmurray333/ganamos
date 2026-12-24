/**
 * A job's words in full. Its title is usually the first 50 characters of the
 * description, cut mid-word; a title of its own is kept.
 */
export function jobHeading(post: { title?: string | null; description?: string | null }): string {
  const title = (post.title || "").trim()
  const description = (post.description || "").trim()
  return description.startsWith(title) ? description : title
}
