"use client"

/**
 * The user's activity: wallet transactions and app events (posts, fixes,
 * rewards...) merged newest first, with a filter. Used by the Activity sheet
 * on the profile (it replaced the separate Activity and Posts pages).
 */

import { useCallback, useEffect, useRef, useState } from "react"
import {
  ArrowDownLeft,
  ArrowUpRight,
  RefreshCw,
  Wallet,
  Camera,
  CheckCircle,
  Clock,
  Gift,
  Wrench,
  FileText,
  Heart,
  Users,
  Smartphone,
  Trash2,
} from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { createBrowserSupabaseClient } from "@/lib/supabase"
import { cn, formatSatsValue, formatShortAgo } from "@/lib/utils"
import { ListBlock, ListRow } from "@/components/profile-sheets/sheet-list"
import { openProfileSheet, profileSheetOf } from "@/lib/profile-sheet-link"
import type { Transaction } from "@/lib/database.types"

type ActivityType = 
  | "deposit" 
  | "withdrawal" 
  | "internal" 
  | "reward" 
  | "post" 
  | "post_created"
  | "fix" 
  | "fix_submitted"
  | "fix_received"
  | "fix_completed"
  | "donation"
  | "group_joined"
  | "device_paired"
  | "post_deleted"
  | "post_claimed";

type ActivityItem = {
  id: string;
  type: ActivityType;
  title: string;
  description?: string;
  amount?: number;
  timestamp: Date;
  postId?: string;
  /** Where the row goes when it isn't a post */
  href?: string;
  location?: string;
};

export function ActivityIcon({ type }: { type: string }) {
  switch (type) {
    case "deposit":
      return (
        <div className="w-10 h-10 bg-emerald-100 dark:bg-emerald-900/30 rounded-full flex items-center justify-center">
          <ArrowDownLeft className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
        </div>
      );
    case "withdrawal":
      return (
        <div className="w-10 h-10 bg-orange-100 dark:bg-orange-900/30 rounded-full flex items-center justify-center">
          <ArrowUpRight className="w-5 h-5 text-orange-600 dark:text-orange-400" />
        </div>
      );
    case "internal":
      return (
        <div className="w-10 h-10 bg-blue-100 dark:bg-blue-900/30 rounded-full flex items-center justify-center">
          <RefreshCw className="w-5 h-5 text-blue-600 dark:text-blue-400" />
        </div>
      );
    case "reward":
      return (
        <div className="w-10 h-10 bg-amber-100 dark:bg-amber-900/30 rounded-full flex items-center justify-center">
          <Gift className="w-5 h-5 text-amber-600 dark:text-amber-400" />
        </div>
      );
    case "post":
    case "post_created":
      return (
        <div className="w-10 h-10 bg-indigo-100 dark:bg-indigo-900/30 rounded-full flex items-center justify-center">
          <Camera className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
        </div>
      );
    case "fix":
    case "fix_completed":
    case "post_fixed":
      return (
        <div className="w-10 h-10 bg-green-100 dark:bg-green-900/30 rounded-full flex items-center justify-center">
          <CheckCircle className="w-5 h-5 text-green-600 dark:text-green-400" />
        </div>
      );
    case "fix_submitted":
      return (
        <div className="w-10 h-10 bg-yellow-100 dark:bg-yellow-900/30 rounded-full flex items-center justify-center">
          <Clock className="w-5 h-5 text-yellow-600 dark:text-yellow-400" />
        </div>
      );
    case "fix_received":
      return (
        <div className="w-10 h-10 bg-teal-100 dark:bg-teal-900/30 rounded-full flex items-center justify-center">
          <Wrench className="w-5 h-5 text-teal-600 dark:text-teal-400" />
        </div>
      );
    case "donation":
      return (
        <div className="w-10 h-10 bg-pink-100 dark:bg-pink-900/30 rounded-full flex items-center justify-center">
          <Heart className="w-5 h-5 text-pink-600 dark:text-pink-400" />
        </div>
      );
    case "group_joined":
      return (
        <div className="w-10 h-10 bg-violet-100 dark:bg-violet-900/30 rounded-full flex items-center justify-center">
          <Users className="w-5 h-5 text-violet-600 dark:text-violet-400" />
        </div>
      );
    case "device_paired":
      return (
        <div className="w-10 h-10 bg-cyan-100 dark:bg-cyan-900/30 rounded-full flex items-center justify-center">
          <Smartphone className="w-5 h-5 text-cyan-600 dark:text-cyan-400" />
        </div>
      );
    case "post_deleted":
      return (
        <div className="w-10 h-10 bg-red-100 dark:bg-red-900/30 rounded-full flex items-center justify-center">
          <Trash2 className="w-5 h-5 text-red-600 dark:text-red-400" />
        </div>
      );
    case "post_claimed":
      return (
        <div className="w-10 h-10 bg-sky-100 dark:bg-sky-900/30 rounded-full flex items-center justify-center">
          <FileText className="w-5 h-5 text-sky-600 dark:text-sky-400" />
        </div>
      );
    default:
      return (
        <div className="w-10 h-10 bg-gray-100 dark:bg-gray-800 rounded-full flex items-center justify-center">
          <Wallet className="w-5 h-5 text-gray-600 dark:text-gray-400" />
        </div>
      );
  }
}

function ActivityRow({ activity }: { activity: ActivityItem }) {
  const href = activity.postId ? `/post/${activity.postId}` : activity.href
  // A profile sheet (e.g. Groups for an invite): this list is itself a sheet
  // on the profile, where the link alone wouldn't open it
  const sheet = profileSheetOf(href)
  const onProfile = typeof window !== "undefined" && window.location.pathname === "/profile"
  return (
    <ListRow
      href={sheet && onProfile ? undefined : href}
      onClick={sheet && onProfile ? () => openProfileSheet(sheet) : undefined}
      leading={<ActivityIcon type={activity.type} />}
      title={activity.title}
      meta={formatShortAgo(activity.timestamp)}
      aside={
        activity.amount !== undefined ? (
          <span
            className={cn(
              "whitespace-nowrap text-sm font-semibold",
              activity.amount >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-orange-600 dark:text-orange-400",
            )}
          >
            {activity.amount >= 0 ? "+" : "-"}
            {formatSatsValue(Math.abs(activity.amount))}
          </span>
        ) : undefined
      }
      subtitle={activity.description}
    />
  )
}

export type ActivityFilter = "all" | "posted" | "fixed" | "sats"

export const ACTIVITY_FILTERS: { id: ActivityFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "posted", label: "Posted" },
  { id: "fixed", label: "Fixed" },
  { id: "sats", label: "Sats" },
]

/** Activity types shown under each filter; "sats" is wallet transactions only */
const FILTER_TYPES: Record<"posted" | "fixed", string[]> = {
  // Issues I posted and what happened to them
  posted: ["post", "post_created", "post_deleted", "fix_received", "fix_completed"],
  // Issues I worked on
  fixed: ["fix", "post_fixed", "fix_submitted", "post_claimed"],
}

const ACTIVITIES_PER_PAGE = 20

// Transform a transaction record into an ActivityItem
/** Drops the "Post reward for: " some job titles were saved with */
const cleanTitle = (t?: string | null) => (t ? t.replace(/^Post reward for:\s*/i, "").trim() : undefined)

/** A wallet transaction, titled from its memo */
const transformTransaction = (tx: Transaction): ActivityItem => {
  const memo = tx.memo || ""
  let title = tx.amount >= 0 ? "Received sats" : "Sent sats"
  let type: ActivityType = "internal"
  let description: string | undefined = memo || undefined

  if (tx.type === "deposit") {
    title = "Deposited sats"
    type = "deposit"
  } else if (tx.type === "withdrawal") {
    title = "Withdrew sats"
    type = "withdrawal"
  } else if (/^Post reward for:/i.test(memo)) {
    title = "Job reward held"
    description = cleanTitle(memo)
  } else if (/^Fix reward earned:/i.test(memo)) {
    title = "Reward earned"
    type = "reward"
    description = memo.replace(/^Fix reward earned:\s*/i, "")
  } else if (/^Refund for deleted post:/i.test(memo)) {
    title = "Job refund"
    description = memo.replace(/^Refund for deleted post:\s*/i, "")
  }

  return { id: tx.id, type, title, description, amount: tx.amount, timestamp: new Date(tx.created_at) }
}

// Transform an activity record into an ActivityItem
type ActivityRecord = {
  id: string;
  type: string;
  related_id?: string;
  timestamp: string;
  metadata?: {
    title?: string;
    reward?: number;
    amount?: number;
    status?: string;
    action?: string;
    fixer_name?: string;
    pet_name?: string;
    transaction_id?: string;
    memo?: string;
    to_name?: string;
    from_name?: string;
    result?: string;
    group_name?: string;
    requester_name?: string;
    member_name?: string;
    family?: boolean;
    inviter_name?: string;
  };
};

const transformActivity = (activity: ActivityRecord): ActivityItem => {
  const meta = activity.metadata || {};
  let title = "Activity";
  let description: string | undefined;
  let amount: number | undefined;
  let postId: string | undefined = activity.related_id;
  let type: ActivityType = "internal";
  let href: string | undefined;

  switch (activity.type) {
    case "post":
    case "post_created":
      title = "Posted a job";
      description = cleanTitle(meta.title);
      type = "post_created";
      break;
    case "fix":
      title = "Finished a job";
      description = cleanTitle(meta.title);
      amount = meta.reward;
      type = "fix";
      break;
    case "fix_submitted":
      title = "Submitted a fix for review";
      description = meta.title;
      type = "fix_submitted";
      break;
    case "fix_received":
      title = "Received a fix submission";
      description = meta.title;
      type = "fix_received";
      break;
    case "fix_completed":
      title = "Your job was done";
      description = meta.fixer_name
        ? `${cleanTitle(meta.title)} · by ${meta.fixer_name}`
        : cleanTitle(meta.title);
      amount = meta.reward ? -meta.reward : undefined; // Negative because poster pays
      type = "fix_completed";
      break;
    case "donation":
      title = "Made a donation";
      description = meta.title;
      amount = meta.amount ? -meta.amount : undefined;
      type = "donation";
      break;
    case "group_joined":
      title = "Joined a group";
      description = meta.title;
      type = "group_joined";
      postId = undefined;
      break;
    case "device_paired":
      title = "Paired a device";
      description = meta.pet_name ? `${meta.pet_name}` : undefined;
      type = "device_paired";
      postId = undefined;
      break;
    case "post_deleted":
      title = "Deleted a job";
      description = meta.title;
      type = "post_deleted";
      break;
    case "post_claimed":
      title = "Claimed a job";
      description = meta.title;
      type = "post_claimed";
      break;
    case "post_fixed":
      title = "Finished a job";
      description = meta.title;
      amount = meta.reward;
      type = "fix";
      break;
    case "deposit":
      title = "Deposited sats";
      amount = meta.amount;
      type = "deposit";
      postId = undefined;
      break;
    case "withdrawal":
      title = "Withdrew sats";
      amount = meta.amount !== undefined ? -Math.abs(meta.amount) : undefined;
      type = "withdrawal";
      postId = undefined;
      break;
    case "internal":
      amount = meta.amount;
      title = (meta.amount ?? 0) < 0 || meta.to_name ? "Sent sats" : "Received sats";
      description = meta.to_name ? `To ${meta.to_name}` : meta.from_name ? `From ${meta.from_name}` : cleanTitle(meta.memo);
      type = "internal";
      postId = undefined;
      break;
    case "reward":
      title = "Reward earned";
      amount = meta.amount;
      type = "reward";
      break;
    case "approve":
      title = "Approved a fix";
      type = "fix";
      break;
    case "reject":
      title = "Sent a fix back";
      type = "fix_submitted";
      break;
    case "pickleball_wager":
      title = meta.result === "won" ? "Won a pickleball game" : "Lost a pickleball game";
      amount = meta.amount !== undefined ? (meta.result === "won" ? 1 : -1) * Math.abs(meta.amount) : undefined;
      type = "reward";
      postId = undefined;
      break;
    case "group_join_requested":
      title = "Asked to join a group";
      description = meta.group_name;
      type = "group_joined";
      postId = undefined;
      break;
    case "group_join_approved":
      title = "Joined a group";
      description = meta.group_name;
      type = "group_joined";
      postId = undefined;
      break;
    case "group_join_request_received":
      title = `${meta.requester_name || "Someone"} asked to join`;
      description = meta.group_name;
      type = "group_joined";
      postId = undefined;
      break;
    case "group_member_joined":
      title = `${meta.member_name || "Someone"} joined`;
      description = meta.group_name;
      type = "group_joined";
      postId = undefined;
      href = meta.family ? "/profile?sheet=family" : `/profile?group=${activity.related_id}`;
      break;
    case "group_invite_received":
      title = `${(meta.inviter_name || "Someone").split(" ")[0]} invited you`;
      description = meta.group_name;
      type = "group_joined";
      postId = undefined;
      href = meta.family ? "/profile?sheet=family" : "/profile?sheet=groups";
      break;
    default:
      title = activity.type.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
      description = meta.title;
  }

  return {
    id: activity.id,
    type,
    title,
    description,
    amount,
    timestamp: new Date(activity.timestamp),
    postId,
    href,
  };
};


export function ActivityFeed({ userId, filter }: { userId: string | null; filter: ActivityFilter }) {
  const supabase = createBrowserSupabaseClient()
  const [activities, setActivities] = useState<ActivityItem[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [page, setPage] = useState(0)
  const observerTarget = useRef<HTMLDivElement>(null)
  // Ignore a response that arrives after the user or filter changed
  const requestRef = useRef(0)

  const fetchActivities = useCallback(
    async (pageNum: number, append: boolean) => {
      if (!userId) return
      const request = ++requestRef.current
      const offset = pageNum * ACTIVITIES_PER_PAGE
      // One row past the page, so a single-source filter can tell there's more
      const totalNeeded = offset + ACTIVITIES_PER_PAGE + 1
      // All is the activity log, which already records every wallet event;
      // Sats is the wallet's own ledger. (Both together listed each twice.)
      const wantTransactions = filter === "sats"
      const wantActivities = filter !== "sats"

      try {
        const [transactionsResult, activitiesResult] = await Promise.all([
          wantTransactions
            ? supabase
                .from("transactions")
                .select("*")
                .eq("user_id", userId)
                .order("created_at", { ascending: false })
                .limit(totalNeeded)
            : Promise.resolve({ data: [], error: null }),
          wantActivities
            ? (() => {
                let q = supabase.from("activities").select("*").eq("user_id", userId)
                if (filter === "posted" || filter === "fixed") q = q.in("type", FILTER_TYPES[filter])
                return q.order("timestamp", { ascending: false }).limit(totalNeeded)
              })()
            : Promise.resolve({ data: [], error: null }),
        ])
        if (request !== requestRef.current) return

        if (transactionsResult.error) console.error("Error fetching transactions:", transactionsResult.error)
        if (activitiesResult.error) console.error("Error fetching activities:", activitiesResult.error)

        const allItems = [
          ...((transactionsResult.data || []) as Transaction[]).map(transformTransaction),
          ...((activitiesResult.data || []) as ActivityRecord[]).map(transformActivity),
        ].sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())

        const pageItems = allItems.slice(offset, offset + ACTIVITIES_PER_PAGE)
        setActivities((prev) => (append ? [...prev, ...pageItems] : pageItems))
        setHasMore(offset + ACTIVITIES_PER_PAGE < allItems.length)
      } catch (error) {
        console.error("Failed to fetch activities:", error)
      } finally {
        if (request === requestRef.current) {
          setIsLoading(false)
          setIsLoadingMore(false)
        }
      }
    },
    [userId, filter, supabase],
  )

  // First page whenever the user or the filter changes
  useEffect(() => {
    setIsLoading(true)
    setActivities([])
    setPage(0)
    setHasMore(false)
    fetchActivities(0, false)
  }, [fetchActivities])

  // Infinite scroll
  useEffect(() => {
    const target = observerTarget.current
    if (!target) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasMore && !isLoadingMore && !isLoading) {
          setIsLoadingMore(true)
          const nextPage = page + 1
          setPage(nextPage)
          fetchActivities(nextPage, true)
        }
      },
      { threshold: 0.1 },
    )
    observer.observe(target)
    return () => observer.disconnect()
  }, [hasMore, isLoadingMore, isLoading, page, fetchActivities])

  if (isLoading) {
    return (
      <ListBlock>
        {[1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="flex items-center gap-3.5 border-b border-gray-100 px-4 py-3 last:border-b-0 dark:border-gray-800">
            <Skeleton className="h-10 w-10 rounded-full" />
            <div className="flex-1">
              <Skeleton className="mb-2 h-4 w-32" />
              <Skeleton className="h-3 w-24" />
            </div>
          </div>
        ))}
      </ListBlock>
    )
  }

  if (activities.length === 0) {
    const empty =
      filter === "posted" ? "No posts yet" : filter === "fixed" ? "No fixes yet" : filter === "sats" ? "No sats moved yet" : "No activity yet"
    return (
      <div className="py-12 text-center">
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-gray-100 dark:bg-gray-800">
          <Wallet className="h-8 w-8 text-gray-400" />
        </div>
        <p className="text-gray-500 dark:text-gray-400">{empty}</p>
      </div>
    )
  }

  return (
    <div>
      <ListBlock>
        {activities.map((activity) => (
          <ActivityRow key={activity.id} activity={activity} />
        ))}
      </ListBlock>
      <div ref={observerTarget} className="h-4" />
      {isLoadingMore && (
        <div className="flex justify-center py-4">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        </div>
      )}
    </div>
  )
}
