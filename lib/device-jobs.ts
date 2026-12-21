/**
 * The open jobs a kid's pet shows (/api/device/jobs) and counts on its menu
 * (/api/device/config openJobCount): jobs in the kid's approved groups plus
 * jobs assigned to the kid, open (not fixed, claimed, under review or
 * deleted), newest first, at most JOBS_SHOWN. One query set for both, so the
 * number on the menu always matches the list.
 */
import type { SupabaseClient } from "@supabase/supabase-js"

export const JOBS_SHOWN = 10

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

  const [groupRes, assignedRes] = await Promise.all([
    groupIds.length > 0 ? open(supabase.from("posts").select(JOB_COLUMNS).in("group_id", groupIds)) : Promise.resolve({ data: [], error: null }),
    open(supabase.from("posts").select(JOB_COLUMNS).eq("assigned_to", userId)),
  ])
  if (groupRes.error) console.error("[Device Jobs] Error fetching group posts:", groupRes.error)
  if (assignedRes.error) console.error("[Device Jobs] Error fetching assigned posts:", assignedRes.error)

  const byId = new Map<string, any>()
  for (const p of [...(groupRes.data || []), ...(assignedRes.data || [])]) if (!byId.has(p.id)) byId.set(p.id, p)
  return [...byId.values()]
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, JOBS_SHOWN)
}
