/**
 * "Ask for more jobs" from a kid's Satoshi Pet.
 *
 * Only a kid with a linked parent can ask (connected_accounts row, both
 * accounts active); the ask goes by email to each such parent. The limit
 * (one ask per kid per hour) lives in public.record_job_ask.
 */

import type { SupabaseClient } from "@supabase/supabase-js"
import { isActiveProfileStatus } from "@/lib/connected-account-access"

export type AskParent = { id: string; name: string; email: string }

/** The kid's active parents with an email address. Fails closed (empty). */
export async function getAskParents(db: SupabaseClient, childId: string | null | undefined): Promise<AskParent[]> {
  if (!childId) return []
  try {
    const { data: child, error: childError } = await db.from("profiles").select("id, status").eq("id", childId).limit(1)
    if (childError || !child?.length || !isActiveProfileStatus((child[0] as { status?: string | null }).status)) return []

    const { data: links, error: linksError } = await db
      .from("connected_accounts")
      .select("primary_user_id")
      .eq("connected_user_id", childId)
    if (linksError || !links?.length) return []
    const parentIds = [...new Set(links.map((l: { primary_user_id: string }) => l.primary_user_id))].filter((id) => id !== childId)
    if (!parentIds.length) return []

    const { data: parents, error: parentsError } = await db
      .from("profiles")
      .select("id, name, email, status")
      .in("id", parentIds)
    if (parentsError || !parents) return []
    return (parents as Array<{ id: string; name: string | null; email: string | null; status?: string | null }>)
      .filter((p) => isActiveProfileStatus(p.status) && !!p.email && p.email.includes("@"))
      .map((p) => ({ id: p.id, name: p.name || "", email: p.email as string }))
  } catch {
    return []
  }
}

/** "Brian", "Brian & Annie", or "your parents" for more (or unnamed) parents. */
export function askRecipientsLabel(parents: Pick<AskParent, "name">[]): string {
  const firsts = parents.map((p) => (p.name || "").trim().split(/\s+/)[0]).filter(Boolean)
  if (firsts.length === 0 || firsts.length !== parents.length || firsts.length > 2) return "your parents"
  return firsts.join(" & ")
}
