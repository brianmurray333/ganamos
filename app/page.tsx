"use client"

import { withAssignees } from "@/lib/post-assignees"
import { useEffect, useState, useRef, useCallback, useMemo } from "react"
import { useRouter } from "next/navigation"
import Image from "next/image"
import { useAuth } from "@/components/auth-provider"
import { useDashboardCache } from "@/components/dashboard-cache-provider"
import { PullToRefresh } from "@/components/pull-to-refresh"
import { POSTS_CHANGED_EVENT, type PostsChangedDetail } from "@/lib/feed-events"
import { Button } from "@/components/ui/button"
import { PendingReviewsButton, usePendingReviews, type PendingReview } from "@/components/pending-reviews"
import { PostCard } from "@/components/post-card"
import { assignBigWordsColors } from "@/components/big-words-panel"
import { BreathingLoader } from "@/components/breathing-loader"
import { getCurrentLocation, saveSelectedLocation } from "@/lib/mock-location"
import { formatSatsValue } from "@/lib/utils"
import { createBrowserSupabaseClient } from "@/lib/supabase"
import { Plus, X, Filter, User, SlidersHorizontal, ChevronDown, ArrowUpDown } from "lucide-react"
import dynamic from "next/dynamic"
import { useIsDesktop } from "@/hooks/use-is-desktop"
import { DonationModal } from "@/components/donation-modal"
import { MapCanvasPlaceholder } from "@/components/map-placeholder"
import { useDonationModal } from "@/components/donation-modal-provider"
import { markAppReady } from "@/lib/app-ready"
import { useAccountSwitchMenu, AccountSwitchRowStatus } from "@/components/account-switch-menu"

// Supabase auth-helpers keep the session in an `sb-<project>-auth-token`
// cookie (possibly chunked as .0, .1). Its presence means a session will most
// likely be restored, before the async session check has finished.
function hasStoredAuthSession() {
  if (typeof document === "undefined") return false
  return /(?:^|;\s*)sb-[^=]+-auth-token(?:\.\d+)?=/.test(document.cookie)
}

const MapView = dynamic(
  () => import("@/components/map-view").then((mod) => mod.MapView),
  {
    ssr: false,
    loading: () => (
      <div className="relative w-full h-full">
        <MapCanvasPlaceholder />
      </div>
    )
  }
)

const DEFAULT_FILTERS_KEY = JSON.stringify(["proximity", "any", [0, 10000], "", ""])

// Comparable identity of a filter set (what the posts query depends on).
function filtersKey(f: { sortBy?: string; dateFilter?: string; rewardRange?: [number, number]; location?: string; searchQuery?: string } | null | undefined) {
  if (!f) return DEFAULT_FILTERS_KEY
  return JSON.stringify([
    f.sortBy || "proximity",
    f.dateFilter ?? "any",
    f.rewardRange ?? [0, 10000],
    f.location ?? "",
    f.searchQuery ?? "",
  ])
}

function storedFiltersKey() {
  try {
    const json = localStorage.getItem("activeFilters")
    return json ? filtersKey(JSON.parse(json)) : DEFAULT_FILTERS_KEY
  } catch {
    return null
  }
}
import type { Post } from "@/lib/types"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

interface ActiveFilters {
  count: number
  dateFilter: string
  rewardRange: [number, number]
  location: string
  searchQuery: string
  sortBy?: 'proximity' | 'recency' | 'reward'
  timestamp?: string
}

/**
 * Apply live review state to a feed post: null = drop it from the feed.
 * A pending fix shows its Review button; once approved the post is fixed and
 * leaves the feed; once sent back it's an open job again.
 */
// Home fetched page 1 since the app (re)launched. The saved feed can be shown
// at once, but a fresh launch always refreshes it: the cache only spares
// refetching when switching back to Home within the same launch.
let fetchedSinceLaunch = false

function withLiveReviewState(
  post: Post,
  pending: Map<string, PendingReview>,
  resolved: Map<string, "approved" | "rejected">,
  pendingLoaded: boolean
): Post | null {
  const live = pending.get(post.id)
  if (live) return { ...post, ...live, under_review: true } as Post
  const outcome = resolved.get(post.id)
  if (outcome === "approved") return null
  if (outcome === "rejected") return { ...post, under_review: false }
  // Left review before this session saw it pending: outcome unknown, so
  // don't offer it as an open job; the next feed fetch settles it
  if (pendingLoaded && post.under_review) return null
  return post
}

export default function DashboardPage() {
  const {
    user,
    profile,
    loading,
    session,
    sessionLoaded,
    isConnectedAccount,
    connectedAccounts,
    mainAccountProfile,
    activeUserId,
    accountResolved,
    refreshProfile,
  } = useAuth()
  const switchMenu = useAccountSwitchMenu()
  const router = useRouter()
  const isDesktop = useIsDesktop()
  const { cache, setCachedPosts, clearCache, isCacheFresh } = useDashboardCache()
  // Live review state for my own posts, so a card gains (or loses) its
  // Review button as soon as a fix arrives or is handled, between feed fetches
  const { reviews: pendingReviews, loaded: pendingReviewsLoaded, resolved: resolvedReviews } = usePendingReviews()
  const pendingReviewById = useMemo(() => new Map(pendingReviews.map((r) => [r.id, r])), [pendingReviews])
  // The saved feed may hold group-only/assigned posts (and the viewer's own
  // posts under review), so only use it once the session and the account
  // being viewed as are known, and it was fetched for that same viewer.
  const cacheOwner = activeUserId ?? session?.user?.id ?? null
  const viewerReady = sessionLoaded && accountResolved
  const cacheIsMine = () => viewerReady && cache.ownerId !== undefined && cache.ownerId === cacheOwner
  const [currentLocation, setCurrentLocation] = useState(getCurrentLocation())
  // Back on Home within the app: the cached feed straight away. On a fresh
  // launch it waits for the live feed instead (see showingSavedFeed).
  const [posts, setPosts] = useState<Post[]>(() => (fetchedSinceLaunch && cacheIsMine() ? cache.posts : []))
  // Viewer the shown (or loading) page-1 feed belongs to; undefined = none yet
  const fetchedViewer = useRef<string | null | undefined>(cacheIsMine() ? cacheOwner : undefined)
  // Each fetch takes a token; only the latest one may apply its results
  const fetchToken = useRef(0)
  // Returning to Home with fresh cached posts: render them immediately (no
  // skeleton, and the header doesn't drop back to its placeholder pill).
  const [isLoading, setIsLoading] = useState(() => !(fetchedSinceLaunch && cacheIsMine() && cache.posts.length > 0 && isCacheFresh()))
  const supabase = createBrowserSupabaseClient()

  const [currentPage, setCurrentPage] = useState(cache.currentPage)
  const [pageSize, setPageSize] = useState(5)
  const [hasMore, setHasMore] = useState(cache.hasMore)

  const [activeFilters, setActiveFilters] = useState<ActiveFilters | null>(cache.activeFilters)
  const [filterCleared, setFilterCleared] = useState(false)
  const [showBalancePulse, setShowBalancePulse] = useState(false)
  const prevBalance = useRef<number | null>(null)
  // Account the previous balance belongs to (no celebration on a switch)
  const prevBalanceOwner = useRef<string | null>(null)
  const donationModal = useDonationModal()
  const showDonationModal = donationModal?.isOpen ?? false
  const closeDonationModal = donationModal?.closeDonationModal ?? (() => {})

  const prevDeps = useRef({ user, loading, router })
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const initialDataLoaded = useRef(false)
  const cacheInitialized = useRef(false)

  const lastFetchedPage = useRef(1)
  
  const fetchingPosts = useRef(false)

  // Launch with a feed saved last time: it's held back while the live feed
  // loads behind the launch splash, and shown only if that takes too long.
  // If the saved one was shown, the live one cross-fades in (only when it
  // differs) and jobs that weren't there before slide in.
  const showingSavedFeed = useRef(false)
  const livePage1Applied = useRef(false)
  const savedFeedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Latest posts (for the swap above and "N new jobs" after a pull to refresh)
  const postsRef = useRef<Post[]>(posts)
  useEffect(() => {
    postsRef.current = posts
  }, [posts])
  const cacheOwnerNow = useRef(cacheOwner)
  cacheOwnerNow.current = cacheOwner
  // "hidden": the live feed was just swapped in, invisible for a frame;
  // "in": fading up. Swapping at once (no delay) leaves no window in which
  // the next page could start loading before page 1 is applied.
  const [feedFade, setFeedFade] = useState<"none" | "hidden" | "in">("none")
  const [arrivedIds, setArrivedIds] = useState<Set<string>>(() => new Set())
  useEffect(() => () => {
    if (savedFeedTimer.current) clearTimeout(savedFeedTimer.current)
  }, [])

  // Initialize from cache on mount
  useEffect(() => {
    if (cacheInitialized.current || cache.posts.length === 0 || !viewerReady) return
    if (!cacheIsMine()) {
      // Saved for another (or no) account: never show it, and drop it
      cacheInitialized.current = true
      clearCache()
      return
    }
    if (isCacheFresh() && fetchedSinceLaunch) {
      console.log("Using fresh cached data - skipping initial fetch")
      setPosts(cache.posts)
      setCurrentPage(cache.currentPage)
      setHasMore(cache.hasMore)
      setActiveFilters(cache.activeFilters)
      setIsLoading(false)
      fetchedViewer.current = cacheOwner
      initialDataLoaded.current = true
      cacheInitialized.current = true
      return
    }
    // Older feed saved from a previous launch (same filters): the normal
    // fetch refreshes it. Wait for that behind the launch splash, and show the
    // saved one only if it's still coming about 1.6 s into the launch (the
    // splash gives up at 2.5 s), so the first thing seen is the live feed.
    cacheInitialized.current = true
    if (storedFiltersKey() === filtersKey(cache.activeFilters)) {
      const saved = cache
      const savedFor = cacheOwner
      const wait = Math.max(0, 1600 - (typeof performance !== "undefined" ? performance.now() : 0))
      savedFeedTimer.current = setTimeout(() => {
        savedFeedTimer.current = null
        // Never another account's feed: the viewer may have switched meanwhile
        if (livePage1Applied.current || savedFor !== cacheOwnerNow.current || saved.ownerId !== savedFor) return
        showingSavedFeed.current = true
        setPosts(prev => (prev.length > 0 ? prev : saved.posts))
        setHasMore(saved.hasMore)
        setIsLoading(false)
      }, wait)
    }
  }, [cache, isCacheFresh, viewerReady, cacheOwner])

  // PWA launch: tell the launch splash the first screen is ready once the feed
  // (cached or fetched) is rendered and the first card photos have loaded
  // (capped), so it fades straight to the loaded feed instead of the skeleton.
  const launchReadySent = useRef(false)
  useEffect(() => {
    if (launchReadySent.current || (isLoading && posts.length === 0)) return
    launchReadySent.current = true
    let cancelled = false
    requestAnimationFrame(() => {
      const photos = Array.from(
        document.querySelectorAll<HTMLImageElement>("[data-launch-feed] .image-frame img")
      ).slice(0, 2)
      const loaded = photos.map(
        (img) =>
          new Promise<void>((resolve) => {
            if (img.complete) return resolve()
            img.addEventListener("load", () => resolve(), { once: true })
            img.addEventListener("error", () => resolve(), { once: true })
          })
      )
      const cap = new Promise<void>((resolve) => setTimeout(resolve, 800))
      Promise.race([Promise.all(loaded), cap]).then(() => {
        if (!cancelled) markAppReady()
      })
    })
    return () => {
      cancelled = true
    }
  }, [isLoading, posts.length])

  useEffect(() => {
    if (prevDeps.current.router !== router) {
      console.log("Router object changed.")
    }
    prevDeps.current = { user, loading, router }

    if (typeof window !== "undefined") {
      saveSelectedLocation("downtown")
      setCurrentLocation(getCurrentLocation())
    }

    const loadFilters = () => {
      const filtersJson = localStorage.getItem("activeFilters")
      setCurrentPage(1)
      if (filtersJson) {
        try {
          const filters = JSON.parse(filtersJson)
          if (!filters.sortBy) filters.sortBy = "proximity"
          setActiveFilters(filters)
        } catch (e) {
          console.error("Error parsing filters:", e)
          setActiveFilters({
            sortBy: "proximity",
            count: 0,
            dateFilter: "any",
            rewardRange: [0, 10000],
            location: "",
            searchQuery: "",
          })
        }
      } else {
        setActiveFilters({
          sortBy: "proximity",
          count: 0,
          dateFilter: "any",
          rewardRange: [0, 10000],
          location: "",
          searchQuery: "",
        })
      }
    }

    loadFilters()

    const handleStorageChange = () => {
      loadFilters()
    }

    window.addEventListener("storage", handleStorageChange)
    return () => window.removeEventListener("storage", handleStorageChange)
  }, [user, loading, router])

  useEffect(() => {
    if (filterCleared) {
      fetchPosts(1, null)
      setFilterCleared(false)
    }
  }, [filterCleared])

  // On mount, skip the refetch when the cached feed is fresh and was fetched
  // with the filters currently saved. Switching tabs back to Home used to
  // refetch page 1 every time (a network round trip, during which the header
  // dropped back to its placeholder pill).
  const skipMountFetch = useRef<boolean | null>(null)
  if (skipMountFetch.current === null) {
    skipMountFetch.current =
      fetchedSinceLaunch && cacheIsMine() && cache.posts.length > 0 && isCacheFresh() && storedFiltersKey() === filtersKey(cache.activeFilters)
  }

  useEffect(() => {
    if (activeFilters && typeof activeFilters.sortBy === 'string') {
      if (skipMountFetch.current) {
        skipMountFetch.current = false
        return
      }
      // First load is done by the initial fetch below, once the viewer is known
      if (!viewerReady || !initialDataLoaded.current) return
      fetchPosts(1, activeFilters)
    }
  }, [activeFilters?.sortBy])

  useEffect(() => {
    if (profile?.balance !== undefined && profile.balance !== null) {
      // Switched account: a different balance, not money arriving
      if (prevBalanceOwner.current !== profile.id) {
        prevBalanceOwner.current = profile.id
        prevBalance.current = profile.balance
        setShowBalancePulse(false)
        return
      }
      if (prevBalance.current === null) {
        console.log('💰 Initial balance set:', profile.balance)
        prevBalance.current = profile.balance
        return
      }

      if (profile.balance > prevBalance.current) {
        console.log('💰 Balance increased!', prevBalance.current, '→', profile.balance)
        console.log('🎉 Triggering pulse animation')
        setShowBalancePulse(true)
        
        prevBalance.current = profile.balance
        
        const timeout = setTimeout(() => {
          console.log('⏱️ Pulse animation timeout - stopping pulse')
          setShowBalancePulse(false)
        }, 3000)

        return () => clearTimeout(timeout)
      }

      if (profile.balance !== prevBalance.current) {
        console.log('💰 Balance changed:', prevBalance.current, '→', profile.balance)
        prevBalance.current = profile.balance
      }
    }
  }, [profile?.balance, profile?.id])

  const getHeaderAvatars = () => {
    const accounts = [...connectedAccounts]
    
    if (activeUserId && user && mainAccountProfile) {
      accounts.unshift(mainAccountProfile)
    }
    
    return accounts.filter(account => account !== null && account.id !== activeUserId)
  }

  const isHeaderReady = () => {
    return profile !== null && !loading && !isLoading
  }

  // While auth resolves, don't guess: if there's a stored Supabase session we
  // expect a signed-in user, so keep a skeleton pill instead of flashing the
  // "Sign Up" CTA. Give up after a few seconds in case the session is stale.
  const [expectSignedIn, setExpectSignedIn] = useState(false)
  useEffect(() => {
    if (!hasStoredAuthSession()) return
    setExpectSignedIn(true)
    const t = setTimeout(() => setExpectSignedIn(false), 6000)
    return () => clearTimeout(t)
  }, [])

  const headerState: "pending" | "anonymous" | "user" = !sessionLoaded
    ? "pending"
    : user
      ? isHeaderReady()
        ? "user"
        : "pending"
      : expectSignedIn
        ? "pending"
        : "anonymous"

  useEffect(() => {
    if (profile && connectedAccounts.length > 0) {
      const avatarUrls = getHeaderAvatars()
        .map(account => account.avatar_url)
        .filter(url => url != null)
      
      avatarUrls.forEach(url => {
        if (typeof window !== 'undefined') {
          const img = document.createElement('img')
          img.src = url!
        }
      })
    }
  }, [profile, connectedAccounts])

  const clearFilters = () => {
    localStorage.removeItem("activeFilters")
    setActiveFilters(null)
    setCurrentPage(1)
    setPosts([])
    setIsLoading(true)
    setFilterCleared(true)
    clearCache()
  }

  // `restart`: start over even if a fetch is in flight (the viewer changed);
  // the older fetch's results are then dropped
  const fetchPosts = useCallback(async (page = currentPage, filters = activeFilters, restart = false) => {
    if (fetchingPosts.current && !restart) {
      console.log("Skipping fetch - already in progress")
      return
    }
    
    fetchingPosts.current = true
    const token = ++fetchToken.current
    const isLatest = () => token === fetchToken.current
    if (page === 1) fetchedViewer.current = cacheOwner
    
    console.log("Fetching posts with filters:", filters)
    console.log("Session before API call:", !!session)
    if (session) {
      console.log("Session expiry:", new Date(session.expires_at! * 1000).toISOString())
    }

    setIsLoading(true)
    try {
      if (supabase) {
        const from = (page - 1) * pageSize
        const to = from + pageSize - 1

        console.log(`Fetching posts from ${from} to ${to}`)

        let query = supabase
          .from("posts")
          .select(withAssignees(`
            *,
            group:group_id(
              id,
              name,
              description
            ),
            assigned_to_user:assigned_to(
              id,
              name
            )
          `, !!session), { count: "exact" })
          .eq("fixed", false)
          .is("deleted_at", null)

        // Posts with a fix awaiting review are hidden from everyone except
        // their poster, who sees them with a Review button.
        const viewerId = activeUserId || session?.user?.id
        query = viewerId
          ? query.or(`under_review.is.false,under_review.is.null,user_id.eq.${viewerId}`)
          : query.neq("under_review", true)

        const sortBy = filters?.sortBy || 'proximity'
        if (sortBy === 'recency') {
          query = query.order('created_at', { ascending: false })
        } else if (sortBy === 'reward') {
          query = query.order('reward', { ascending: false })
        } else if (sortBy === 'proximity' && currentLocation?.lat && currentLocation?.lng) {
          query = query.order('created_at', { ascending: false })
        } else {
          query = query.order('created_at', { ascending: false })
        }

        if (filters) {
          if (filters.searchQuery) {
            query = query.ilike("title", `%${filters.searchQuery}%`)
          }

          if (filters.dateFilter === "today") {
            const today = new Date()
            today.setHours(0, 0, 0, 0)
            query = query.gte("created_at", today.toISOString())
          } else if (filters.dateFilter === "week") {
            const weekAgo = new Date()
            weekAgo.setDate(weekAgo.getDate() - 7)
            query = query.gte("created_at", weekAgo.toISOString())
          }

          // Default (and the slider's top position) is every reward amount
          const [minReward, maxReward] = Array.isArray(filters.rewardRange) ? filters.rewardRange : [0, 10000]
          if (minReward > 0) {
            query = query.gte("reward", minReward)
          }
          if (maxReward < 10000) {
            query = query.lte("reward", maxReward)
          }
        }

        query = query.range(from, to)

        const { data, error, count } = await query
        if (!isLatest()) return

        if (error && error.code === '416') {
          console.warn('Received 416 Range Not Satisfiable, setting hasMore to false')
          setHasMore(false)
          setIsLoading(false)
          return
        }

        if (data && !error) {
          console.log(`fetchPosts page ${page} success:`, {
            dataLength: data.length,
            isFirstPage: page === 1,
            totalCount: count,
            from,
            to
          })
          
          const hasMorePages = count ? from + data.length < count : false
          
          let finalPosts: typeof data = data

          if (page === 1) {
            livePage1Applied.current = true
            if (savedFeedTimer.current) {
              clearTimeout(savedFeedTimer.current)
              savedFeedTimer.current = null
            }
          }
          if (page === 1 && showingSavedFeed.current) {
            // The saved feed is on screen: swap to the live one gently, and
            // not at all when it's the same list
            showingSavedFeed.current = false
            const before = postsRef.current
            const same = before.length === data.length && before.every((p, i) => p.id === data[i].id)
            if (same) {
              setPosts(data)
            } else {
              const known = new Set(before.map(p => p.id))
              setArrivedIds(new Set(data.filter(p => !known.has(p.id)).map(p => p.id)))
              setPosts(data)
              setFeedFade("hidden")
              requestAnimationFrame(() => requestAnimationFrame(() => setFeedFade("in")))
            }
          } else setPosts(prev => {
            if (page === 1) {
              finalPosts = data
              console.log('Setting posts to new data (page 1)')
              return data
            }

            const existingIds = new Set(prev.map(p => p.id))
            const newPosts = data.filter(p => !existingIds.has(p.id))
            finalPosts = [...prev, ...newPosts]

            console.log('Appending posts to existing data (page > 1)')
            console.log('Previous posts count:', prev.length, 'New posts to add:', newPosts.length, 'Duplicates filtered:', data.length - newPosts.length)
            return finalPosts
          })
          setCurrentPage(page)
          setHasMore(hasMorePages)
          setIsLoading(false)
          
          setCachedPosts(finalPosts, page, hasMorePages, filters, cacheOwner)
          if (page === 1) fetchedSinceLaunch = true
          return
        }
      }
    } catch (error) {
      console.error("Error fetching posts:", error)
    } finally {
      if (isLatest()) {
        setIsLoading(false)
        fetchingPosts.current = false
      }
    }
  }, [supabase, session, activeUserId, cacheOwner, currentLocation, pageSize, activeFilters])

  useEffect(() => {
    if (viewerReady && activeFilters && !initialDataLoaded.current) {
      console.log("Dashboard - Initial data fetch triggered", { user: !!user, session: !!session })
      fetchPosts(1, activeFilters)
      initialDataLoaded.current = true
    }
  }, [viewerReady, user, session, activeFilters, fetchPosts])

  // Switched account (or another tab did, or sign-in/out changed the viewer):
  // the feed shows the viewer's own posts under review, so reload page 1 for
  // the new viewer. Skips the first load, which the effect above does.
  useEffect(() => {
    if (!viewerReady || !activeFilters || !initialDataLoaded.current) return
    if (fetchedViewer.current === cacheOwner) return
    if (savedFeedTimer.current) {
      clearTimeout(savedFeedTimer.current)
      savedFeedTimer.current = null
    }
    showingSavedFeed.current = false
    setPosts([])
    setCurrentPage(1)
    setHasMore(true)
    lastFetchedPage.current = 1
    fetchPosts(1, activeFilters, true)
  }, [viewerReady, cacheOwner, activeFilters, fetchPosts])


  // Pull to refresh: page 1 again (and the balance), then say what's new
  const handleRefresh = useCallback(async () => {
    const before = new Set(postsRef.current.map((p) => p.id))
    lastFetchedPage.current = 1
    await Promise.all([fetchPosts(1, activeFilters, true), refreshProfile?.().catch(() => {})])
    // let the new posts render before counting them
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    const added = postsRef.current.filter((p) => !before.has(p.id)).length
    return added > 0 ? `${added} new job${added === 1 ? "" : "s"}` : undefined
  }, [fetchPosts, activeFilters, refreshProfile])

  // A post was just created (here or on another screen): show it without
  // waiting out the cache
  useEffect(() => {
    const onPostsChanged = (e: Event) => {
      const goneId = (e as CustomEvent<PostsChangedDetail | null>).detail?.goneId
      if (goneId) setPosts((prev) => prev.filter((p) => p.id !== goneId))
      if (!viewerReady || !initialDataLoaded.current) return
      lastFetchedPage.current = 1
      fetchPosts(1, activeFilters, true)
    }
    window.addEventListener(POSTS_CHANGED_EVENT, onPostsChanged)
    return () => window.removeEventListener(POSTS_CHANGED_EVENT, onPostsChanged)
  }, [viewerReady, activeFilters, fetchPosts])

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (!document.hidden && posts.length === 0 && !isLoading && user && initialDataLoaded.current) {
        console.log("Dashboard - Tab became visible, reloading posts")
        setCurrentPage(1)
        lastFetchedPage.current = 1
        fetchPosts(1, activeFilters)
      }
    }

    document.addEventListener("visibilitychange", handleVisibilityChange)
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange)
  }, [posts.length, isLoading, user, activeFilters])

  useEffect(() => {
    if (!hasMore || isLoading) return
    const sentinel = sentinelRef.current
    if (!sentinel) return

    const observer = new window.IntersectionObserver(
      (entries) => {
        console.log('Infinite scroll triggered:', {
          isIntersecting: entries[0].isIntersecting,
          hasMore,
          isLoading,
          currentPage,
          lastFetchedPage: lastFetchedPage.current,
          fetchingPosts: fetchingPosts.current
        })
        if (
          entries[0].isIntersecting &&
          hasMore &&
          !isLoading &&
          !fetchingPosts.current &&
          currentPage === lastFetchedPage.current
        ) {
          console.log('✅ Fetching next page:', currentPage + 1)
          lastFetchedPage.current = currentPage + 1
          fetchPosts(currentPage + 1)
        } else if (entries[0].isIntersecting) {
          console.log('❌ Skipping infinite scroll - conditions not met')
        }
      },
      { root: null, rootMargin: "100px", threshold: 0.1 }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, isLoading, currentPage, fetchPosts])

  const handleSatsClick = () => {
    router.push("/wallet")
  }

  function handleSortChange(sort: 'proximity' | 'recency' | 'reward') {
    const prev: Partial<ActiveFilters> = (activeFilters || {})
    const newFilters = {
      count: prev.count ?? 0,
      dateFilter: prev.dateFilter ?? 'any',
      rewardRange: prev.rewardRange ?? [0, 10000],
      location: prev.location ?? '',
      searchQuery: prev.searchQuery ?? '',
      sortBy: sort,
      timestamp: prev.timestamp ?? new Date().toISOString(),
    }
    setActiveFilters(newFilters)
    localStorage.setItem('activeFilters', JSON.stringify(newFilters))
  }

  return (
    <>
      <PullToRefresh onRefresh={handleRefresh} disabled={isDesktop}>
      {/* Desktop: Side-by-side layout */}
      <div 
        data-testid="dashboard-loaded"
        className="lg:flex lg:h-[calc(100vh-64px-var(--viewing-as-h))] lg:overflow-hidden bg-background"
      >
        {/* Left Panel - Feed (scrollable) - Thinner */}
        <div className="w-full lg:w-[380px] xl:w-[420px] lg:flex-shrink-0 lg:overflow-y-auto lg:border-r lg:border-gray-200 lg:dark:border-gray-800">
          
          {/* Mobile Header - Floating sats balance pill OR sign-up CTA for anonymous */}
          <div className="lg:hidden sticky top-[var(--viewing-as-h)] z-10 bg-gradient-to-b from-background via-background to-transparent pb-2 w-full flex justify-center will-change-transform" style={{ contain: 'layout style paint', transform: 'translate3d(0,0,0)' }}>
            <div className="w-full max-w-md pt-3 px-4 relative min-h-[56px]">
              {headerState === "pending" ? (
                // Auth / profile still resolving - placeholder pill, same footprint as the balance pill
                <div className="flex items-center justify-end">
                  <div className="h-10 w-24 rounded-full bg-gray-200 dark:bg-gray-800 animate-pulse" aria-hidden="true" />
                </div>
              ) : headerState === "anonymous" ? (
                // Anonymous user - show sign-up CTA
                <div className="flex items-center justify-end gap-2 animate-in fade-in duration-200 fill-mode-both">
                  <Button 
                    onClick={() => router.push("/auth/register")}
                    size="sm"
                    className="bg-green-600 hover:bg-green-700 text-white"
                  >
                    Sign Up to Earn
                  </Button>
                </div>
              ) : (

            // Header content - fades in when ready
            <div className="flex items-center gap-3 animate-in fade-in duration-200 fill-mode-both">
              {/* Left of the balance pill, same row and height: fixes waiting on
                  my review / my fixes waiting on others (hidden when none) */}
              <div className="flex-1">
                <PendingReviewsButton />
              </div>
              {/* Sats Balance Pill */}
              <DropdownMenu open={switchMenu.open} onOpenChange={switchMenu.onOpenChange}>
                <DropdownMenuTrigger asChild>
                  <div className="relative">
                    {/* Pulse Rings - only show when balance increases */}
                    {showBalancePulse && (
                      <>
                        <div className="absolute inset-0 rounded-full border-2 border-amber-400/40 dark:border-amber-500/30 animate-ping" style={{ animationDuration: '1.5s' }}></div>
                        <div className="absolute inset-0 rounded-full border-2 border-amber-500/30 dark:border-amber-400/20 animate-ping" style={{ animationDuration: '2s', animationDelay: '0.3s' }}></div>
                        <div className="absolute inset-0 rounded-full border-2 border-amber-400/20 dark:border-amber-300/15 animate-ping" style={{ animationDuration: '2.5s', animationDelay: '0.6s' }}></div>
                      </>
                    )}
                    
                    <Button 
                      variant="ghost" 
                      className="flex items-center gap-2 h-10 px-3 bg-amber-100 rounded-full text-amber-800 hover:bg-amber-200 dark:bg-amber-950 dark:text-amber-200 dark:hover:bg-amber-900 transition-all focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0 data-[state=open]:outline-none data-[state=open]:ring-0 relative z-10"
                      aria-label="Account menu"
                    >
                      {/* Only show avatar if viewing from a child account */}
                      {isConnectedAccount && (
                        <Avatar className="h-7 w-7">
                          <AvatarImage
                            src={profile?.avatar_url ?? undefined}
                            alt={profile?.name ?? "User"}
                          />
                          <AvatarFallback>
                            <User className="h-3.5 w-3.5" />
                          </AvatarFallback>
                        </Avatar>
                      )}
                      <div className="flex items-center gap-1.5">
                        <Image src="/images/bitcoin-logo.png" alt="Bitcoin" width={14} height={14} />
                        <span className="text-sm font-medium">
                          {profile ? formatSatsValue(profile.balance) : formatSatsValue(0)}
                        </span>
                      </div>
                    </Button>
                  </div>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-72 p-2">
                  {/* Current Balance Header */}
                  <div className="px-3 py-3 border-b border-gray-200 dark:border-gray-700 mb-2">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm text-muted-foreground">Current Balance</p>
                        <p className="text-lg font-semibold">
                          {profile ? formatSatsValue(profile.balance) : formatSatsValue(0)}
                        </p>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={handleSatsClick}
                        className="text-xs"
                      >
                        View Wallet
                      </Button>
                    </div>
                  </div>

                  {/* Account Switcher Section */}
                  {connectedAccounts.length > 0 && (
                    <>
                      <div className="px-3 py-1 mb-2">
                        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                          Switch Account
                        </p>
                      </div>

                      {/* Main Account */}
                      <DropdownMenuItem
                        disabled={switchMenu.locked}
                        onSelect={(e) => switchMenu.choose(e, null)}
                        className={`flex items-center gap-3 py-3 px-3 text-base ${!isConnectedAccount ? "bg-primary/10" : ""} ${switchMenu.rowClassName(user?.id)}`}
                      >
                        <Avatar className="h-8 w-8">
                          <AvatarImage 
                            src={(!isConnectedAccount ? profile?.avatar_url : mainAccountProfile?.avatar_url ?? user?.user_metadata?.avatar_url) ?? undefined} 
                            alt={user?.user_metadata?.full_name ?? "User"} 
                          />
                          <AvatarFallback>
                            <User className="h-4 w-4" />
                          </AvatarFallback>
                        </Avatar>
                        <span className="flex-1 font-medium">{mainAccountProfile?.name || user?.user_metadata?.full_name || "Main Account"}</span>
                        <AccountSwitchRowStatus accountId={user?.id} selected={!isConnectedAccount} />
                      </DropdownMenuItem>

                      {/* Connected Accounts */}
                      {connectedAccounts.map((account: any) => (
                        <DropdownMenuItem
                          key={account.id}
                          disabled={switchMenu.locked}
                          onSelect={(e) => switchMenu.choose(e, account.id)}
                          className={`flex items-center gap-3 py-3 px-3 text-base ${activeUserId === account.id ? "bg-primary/10" : ""} ${switchMenu.rowClassName(account.id)}`}
                        >
                          <Avatar className="h-8 w-8">
                            <AvatarImage src={account.avatar_url ?? undefined} alt={account.name ?? undefined} />
                            <AvatarFallback>
                              <User className="h-4 w-4" />
                            </AvatarFallback>
                          </Avatar>
                          <span className="flex-1 font-medium">{account.name}</span>
                          <AccountSwitchRowStatus accountId={account.id} selected={activeUserId === account.id} />
                        </DropdownMenuItem>
                      ))}
                    </>
                  )}

                  {/* If no connected accounts, still show main account info */}
                  {connectedAccounts.length === 0 && (
                    <>
                      <div className="px-3 py-1 mb-2">
                        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                          Account
                        </p>
                      </div>
                      <DropdownMenuItem className="flex items-center gap-3 py-3 px-3 text-base bg-primary/10">
                        <Avatar className="h-8 w-8">
                          <AvatarImage 
                            src={profile?.avatar_url ?? undefined} 
                            alt={user?.user_metadata?.full_name ?? "User"} 
                          />
                          <AvatarFallback>
                            <User className="h-4 w-4" />
                          </AvatarFallback>
                        </Avatar>
                        <span className="flex-1 font-medium">{user?.user_metadata?.full_name || "Account"}</span>
                        <span className="text-primary">✓</span>
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
            </div>
          </div>
          {/* End Mobile Header */}
          
          {/* Desktop top padding */}
          <div className="hidden lg:block pt-4"></div>

          <div className="w-full flex justify-center lg:block">
            <div
              className={`relative w-full max-w-md lg:max-w-none pb-20 lg:pb-8 px-4 ${
                feedFade === "hidden" ? "opacity-0" : feedFade === "in" ? "opacity-100 transition-opacity duration-200" : ""
              }`}
              data-launch-feed
            >
              {/* Feed content */}
          {posts.length === 0 && isLoading ? (
            <div className="space-y-phi-4">
              <BreathingLoader message="Finding jobs near you" size="sm" className="pt-phi-2" />
              {[1, 2, 3].map((i) => (
                <div key={i} className="border rounded-2xl dark:border-gray-800 overflow-hidden relative">
                  {/* Image skeleton */}
                  <div className="w-full aspect-golden bg-gray-200 dark:bg-gray-800 animate-pulse"></div>
                  {/* Details skeleton - matches CardFooter */}
                  <div className="px-phi-4 pt-phi-3 pb-phi-3 h-[104px] flex items-start justify-between w-full relative">
                    {/* Left side: Description, Location, Travel Times, Poster info */}
                    <div className="flex flex-col space-y-2 flex-1">
                      {/* Title skeleton */}
                      <div className="h-5 bg-gray-200 dark:bg-gray-800 rounded w-3/4 mb-2 animate-pulse"></div>
                      {/* Location and Travel Times row skeleton */}
                      <div className="flex items-center space-x-2">
                        <div className="h-4 bg-gray-200 dark:bg-gray-800 rounded w-20 animate-pulse"></div>
                        <div className="h-4 bg-gray-200 dark:bg-gray-800 rounded w-16 animate-pulse"></div>
                      </div>
                      {/* Poster info and timestamp row skeleton */}
                      <div className="flex items-center space-x-2">
                        <div className="h-4 bg-gray-200 dark:bg-gray-800 rounded w-24 animate-pulse"></div>
                        <div className="h-4 bg-gray-200 dark:bg-gray-800 rounded w-12 animate-pulse"></div>
                        <div className="h-4 bg-gray-200 dark:bg-gray-800 rounded w-16 animate-pulse"></div>
                      </div>
                    </div>
                    {/* Bitcoin icon and badge placeholder */}
                    <div style={{ position: "relative", width: "48px", height: "48px" }}>
                      <div className="bg-gray-200 dark:bg-gray-800 rounded-full animate-pulse" style={{ width: 43, height: 43, position: 'absolute', top: 0, left: 2 }}></div>
                      <div className="bg-gray-200 dark:bg-gray-800 rounded-full animate-pulse" style={{
                        position: "absolute",
                        bottom: "-16px",
                        left: "50%",
                        transform: "translateX(-50%)",
                        width: "40px",
                        height: "24px",
                        zIndex: 3,
                      }}></div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-phi-4">
              {posts.length > 0 ? (
                <>
                  {(() => {
                    const shownPosts = posts
                      .map((post: any) => withLiveReviewState(post, pendingReviewById, resolvedReviews, pendingReviewsLoaded))
                      .filter(Boolean) as any[]
                    // Photo-less cards are colour blocks; keep neighbours different colours
                    const blockColors = assignBigWordsColors(shownPosts)
                    return shownPosts.map((shown: any) => (
                      <div
                        key={shown.id}
                        className={arrivedIds.has(shown.id) ? "animate-in fade-in slide-in-from-top-2 duration-300" : undefined}
                      >
                        <PostCard
                          post={shown}
                          bigWordsColorName={blockColors.get(String(shown.id))}
                          reviewable={!!(activeUserId || user?.id) && (shown.user_id || shown.userId) === (activeUserId || user?.id)}
                        />
                      </div>
                    ))
                  })()}
                  {/* Infinite scroll sentinel */}
                  {hasMore && (
                    <div ref={sentinelRef} className="flex justify-center mt-6" style={{ minHeight: 40 }}>
                      {isLoading ? (
                        <div className="space-y-6 w-full">
                          <div className="border rounded-lg dark:border-gray-800 overflow-hidden">
                            <div className="w-full h-48 bg-gray-200 dark:bg-gray-800 animate-pulse"></div>
                            <div className="p-4">
                              <div className="h-5 bg-gray-200 dark:bg-gray-800 rounded w-3/4 mb-2 animate-pulse"></div>
                              <div className="h-4 bg-gray-200 dark:bg-gray-800 rounded w-full mb-1 animate-pulse"></div>
                              <div className="h-4 bg-gray-200 dark:bg-gray-800 rounded w-2/3 animate-pulse"></div>
                            </div>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  )}
                </>
              ) : (
                <div className="p-8 text-center border rounded-lg dark:border-gray-800 bg-white/90 dark:bg-background/90">
                  <div className="flex flex-col items-center">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      width="48"
                      height="48"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="text-muted-foreground mb-4"
                    >
                      <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
                      <circle cx="12" cy="13" r="3" />
                    </svg>
                    <p className="text-lg font-medium mb-2">No issues found</p>
                    <p className="text-muted-foreground mb-6">
                      {activeFilters && activeFilters.count > 0
                        ? "Try removing some filters to see more results"
                        : "Be the first to post an issue in your community"}
                    </p>
                    <Button onClick={() => router.push("/post/new")} className="flex items-center gap-2">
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
                      >
                        <path d="M12 5v14" />
                        <path d="M5 12h14" />
                      </svg>
                      Post a new issue
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
            </div>
          </div>
        </div>
        {/* End Left Panel */}

        {/* Right Panel - Map (Desktop only). Only mounted at lg+ so phones
            don't download and initialize Google Maps for a hidden map. */}
        <div className="hidden lg:block flex-1 relative">
          {isDesktop && (
            <MapView 
              posts={[]}
              isModal={true}
              onNewIssue={() => router.push("/post/new")}
              showPreviewCard={true}
              hideSearchOverlay={true}
            />
          )}
        </div>
      </div>
      </PullToRefresh>
      
      {/* Donation Modal */}
      <DonationModal
        open={showDonationModal}
        onOpenChange={(open) => {
          if (!open) closeDonationModal()
        }}
      />
    </>
  )
}
