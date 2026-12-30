/**
 * Who a new job is for, as the "Who can see this?" picker holds it, and how it maps to
 * the create request and the saved draft. Pure helpers (no I/O).
 *
 * The database decides who may see and take the job (posts RLS,
 * post_assignees, create_post_atomic); this only shapes the request.
 */
import type { AudiencePerson, PostAudience } from "@/components/post-audience-picker"
import type { PostDraft } from "@/lib/pending-post-store"

export const PUBLIC_AUDIENCE: PostAudience = { kind: "public" }

/** The create request's groupId / assignees for an audience */
export function audienceRequest(audience: PostAudience): { groupId: string | null; assignees: string[] } {
  if (audience.kind === "group") return { groupId: audience.group.id, assignees: [] }
  if (audience.kind === "people") return { groupId: null, assignees: audience.people.map((p) => p.id) }
  return { groupId: null, assignees: [] }
}

export function isPublicAudience(audience: PostAudience): boolean {
  return audience.kind === "public" || (audience.kind === "people" && audience.people.length === 0)
}

/**
 * The audience a restored draft had. Drafts saved before multi-assign have
 * only selectedGroupId (resolved once the groups load: see `groupId`) or
 * assignedTo/assignedToProfile (one person).
 */
export function audienceFromDraft(draft: PostDraft | null | undefined): { audience: PostAudience; groupId: string | null } {
  if (!draft) return { audience: PUBLIC_AUDIENCE, groupId: null }
  if (draft.audience) return { audience: draft.audience, groupId: null }
  if (draft.assignedTo && draft.assignedToProfile && draft.assignedToProfile.id === draft.assignedTo) {
    return { audience: { kind: "people", people: [draft.assignedToProfile] }, groupId: null }
  }
  return { audience: PUBLIC_AUDIENCE, groupId: draft.selectedGroupId ?? null }
}

/**
 * The family list for the picker: co-parents first, then kids. `kidIds` are
 * the caller's linked accounts; any other profile from get_my_profiles is a
 * co-parent. The caller and deleted accounts are left out.
 */
export function familyForPicker(
  profiles: Array<{ id: string; name?: string | null; username?: string | null; avatar_url?: string | null; status?: string | null }>,
  kidIds: string[],
  selfId: string | null | undefined,
): AudiencePerson[] {
  const kids = new Set(kidIds)
  const seen = new Set<string>()
  const out: AudiencePerson[] = []
  for (const p of profiles) {
    if (!p?.id || p.id === selfId || seen.has(p.id) || p.status === "deleted") continue
    seen.add(p.id)
    out.push({
      id: p.id,
      name: p.name ?? null,
      username: p.username ?? null,
      avatar_url: p.avatar_url ?? null,
      role: kids.has(p.id) ? "kid" : "parent",
    })
  }
  return out.sort((a, b) => (a.role === "parent" ? 0 : 1) - (b.role === "parent" ? 0 : 1))
}

/** Escape LIKE wildcards in a username search */
export function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
}

type MemberRow = {
  group_id: string
  user_id: string
  profile?: { id?: string; name?: string | null; username?: string | null; avatar_url?: string | null } | null
}

/** At most this many family members are loaded for the Family card's avatars */
export const FAMILY_AVATAR_LIMIT = 50

/**
 * get_audience_group_counts rows as a map. Groups it didn't answer for are
 * absent, so the sheet shows no count for them rather than a wrong one.
 */
export function audienceCounts(rows: Array<{ group_id: string; member_count: number | string | null }>): Map<string, number> {
  const counts = new Map<string, number>()
  for (const r of rows) {
    if (!r?.group_id || r.member_count === null || r.member_count === undefined) continue
    const n = Number(r.member_count)
    if (Number.isInteger(n) && n >= 0) counts.set(r.group_id, n)
  }
  return counts
}

/** The family group's members as avatars for the picker's Family card */
export function familyGroupPeople(rows: MemberRow[], familyGroupId: string): AudiencePerson[] {
  const seen = new Set<string>()
  const out: AudiencePerson[] = []
  for (const r of rows) {
    if (r.group_id !== familyGroupId || !r.user_id || seen.has(r.user_id)) continue
    seen.add(r.user_id)
    out.push({
      id: r.user_id,
      name: r.profile?.name ?? null,
      username: r.profile?.username ?? null,
      avatar_url: r.profile?.avatar_url ?? null,
    })
  }
  return out
}
