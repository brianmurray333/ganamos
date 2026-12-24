"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { ChevronRight, Users } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { createBrowserSupabaseClient } from "@/lib/supabase";
import { toast } from "@/components/ui/toast";
import { GROUP_MEMBERS_CHANGED_EVENT } from "@/lib/join-request-link";
import type { Group } from "@/lib/types";

/** While the list is showing, how often its member counts are checked */
export const GROUPS_POLL_MS = 15_000;

interface GroupsListProps {
  userId: string;
  /** When this changes the list reloads in place */
  refreshKey?: number;
  /** Called with a tapped group instead of opening its page */
  onSelect?: (group: Group) => void;
  onGroupsFetched?: (groups: Group[]) => void;
}

// Export the fetch function so it can be used for prefetching
export async function fetchUserGroups(
  supabase: ReturnType<typeof createBrowserSupabaseClient>,
  userId: string,
  pendingGroupIds: string[]
): Promise<Group[]> {
  try {
    // Fetch groups where the user is a member
    const { data: memberGroups, error: memberError } = await supabase
      .from("group_members")
      .select(
        `
        group_id,
        role,
        status,
        groups:group_id(
          id,
          name,
          description,
          created_by,
          created_at,
          updated_at,
          invite_code,
          kind
        )
      `
      )
      .eq("user_id", userId)
      .eq("status", "approved");

    if (memberError) {
      console.error("Error fetching member groups:", memberError);
      throw memberError;
    }

    // Transform the data to match the Group interface
    const transformedGroups = memberGroups
      // Skip missing groups, and the family: it has its own row on the profile
      .filter((item) => item.groups && (item.groups as any).kind !== "family")
      .map((item) => {
        const group = item.groups as any;
        return {
          ...group,
          role: item.role,
          status: item.status,
        };
      });

    // Fetch member counts for all groups in two optimized queries
    const groupIds = transformedGroups.map((g) => g.id);

    if (groupIds.length === 0) {
      return [];
    }

    // Get all approved members for all groups
    const { data: approvedMembers, error: approvedError } = await supabase
      .from("group_members")
      .select("group_id")
      .in("group_id", groupIds)
      .eq("status", "approved");

    // Get all pending members for all groups
    const { data: pendingMembers, error: pendingError } = await supabase
      .from("group_members")
      .select("group_id")
      .in("group_id", groupIds)
      .eq("status", "pending");

    // A failed count must not show as "0 members"
    if (approvedError) throw approvedError;
    if (pendingError) throw pendingError;

    // Create lookup maps for member counts
    const approvedCountMap = new Map();
    const pendingCountMap = new Map();

    // Count approved members per group
    if (!approvedError && approvedMembers) {
      approvedMembers.forEach((member) => {
        approvedCountMap.set(
          member.group_id,
          (approvedCountMap.get(member.group_id) || 0) + 1
        );
      });
    }

    // Count pending members per group
    if (!pendingError && pendingMembers) {
      pendingMembers.forEach((member) => {
        pendingCountMap.set(
          member.group_id,
          (pendingCountMap.get(member.group_id) || 0) + 1
        );
      });
    }

    // Add counts to groups
    const groupsWithCounts = transformedGroups.map((group) => ({
      ...group,
      memberCount: approvedCountMap.get(group.id) || 0,
      pendingCount: pendingCountMap.get(group.id) || 0,
      hasPendingRequests: pendingGroupIds.includes(group.id),
    }));

    return groupsWithCounts;
  } catch (error) {
    console.error("Error in fetchUserGroups:", error);
    throw error;
  }
}

export function GroupsList({ userId, refreshKey, onGroupsFetched, onSelect }: GroupsListProps) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(true);
  const router = useRouter();
  const supabase = createBrowserSupabaseClient();
  // Each load gets a number; a response for an older load (the account or
  // the list was reloaded meanwhile) is dropped instead of replacing the
  // newer one. The old version skipped any load that started while another
  // was running and cached the first answer, so a list could stay short.
  const requestRef = useRef(0);

  // Whose groups are showing: reloads for them happen quietly, in place
  const loadedFor = useRef<string | null>(null);

  const load = () => {
    if (!userId) return;
    const request = ++requestRef.current;
    const quiet = loadedFor.current === userId;
    if (!quiet) setLoading(true);
    fetchUserGroups(supabase, userId, [])
      .then((result) => {
        if (request !== requestRef.current) return;
        loadedFor.current = userId;
        setGroups(result);
        onGroupsFetched?.(result);
      })
      .catch(() => {
        // A quiet reload that fails keeps what's showing; the next one tries again
        if (request !== requestRef.current || quiet) return;
        toast.error("Error", { description: "Failed to load groups. Please try again." });
      })
      .finally(() => {
        if (request === requestRef.current) setLoading(false);
      });
  };
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    loadRef.current();
  }, [userId, refreshKey]);

  // People join and leave while the list is open
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "hidden") loadRef.current();
    };
    const timer = setInterval(refresh, GROUPS_POLL_MS);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener(GROUP_MEMBERS_CHANGED_EVENT, refresh);
    return () => {
      requestRef.current++;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener(GROUP_MEMBERS_CHANGED_EVENT, refresh);
    };
  }, []);

  const handleGroupClick = (groupId: string) => {
    router.push(`/groups/${groupId}`);
  };

  return (
    <div className="space-y-4">
      {loading ? (
        <div className={GROUP_LIST_CLASS}>
          <GroupSkeleton />
          <GroupSkeleton />
          <GroupSkeleton />
        </div>
      ) : groups.length > 0 ? (
        // Same grouped-list rows as the profile menu
        <div className={GROUP_LIST_CLASS}>
          {groups.map((group) => {
            const isAdmin = group.created_by === userId || (group as any).role === "admin";
            return (
              <button
                key={group.id}
                type="button"
                onClick={() => (onSelect ? onSelect(group) : handleGroupClick(group.id))}
                className="group flex w-full items-center gap-3 pl-4 text-left transition-colors active:bg-gray-50 dark:active:bg-gray-800/60"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-200">
                  <Users className="h-5 w-5" strokeWidth={2} aria-hidden="true" />
                </span>
                <span className="flex min-h-[60px] flex-1 items-center justify-between gap-3 self-stretch border-b border-gray-100 pr-4 group-last:border-b-0 dark:border-gray-800">
                  <span className="min-w-0">
                    <span className="block truncate text-base font-medium leading-tight text-gray-900 dark:text-white">{group.name}</span>
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                      {group.memberCount} {group.memberCount === 1 ? "member" : "members"}
                      {isAdmin && " · Admin"}
                      {(group.pendingCount || 0) > 0 && isAdmin && ` · ${group.pendingCount} waiting`}
                    </span>
                  </span>
                  <ChevronRight className="h-5 w-5 shrink-0 text-gray-300 dark:text-gray-600" aria-hidden="true" />
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="py-phi-5 text-center">
          <p className="text-muted-foreground">You&apos;re not in any groups yet. Create one, or find one by its code.</p>
        </div>
      )}
    </div>
  );
}

const GROUP_LIST_CLASS =
  "overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.08),0_4px_12px_rgba(0,0,0,0.05)] dark:border-gray-700/50 dark:bg-card";

function GroupSkeleton() {
  return (
    <div className="flex items-center gap-3 pl-4">
      <Skeleton className="h-9 w-9 shrink-0 rounded-[10px]" />
      <div className="flex min-h-[60px] flex-1 flex-col justify-center gap-1.5 border-b border-gray-100 pr-4 last:border-b-0 dark:border-gray-800">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-3 w-20" />
      </div>
    </div>
  );
}
