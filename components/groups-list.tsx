"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { CreateGroupDialog } from "@/components/create-group-dialog";
import { createBrowserSupabaseClient } from "@/lib/supabase";
import { toast } from "@/components/ui/toast";
import type { Group } from "@/lib/types";

interface GroupsListProps {
  userId: string;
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

export function GroupsList({ userId, onGroupsFetched }: GroupsListProps) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const router = useRouter();
  const supabase = createBrowserSupabaseClient();
  // Each load gets a number; a response for an older load (the account or
  // the list was reloaded meanwhile) is dropped instead of replacing the
  // newer one. The old version skipped any load that started while another
  // was running and cached the first answer, so a list could stay short.
  const requestRef = useRef(0);

  useEffect(() => {
    if (!userId) return;
    const request = ++requestRef.current;
    setLoading(true);
    fetchUserGroups(supabase, userId, [])
      .then((result) => {
        if (request !== requestRef.current) return;
        setGroups(result);
        onGroupsFetched?.(result);
      })
      .catch(() => {
        if (request !== requestRef.current) return;
        toast.error("Error", { description: "Failed to load groups. Please try again." });
      })
      .finally(() => {
        if (request === requestRef.current) setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const handleGroupClick = (groupId: string) => {
    router.push(`/groups/${groupId}`);
  };

  const handleCreateSuccess = (newGroup: Group) => {
    setGroups((prev) => [newGroup, ...prev]);
    setShowCreateDialog(false);
    toast.success("Group Created", {
      description: "Your new group has been created successfully.",
    });
  };

  return (
    <div className="space-y-4">
      {loading ? (
        <div className="space-y-3">
          <GroupSkeleton />
          <GroupSkeleton />
        </div>
      ) : groups.length > 0 ? (
        <div className="space-y-2">
          {groups.map((group) => (
            <button
              key={group.id}
              className="w-full text-left rounded-xl bg-white dark:bg-card border border-gray-200 dark:border-gray-700 px-4 py-3 hover:border-gray-300 dark:hover:border-gray-600 active:scale-[0.98] transition-all"
              onClick={() => handleGroupClick(group.id)}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="font-semibold text-sm truncate">{group.name}</h3>
                    <span className="text-xs text-muted-foreground whitespace-nowrap">
                      {group.memberCount}{" "}
                      {group.memberCount === 1 ? "member" : "members"}
                    </span>
                    {group.hasPendingRequests && (
                      <span className="w-2 h-2 bg-red-500 rounded-full shrink-0"></span>
                    )}
                    {(group.pendingCount || 0) > 0 &&
                      group.created_by === userId && (
                        <Badge className="bg-red-100 text-red-800 hover:bg-red-200 border-red-200 text-[10px] px-1.5 py-0.5 h-5 shrink-0">
                          {group.pendingCount} pending
                        </Badge>
                      )}
                  </div>
                  {(group.description || group.created_by === userId) && (
                    <p className="text-xs text-muted-foreground line-clamp-1 mt-0.5">
                      {group.description}
                      {group.description &&
                        group.created_by === userId &&
                        " · "}
                      {group.created_by === userId && "Admin"}
                    </p>
                  )}
                </div>
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="text-muted-foreground shrink-0"
                >
                  <path d="m9 18 6-6-6-6" />
                </svg>
              </div>
            </button>
          ))}
        </div>
      ) : (
        <div className="text-center p-8 border rounded-lg border-dashed">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="40"
            height="40"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="mx-auto mb-4 text-muted-foreground"
          >
            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
            <circle cx="9" cy="7" r="4" />
            <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
            <path d="M16 3.13a4 4 0 0 1 0 7.75" />
          </svg>
          <p className="text-muted-foreground mb-4">
            You haven't joined any groups yet
          </p>
          <Button onClick={() => setShowCreateDialog(true)}>
            Create Your First Group
          </Button>
        </div>
      )}

      <CreateGroupDialog
        open={showCreateDialog}
        onOpenChange={setShowCreateDialog}
        userId={userId}
        onSuccess={handleCreateSuccess}
      />
    </div>
  );
}

function GroupSkeleton() {
  return (
    <div className="rounded-xl border border-gray-200 dark:border-gray-700 px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex-1">
          <div className="flex items-center gap-2 mb-1">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-3 w-16" />
          </div>
          <Skeleton className="h-3 w-32" />
        </div>
        <Skeleton className="h-4 w-4 shrink-0" />
      </div>
    </div>
  );
}
