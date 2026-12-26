import type { SupabaseClient } from "@supabase/supabase-js"
import type { Profile } from "@/lib/database.types"

/** A full profile row (the generated Profile type predates the status column) */
export type MyProfile = Profile & { status?: string | null }

/**
 * The profile columns anyone may read straight from the table (anon and
 * signed-in users alike; 20261226040001_restrict_profile_columns). The rest
 * of a row (email, balance, pet_coins, ...) is readable only through
 * get_my_profiles: your own row and the rows of the accounts you're a linked
 * parent of. Server code with the service role reads every column as before.
 *
 * A browser or user-session query on profiles must list its columns from
 * this set: select("*"), or naming another column, is refused.
 */
export const PUBLIC_PROFILE_COLUMNS = "id, name, username, avatar_url, status, created_at, fixed_issues_count"

/**
 * Full profile rows the signed-in user may see: their own, and their linked
 * (connected) accounts'. Pass ids to narrow it; ids they can't see are left out.
 */
export async function fetchMyProfiles(
  supabase: SupabaseClient<any, any, any>,
  ids?: string[],
): Promise<{ data: MyProfile[] | null; error: { message: string } | null }> {
  const { data, error } = await supabase.rpc("get_my_profiles", ids ? { p_ids: ids } : {})
  if (error) return { data: null, error }
  return { data: (data ?? []) as MyProfile[], error: null }
}

/** One full profile row the signed-in user may see (their own or a linked account's), or null. */
export async function fetchMyProfile(
  supabase: SupabaseClient<any, any, any>,
  id: string,
): Promise<{ data: MyProfile | null; error: { message: string } | null }> {
  const { data, error } = await fetchMyProfiles(supabase, [id])
  if (error) return { data: null, error }
  return { data: data?.find((p) => p.id === id) ?? null, error: null }
}
