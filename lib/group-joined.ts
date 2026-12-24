import type { SupabaseClient } from "@supabase/supabase-js"
import { childAccountIds } from "@/lib/group-add"
import { v4 as uuidv4 } from "@/lib/uuid"

/** An admin's activity: someone joined a group they run */
export const MEMBER_JOINED = "group_member_joined"

/**
 * Tell a group's other admins that someone joined: adds an activity for each
 * approved admin, which app/api/group-join-requests turns into a toast. Left
 * out: whoever let them in (they saw it happen), the new member, and child
 * accounts (they never get admin notices). `db` is the service role.
 *
 * The person is already in by now, so a failure is logged, never thrown.
 */
export async function notifyGroupJoined(
  db: SupabaseClient,
  { group, memberId, actorId, now }: { group: { id: string; name: string; kind?: string | null }; memberId: string; actorId: string; now: string },
): Promise<void> {
  try {
    const { data: rows, error } = await db
      .from("group_members")
      .select("user_id")
      .eq("group_id", group.id)
      .eq("role", "admin")
      .eq("status", "approved")
    if (error) throw error
    const others = [...new Set(((rows || []) as Array<{ user_id: string }>).map((r) => r.user_id))].filter(
      (id) => id !== actorId && id !== memberId,
    )
    if (!others.length) return
    const kids = await childAccountIds(db, others)
    if (!kids) throw new Error("couldn't check for child accounts")
    const admins = others.filter((id) => !kids.has(id))
    if (!admins.length) return

    const { data: member } = await db.from("profiles").select("name").eq("id", memberId).maybeSingle()
    const { error: insertError } = await db.from("activities").insert(
      admins.map((id) => ({
        id: uuidv4(),
        user_id: id,
        type: MEMBER_JOINED,
        related_id: group.id,
        related_table: "groups",
        timestamp: now,
        metadata: {
          group_name: group.name,
          family: group.kind === "family",
          member_name: (member as { name?: string | null } | null)?.name || "Someone",
          member_id: memberId,
        },
      })),
    )
    if (insertError) throw insertError
  } catch (e) {
    console.error("[group joined] couldn't tell the admins:", e)
  }
}
