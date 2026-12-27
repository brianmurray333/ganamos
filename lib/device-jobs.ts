/**
 * The open jobs a kid's pet shows (/api/device/jobs) and counts on its menu
 * (/api/device/config openJobCount): jobs in the kid's approved groups plus
 * jobs sent to the kid (post_assignees, and the legacy assigned_to), open (not fixed, claimed, under review or
 * deleted), newest first, at most JOBS_SHOWN. One query set for both, so the
 * number on the menu always matches the list.
 */
import type { SupabaseClient } from "@supabase/supabase-js"
import { jobHeading } from "@/lib/job-heading"

export const JOBS_SHOWN = 10

/** A job card on the pet scrolls, up to 12 lines; anything past those would vanish. 120 characters always fit */
export const PET_JOB_CARD_CHARS = 120
/** "New job" on the pet: up to 4 lines; the pet ends it with ".." itself if it's still too long */
export const PET_NEW_JOB_CHARS = 90

/** A job's whole text for the pet, on one line. Only one past `max` is cut, after a whole word. */
export function petJobText(post: { title?: string | null; description?: string | null }, max: number): string {
  const text = jobHeading(post).replace(/\s+/g, " ")
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)   // room for the ".." after dropping the last space
  const space = cut.lastIndexOf(" ")
  return (space > 0 ? cut.slice(0, space) : cut.slice(0, max - 2)).replace(/[\s,.;:]+$/, "") + ".."
}

const JOB_COLUMNS = `
  id,
  title,
  description,
  reward,
  location,
  created_at,
  group_id,
  assigned_to,
  groups:group_id(
    id,
    name
  )
`

/**
 * Narrow a posts query to jobs sent to `userId` (one of its post_assignees):
 * an inner embed, so each job comes back once whatever else it was sent to
 */
export const ASSIGNEE_JOIN = "post_assignees!inner(user_id)"
export function sentTo(query: any, userId: string) {
  return query.eq("post_assignees.user_id", userId)
}

/** A job the pet shows as "Assigned to you": sent to people, not a group */
export const isAssignedJob = (post: { group_id?: string | null; assigned_to?: string | null }) =>
  !post.group_id

/** The kid's approved group ids, or null when they couldn't be read */
export async function approvedGroupIds(supabase: SupabaseClient, userId: string): Promise<string[] | null> {
  const { data, error } = await supabase.from("group_members").select("group_id").eq("user_id", userId).eq("status", "approved")
  if (error) return null
  return (data || []).map((m: { group_id: string }) => m.group_id)
}

export async function listOpenJobPosts(supabase: SupabaseClient, userId: string, groupIds: string[]): Promise<any[]> {
  const open = (q: any) =>
    q
      .eq("fixed", false)
      .eq("claimed", false)
      // Hide jobs with a fix awaiting review; a rejection reopens them
      .eq("under_review", false)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(JOBS_SHOWN)

  const [groupRes, assignedRes, sentRes] = await Promise.all([
    groupIds.length > 0 ? open(supabase.from("posts").select(JOB_COLUMNS).in("group_id", groupIds)) : Promise.resolve({ data: [], error: null }),
    // Legacy single assignee (kept while older rows and code paths exist)
    open(supabase.from("posts").select(JOB_COLUMNS).eq("assigned_to", userId)),
    open(sentTo(supabase.from("posts").select(`${JOB_COLUMNS}, ${ASSIGNEE_JOIN}`), userId)),
  ])
  if (groupRes.error) console.error("[Device Jobs] Error fetching group posts:", groupRes.error)
  if (assignedRes.error) console.error("[Device Jobs] Error fetching assigned posts:", assignedRes.error)
  if (sentRes.error) console.error("[Device Jobs] Error fetching jobs sent to the kid:", sentRes.error)

  // A job can turn up in more than one list: each is listed once
  const byId = new Map<string, any>()
  for (const p of [...(groupRes.data || []), ...(assignedRes.data || []), ...(sentRes.data || [])]) {
    if (byId.has(p.id)) continue
    const { post_assignees: _join, ...job } = p
    byId.set(p.id, job)
  }
  return [...byId.values()]
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, JOBS_SHOWN)
}
