/**
 * Who a job was sent to, for feeds and cards.
 *
 * post_assignees is readable by signed-in users only (its RLS shows a row to
 * the poster, the assignees and their linked parents), so callers add the
 * embed only for a signed-in viewer: for anon, PostgREST would refuse the
 * whole query. Profiles: only the columns anon/authenticated may read.
 */

export const ASSIGNEES_EMBED = "assignees:post_assignees(user_id, created_at, profile:profiles(id, name, username, avatar_url))"

/**
 * A posts select with the assignees embed added for a signed-in viewer.
 * Built at run time, so supabase-js can't parse it for types: it's typed as
 * "*" (the row as a whole), which is what callers treat it as.
 */
export function withAssignees(select: string, signedIn: boolean): "*" {
  return (signedIn ? `${select.trimEnd()},\n${ASSIGNEES_EMBED}` : select) as "*"
}

export type AssigneeProfile = { id: string; name?: string | null; username?: string | null; avatar_url?: string | null }

type PostWithAssignees = {
  assigned_to?: string | null
  assigned_to_user?: { id: string; name?: string | null } | null
  assignees?: Array<{ user_id: string; created_at?: string | null; profile?: AssigneeProfile | null }> | null
}

/**
 * The job's assignees in the order they were picked. A profile the viewer
 * can't read (another family's kid) comes back as just its id. Falls back to
 * the legacy assigned_to_user when the embed isn't there.
 */
export function postAssignees(post: PostWithAssignees): AssigneeProfile[] {
  const rows = post.assignees
  if (rows && rows.length > 0) {
    return [...rows]
      .sort((a, b) => (a.created_at || "").localeCompare(b.created_at || "") || a.user_id.localeCompare(b.user_id))
      .map((r) => r.profile ?? { id: r.user_id })
  }
  if (post.assigned_to_user) return [post.assigned_to_user]
  return []
}
