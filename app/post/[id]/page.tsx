"use client"

import { withAssignees } from "@/lib/post-assignees"
import { useState, useEffect, useRef, useMemo } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import Image from "next/image"
import { formatDistanceToNow } from "date-fns"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent } from "@/components/ui/card"
import { toast } from "@/components/ui/toast"
import { useAuth } from "@/components/auth-provider"
import { CameraCapture } from "@/components/camera-capture" // CORRECTED IMPORT
import { getCurrentLocation } from "@/lib/mock-location"
import { formatSatsValue } from "@/lib/utils"
import { BitcoinLogo } from "@/components/bitcoin-logo"
import { notifyPostGone } from "@/lib/feed-events"
import { BigWordsPanel, rememberedBigWordsColor } from "@/components/big-words-panel"
import { jobHeading } from "@/lib/job-heading"
import { createBrowserSupabaseClient } from "@/lib/supabase"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Textarea } from "@/components/ui/textarea"
import { Label } from "@/components/ui/label"
import type { Post } from "@/lib/types"
import { renderTextWithLinks } from "@/lib/linkify"
import { reverseGeocode } from "@/lib/geocoding"
import { uploadImage, generateImagePath, isBase64Image } from "@/lib/storage"
// Add the new server actions to imports
import { markPostFixedAnonymouslyAction, submitAnonymousFixForReviewAction, submitLoggedInFixForReviewAction, closeIssueAction, deletePostAction, recordDeviceRejectionAction } from "@/app/actions/post-actions"
import { Clock, Lock, MoreHorizontal, PawPrint, Share, User, X } from "lucide-react"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { POSTS_CHANGED_EVENT, markFixWithdrawnHere, refreshPendingReviews, usePendingReviews } from "@/components/pending-reviews"
import { LightningInvoiceModal } from "@/components/lightning-invoice-modal"
import { saveClaimToken } from "@/lib/anonymous-claim"
import { AnonymousFixSubmissionModal } from "@/components/anonymous-fix-submission-modal"
import { v4 as uuidv4 } from "uuid"
import dynamic from "next/dynamic"
import PostDetailSkeleton from "@/components/post-detail-skeleton"
import { usePendingPost, consumePendingPost, watchPendingPost, claimFailedPendingPost } from "@/lib/pending-post-store"
import { StaticMapWidget } from "@/components/static-map-widget"
import { TreasurePile } from "@/components/treasure-pile"
import { BottomSheet, BottomSheetContent, BottomSheetTitle, BottomSheetDescription, BottomSheetTrigger } from "@/components/ui/bottom-sheet"

// Dynamically import the map to avoid SSR issues with Google Maps
const PostDetailMap = dynamic(
  () => import("@/components/post-detail-map").then((mod) => mod.PostDetailMap),
  { 
    ssr: false,
    loading: () => (
      <div className="w-full h-full bg-gray-100 dark:bg-gray-800 animate-pulse rounded-xl flex items-center justify-center">
        <span className="text-gray-400">Loading map...</span>
      </div>
    )
  }
)
// Removed direct import of sendIssueFixedEmail and sendFixSubmittedForReviewEmail - should only be called from server actions

export default function PostDetailPage({ params }: { params: { id: string } }) {
  // const { id } = useParams() // params.id is used directly
  const searchParams = useSearchParams()
  const [showAnonymousRewardOptions, setShowAnonymousRewardOptions] = useState(false)
  const [anonymousFixedPostId, setAnonymousFixedPostId] = useState<string | null>(null)
  const [post, setPost] = useState<Post | null>(null)
  const [loading, setLoading] = useState(true)
  const [submittingFix, setSubmittingFix] = useState(false)
  const [fixImage, setFixImage] = useState<string | null>(null)
  const [showCamera, setShowCamera] = useState(false)
  const [showBeforeAfter, setShowBeforeAfter] = useState(false)
  const [currentLocation, setCurrentLocation] = useState(getCurrentLocation())
  const [fixerProfile, setFixerProfile] = useState<{ name: string; username: string; avatar_url: string | null } | null>(null)
  const [fixerNote, setFixerNote] = useState("")
  const [showNoteDialog, setShowNoteDialog] = useState(false)
  const [showTextProofForm, setShowTextProofForm] = useState(false)
  const [fixProofText, setFixProofText] = useState("")
  const router = useRouter()
  const { user, profile, updateBalance, activeUserId, refreshProfile, connectedAccounts, mainAccountProfile, sessionLoaded, accountResolved } = useAuth() // user can be null for anonymous
  // The signed-in parent's child accounts: a parent may review for a child who
  // owns the post or admins its group (enforced server-side too)
  // The child account the app is switched to (the server verifies it), if any
  const actingForUserId = activeUserId && user && activeUserId !== user.id ? activeUserId : null
  const supabase = createBrowserSupabaseClient()
  const [displayLocation, setDisplayLocation] = useState<string>("")
  const [isReviewing, setIsReviewing] = useState(false)
  const [showWithdrawSheet, setShowWithdrawSheet] = useState(false)
  const [isWithdrawing, setIsWithdrawing] = useState(false)
  const [showLightningModal, setShowLightningModal] = useState(false)
  const [showAnonymousFixSubmissionModal, setShowAnonymousFixSubmissionModal] = useState(false)
  const [pendingAnonymousFixPostId, setPendingAnonymousFixPostId] = useState<string | null>(null)
  const [showContent, setShowContent] = useState(false)
  const [showFullscreenImage, setShowFullscreenImage] = useState(false)
  const [fullscreenImageSrc, setFullscreenImageSrc] = useState<string | null>(null)
  const [bitcoinPrice, setBitcoinPrice] = useState<number | null>(null)
  const [deadline, setDeadline] = useState<Date | null>(null)
  // Bumped to reload the post when its status changes elsewhere
  const [postVersion, setPostVersion] = useState(0)
  // Was the ⋯ menu opened by a tap/click (vs the keyboard)?
  const moreMenuOpenedByPointer = useRef(false)
  const [showDeadlinePicker, setShowDeadlinePicker] = useState(false)
  
  // Close issue dialog state
  const [showCloseIssueDialog, setShowCloseIssueDialog] = useState(false)
  const [selectedFixerUsername, setSelectedFixerUsername] = useState<string>("")
  const [fixerSearchQuery, setFixerSearchQuery] = useState<string>("")
  const [searchedFixerProfile, setSearchedFixerProfile] = useState<{ id: string; username: string; name: string; avatar_url: string | null } | null>(null)
  const [usernameSearchResults, setUsernameSearchResults] = useState<{ id: string; username: string; name: string; avatar_url: string | null }[]>([])
  const [isSearchingUsername, setIsSearchingUsername] = useState(false)
  const [hasSearchedUsername, setHasSearchedUsername] = useState(false)
  const [isClosingIssue, setIsClosingIssue] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [isDeletingPost, setIsDeletingPost] = useState(false)
  const [familyMembers, setFamilyMembers] = useState<{ id: string; username: string; name: string; avatar_url: string | null; balance?: number }[]>([])
  
  
  // Group admin status - allows group admins to approve fixes for any post in their group
  const [isGroupAdmin, setIsGroupAdmin] = useState(false)
  const [groupAdminCheckComplete, setGroupAdminCheckComplete] = useState(false)
  
  // Device fix review - dedicated UI for reviewing device-submitted fixes
  const [showDeviceFixReview, setShowDeviceFixReview] = useState(false)
  // Set once the device review screen is left (approved, sent back, closed),
  // so the page doesn't jump back into it while the post refreshes.
  const [deviceReviewClosed, setDeviceReviewClosed] = useState(false)
  const [deviceFixerProfile, setDeviceFixerProfile] = useState<{ id: string; username: string; name: string; avatar_url: string | null } | null>(null)
  const [isRejectingDeviceFix, setIsRejectingDeviceFix] = useState(false)

  // Fetch family_members for fixer suggestions
  useEffect(() => {
    const fetchFamilyMembers = async () => {
      if (!user) return
      
      const { data, error } = await supabase
        .from('family_members')
        .select('member_id, profiles!family_members_member_id_fkey(id, username, name, avatar_url)')
        .eq('user_id', user.id)
      
      if (error) {
        console.error('Error fetching family members:', error)
        return
      }
      
      const members = data
        ?.map((row: any) => row.profiles)
        .filter((profile: any) => profile !== null) || []
      
      setFamilyMembers(members)
    }
    
    fetchFamilyMembers()
  }, [user, supabase])

  // Check if user is a group admin for this post's group
  // This allows group admins to approve fixes for any post in their group
  useEffect(() => {
    let cancelled = false
    const checkGroupAdminStatus = async () => {
      // Reset when user or post changes
      setIsGroupAdmin(false)
      setGroupAdminCheckComplete(false)

      // Until a restored "viewing as" account is verified we don't know
      // whose rights to check: stay incomplete (review UI waits)
      if (user && !accountResolved) return
      
      // Need user, post, and post must be in a group
      if (!user || !post?.group_id) {
        // No group to check, mark as complete
        setGroupAdminCheckComplete(true)
        return
      }
      
      // Only the account in view: a parent reviews as a child only after
      // switching to that child (same rule the server enforces)
      const candidates = [activeUserId || user.id]
      
      const { data, error } = await supabase
        .from('group_members')
        .select('role')
        .eq('group_id', post.group_id)
        .in('user_id', candidates)
        .eq('status', 'approved')
        .eq('role', 'admin')
        .limit(1)
      
      // Switched account meanwhile: a newer check decides
      if (cancelled) return
      if (!error && data && data.length > 0) {
        setIsGroupAdmin(true)
      }
      setGroupAdminCheckComplete(true)
    }
    
    checkGroupAdminStatus()
    return () => {
      cancelled = true
    }
  }, [user, activeUserId, accountResolved, post?.group_id, supabase])

  // Handle ?verify=true&fixer=username query params (from SatoshiPet device email)
  useEffect(() => {
    const verify = searchParams.get('verify')
    const fixer = searchParams.get('fixer')
    
    // Only trigger once when post is loaded and we have the verify param
    // NOTE: We don't do frontend authorization checks here - let the backend handle it
    // This avoids race conditions with the async group admin check
    if (verify === 'true' && post && !post.fixed && !loading) {
      // SECURITY: Must be logged in to verify a fix
      if (!user) {
        // Redirect to login with return URL to come back here
        const returnUrl = `/post/${params.id}?verify=true${fixer ? `&fixer=${fixer}` : ''}`
        router.push(`/auth/login?redirect=${encodeURIComponent(returnUrl)}&reason=review_fix`)
        return
      }
      
      // Clear the query params from URL immediately to prevent re-triggering
      router.replace(`/post/${params.id}`, { scroll: false })
      
      // If fixer username is provided, show the dedicated device fix review UI
      if (fixer) {
        // Search for the fixer profile to display their info
        const searchFixer = async () => {
          const { data } = await supabase
            .from('profiles')
            .select('id, username, name, avatar_url')
            .eq('username', fixer)
            .single()
          
          if (data) {
            // Shown only to someone who can approve it (see mayReviewFix
            // below); the fixer and anyone else get the job page instead
            setDeviceFixerProfile(data)
            setShowDeviceFixReview(true)
          } else {
            // Fixer not found, fall back to close issue dialog
            setSelectedFixerUsername(fixer)
            setShowCloseIssueDialog(true)
          }
        }
        searchFixer()
      } else {
        // No fixer specified, show regular close issue dialog
        setShowCloseIssueDialog(true)
      }
    }
  }, [searchParams, post, loading, supabase, router, params.id, user])

  // A fix marked done on a SatoshiPet has no photo or proof text, so the
  // regular review block never shows: open the device review screen for
  // whoever can approve it (the poster or a group admin).
  const autoOpenedDeviceReview = useRef<string | null>(null)
  // Mirrors deviceReviewClosed for async callbacks (they see stale state)
  const deviceReviewClosedRef = useRef(false)
  const closeDeviceFixReview = () => {
    deviceReviewClosedRef.current = true
    setShowDeviceFixReview(false)
    setDeviceReviewClosed(true)
  }
  useEffect(() => {
    if (!post || loading || !user || !accountResolved) return
    if (post.fixed || !post.under_review || !post.submitted_fix_by_id) return
    if (post.submitted_fix_image_url || post.submitted_fix_proof_text) return
    const viewer = activeUserId || user.id
    const isOwner = post.user_id === viewer
    // The poster can review straight away; a group admin waits for that check
    // (and can't review their own fix)
    if (!isOwner && (!groupAdminCheckComplete || !isGroupAdmin || post.submitted_fix_by_id === viewer)) return
    if (autoOpenedDeviceReview.current === post.id) return
    autoOpenedDeviceReview.current = post.id
    supabase
      .from("profiles")
      .select("id, username, name, avatar_url")
      .eq("id", post.submitted_fix_by_id)
      .single()
      .then(({ data }) => {
        // The viewer left the review screen while this loaded: don't reopen it
        if (deviceReviewClosedRef.current) return
        if (data) {
          setDeviceFixerProfile(data)
          setShowDeviceFixReview(true)
        } else {
          // Fixer not found: fall back to the issue page rather than a review screen that can't approve
          deviceReviewClosedRef.current = true
          setDeviceReviewClosed(true)
        }
      })
  }, [post, loading, user, activeUserId, accountResolved, isGroupAdmin, groupAdminCheckComplete, supabase])

  // Fetch Bitcoin price on mount
  useEffect(() => {
    const fetchBitcoinPrice = async () => {
      try {
        const response = await fetch("/api/bitcoin-price")
        if (response.ok) {
          const data = await response.json()
          if (data.price && typeof data.price === 'number') {
            setBitcoinPrice(data.price)
          }
        }
      } catch (error) {
        console.warn("Failed to fetch Bitcoin price:", error)
      }
    }
    fetchBitcoinPrice()
  }, [])

  // Calculate USD value from sats
  const calculateUsdValue = (sats: number) => {
    if (!bitcoinPrice) return null
    const btcAmount = sats / 100000000
    const usdValue = btcAmount * bitcoinPrice
    return usdValue.toFixed(2)
  }

  const formatAbbreviatedTimeRemaining = (date: Date): string => {
    const diff = Math.floor((date.getTime() - Date.now()) / 1000)
    if (diff <= 0) return 'soon'
    if (diff < 3600) return `${Math.floor(diff / 60)}m`
    if (diff < 86400) return `${Math.floor(diff / 3600)}h`
    if (diff < 604800) return `${Math.floor(diff / 86400)}d`
    return `${Math.floor(diff / 604800)}w`
  }

  const handleUpdateDeadline = async (newDate: Date | null) => {
    if (!post) return
    // Require auth to edit deadline
    if (!user) {
      const returnUrl = `/post/${params.id}`
      router.push(`/auth/login?redirect=${encodeURIComponent(returnUrl)}&reason=edit_deadline`)
      return
    }
    try {
      const effectiveUserId = activeUserId || user.id
      const { updatePostExpirationAction } = await import("@/app/actions/post-actions")
      const result = await updatePostExpirationAction(post.id, effectiveUserId, newDate ? newDate.toISOString() : null)
      if (result.success) {
        setDeadline(newDate)
        toast.success(newDate ? "Deadline updated" : "Deadline removed")
      } else {
        toast.error("Error", { description: result.error || "Failed to update deadline" })
      }
    } catch (error) {
      console.error("Error updating deadline:", error)
      toast.error("Error", { description: "Failed to update deadline" })
    }
  }

  // Handle fullscreen image viewer
  const openFullscreenImage = (imageSrc: string) => {
    setFullscreenImageSrc(imageSrc)
    setShowFullscreenImage(true)
    // Prevent body scroll
    document.body.style.overflow = 'hidden'
  }

  const closeFullscreenImage = () => {
    setShowFullscreenImage(false)
    setFullscreenImageSrc(null)
    // Restore body scroll
    document.body.style.overflow = 'unset'
  }

  // Handle escape key to close fullscreen image
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && showFullscreenImage) {
        closeFullscreenImage()
      }
    }
    
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [showFullscreenImage])

  // Handle share functionality
  const handleShare = async () => {
    const shareUrl = `${window.location.origin}/post/${params.id}`
    const shareText = `${post?.title || 'Check out this issue'} - ${displayLocation} ${shareUrl}`
    
    // Check if it's a mobile device
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
    
    // Only use native share on mobile devices
    if (isMobile && navigator.share) {
      const shareData = {
        title: post?.title || 'Check out this issue',
        text: shareText, // Include URL in text for apps like Signal
      }
      
      try {
        await navigator.share(shareData)
      } catch (error) {
        // User cancelled or error occurred
        if ((error as Error).name !== 'AbortError') {
          console.error('Error sharing:', error)
        }
      }
    } else {
      // Always use clipboard on desktop - just the URL
      try {
        await navigator.clipboard.writeText(shareUrl)
        toast.success("Link copied!", {
          description: "Post link copied to clipboard",
        })
      } catch (error) {
        console.error('Error copying to clipboard:', error)
        toast.error("Error", {
          description: "Could not copy link",
        })
      }
    }
  }

  // Force hide bottom nav when camera is shown
  useEffect(() => {
    if (showCamera || showBeforeAfter || showTextProofForm) {
      document.body.classList.add("camera-active")
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href)
        if (showCamera) {
          url.searchParams.set("camera", "active")
        }
        if (showBeforeAfter) {
          url.searchParams.set("comparison", "active")
        }
        window.history.replaceState({}, "", url.toString())
      }
    } else {
      document.body.classList.remove("camera-active")
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href)
        if (url.searchParams.has("camera")) {
          url.searchParams.delete("camera")
        }
        if (url.searchParams.has("comparison")) {
          url.searchParams.delete("comparison")
        }
        window.history.replaceState({}, "", url.toString())
      }
    }
    return () => {
      document.body.classList.remove("camera-active")
    }
  }, [showCamera, showBeforeAfter, showTextProofForm])

  // Cleanup: ensure body scroll is restored when component unmounts
  useEffect(() => {
    return () => {
      document.body.style.overflow = 'unset'
      document.body.classList.remove("camera-active")
    }
  }, [])

  // MOBILE FIX: Scroll to top on page mount to handle mobile browser URL bar state
  useEffect(() => {
    // Scroll to top immediately on mount
    window.scrollTo(0, 0)
    
    // Also reset scroll after a short delay to handle async rendering
    const timeoutId = setTimeout(() => {
      window.scrollTo(0, 0)
    }, 50)
    
    return () => clearTimeout(timeoutId)
  }, [])

  // EARLY LOGIN CHECK: If this is a verify flow and user isn't logged in, redirect to login first
  // This prevents "Post not found" for private group posts when user isn't authenticated
  useEffect(() => {
    const verify = searchParams.get('verify')
    const fixer = searchParams.get('fixer')
    
    // If this is a verify flow and user isn't authenticated, redirect to login
    // We check this BEFORE fetching the post because RLS will block the fetch for private groups
    // Wait for sessionLoaded to be true to avoid redirecting during initial auth check
    if (verify === 'true' && sessionLoaded && !user) {
      const returnUrl = `/post/${params.id}?verify=true${fixer ? `&fixer=${fixer}` : ''}`
      router.push(`/auth/login?redirect=${encodeURIComponent(returnUrl)}&reason=review_fix`)
    }
  }, [searchParams, user, sessionLoaded, params.id, router])

  // REVIEW FLOW: Handle ?review=true query param (from fix submitted email)
  // This ensures the user is logged in to see the review interface
  useEffect(() => {
    const review = searchParams.get('review')
    
    // If this is a review flow and user isn't authenticated, redirect to login
    if (review === 'true' && sessionLoaded && !user) {
      const returnUrl = `/post/${params.id}?review=true`
      router.push(`/auth/login?redirect=${encodeURIComponent(returnUrl)}&reason=review_fix`)
      return
    }
    
    // If user is logged in but not the post owner or group admin, show them an error
    // Wait for groupAdminCheckComplete to avoid race condition with async group admin check
    if (review === 'true' && sessionLoaded && user && post && !loading && groupAdminCheckComplete) {
      const viewer = activeUserId || user.id
      const isOwner = post.user_id === viewer
      const canReview = isOwner || (isGroupAdmin && post.submitted_fix_by_id !== viewer)
      
      if (!canReview) {
        toast.error("Not authorized", {
          description: "Switch to the account that posted this issue (or a group admin) to review this fix.",
        })
        // Clear the review param but keep them on the page
        router.replace(`/post/${params.id}`, { scroll: false })
        return
      }
      
      // If authorized but post is not under review, let them know
      if (!post.under_review) {
        toast.info("No fix to review", {
          description: "This issue doesn't currently have a pending fix to review.",
        })
        router.replace(`/post/${params.id}`, { scroll: false })
        return
      }
      
      // Clear the review param - the UI will naturally show the review interface
      router.replace(`/post/${params.id}`, { scroll: false })
    }
  }, [searchParams, user, sessionLoaded, post, loading, activeUserId, isGroupAdmin, groupAdminCheckComplete, params.id, router])

  // A post submitted from /post/new may still be being created in the
  // background: keep the skeleton up until it lands (never "not found").
  const pendingSubmission = usePendingPost(params.id)
  const pendingStatus = pendingSubmission?.status
  // A failed entry stays in the store (status "error"), so the page never
  // fetches, and never shows "not found", for a post that won't exist.
  const awaitingSubmission = pendingStatus === "pending" || pendingStatus === "error"

  useEffect(() => watchPendingPost(params.id), [params.id])

  // Submission failed: say why and go back to the editor with the draft restored.
  useEffect(() => {
    if (pendingStatus !== "error") return
    const entry = claimFailedPendingPost(params.id)
    if (!entry) return
    toast.error("Post not created", {
      description: entry.error || "There was an error creating your post.",
    })
    router.replace("/post/new")
  }, [pendingStatus, params.id, router])

  useEffect(() => {
    if (awaitingSubmission) return
    const fetchPost = async () => {
      try {
        if (supabase) {
          const { data, error } = await supabase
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
            `, !!user))
            .eq("id", params.id)
            .single()
          // Set when this post was just created from /post/new (consumed once).
          const justCreated = consumePendingPost(params.id)
          if (data && !error) {
            setPost(data)
            setLoading(false)
            // Show content immediately for faster perceived performance
            setShowContent(true)
            // Just created from /post/new: celebrate now that the post is on screen.
            if (justCreated) {
              toast.success("🎉 Post created!", {
                description: "Your issue has been posted successfully ✅",
              })
            }
            return
          }
        }
      } catch (error) {
        console.error("Error fetching post:", error)
        toast.error("Error", {
          description: "Could not load the post details",
        })
      } finally {
        setLoading(false)
      }
    }
    fetchPost()
  }, [params.id, toast, supabase, awaitingSubmission, postVersion, !!user])

  // Keep the page live: when this post's status changes elsewhere (a fix is
  // submitted, approved or sent back, the post is deleted) reload it, so e.g.
  // the poster lands in the review state without refreshing. Checks a few
  // fields every 20s while visible, and right away when the review counter
  // reports a change to this post.
  const liveStatusRef = useRef<string | null>(null)
  useEffect(() => {
    liveStatusRef.current = post
      ? [post.under_review, post.fixed, post.deleted_at, post.submitted_fix_by_id, post.submitted_fix_at].join("|")
      : null
  }, [post])
  useEffect(() => {
    if (awaitingSubmission || !supabase) return
    let cancelled = false
    const checkStatus = async () => {
      if (document.visibilityState === "hidden" || liveStatusRef.current === null) return
      const { data } = await supabase
        .from("posts")
        .select("under_review, fixed, deleted_at, submitted_fix_by_id, submitted_fix_at")
        .eq("id", params.id)
        .maybeSingle()
      if (cancelled || !data) return
      const latest = [data.under_review, data.fixed, data.deleted_at, data.submitted_fix_by_id, data.submitted_fix_at].join("|")
      if (liveStatusRef.current !== null && latest !== liveStatusRef.current) {
        liveStatusRef.current = latest
        setPostVersion((v) => v + 1)
      }
    }
    const interval = window.setInterval(checkStatus, 20_000)
    const onVisible = () => {
      if (document.visibilityState === "visible") checkStatus()
    }
    const onPostsChanged = (e: Event) => {
      const ids = (e as CustomEvent<{ ids?: string[] }>).detail?.ids
      if (!ids || ids.includes(params.id)) checkStatus()
    }
    document.addEventListener("visibilitychange", onVisible)
    window.addEventListener(POSTS_CHANGED_EVENT, onPostsChanged)
    return () => {
      cancelled = true
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", onVisible)
      window.removeEventListener(POSTS_CHANGED_EVENT, onPostsChanged)
    }
  }, [params.id, supabase, awaitingSubmission])


  useEffect(() => {
    const handleStorageChange = () => {
      setCurrentLocation(getCurrentLocation())
    }
    window.addEventListener("storage", handleStorageChange)
    return () => window.removeEventListener("storage", handleStorageChange)
  }, [])

  useEffect(() => {
    const convertLocation = async () => {
      if (post) {
        if (post.city) {
          setDisplayLocation(post.city)
          return
        }
        if (post.location && !post.location.includes(",")) {
          setDisplayLocation(post.location)
          return
        }
        if (post.latitude && post.longitude) {
          try {
            const cityName = await reverseGeocode(post.latitude, post.longitude)
            setDisplayLocation(cityName)
          } catch (error) {
            console.error("Error converting coordinates to city:", error)
            setDisplayLocation(post.location || "Unknown")
          }
        } else {
          setDisplayLocation(post.location || "Unknown")
        }
      }
    }
    convertLocation()
  }, [post])

  // Sync local deadline state with loaded post
  useEffect(() => {
    if (post?.expires_at) {
      try {
        setDeadline(new Date(post.expires_at))
      } catch {
        setDeadline(null)
      }
    } else {
      setDeadline(null)
    }
  }, [post?.expires_at])

  // Fetch fixer profile when post data is available and fixed_by exists
  useEffect(() => {
    const fetchFixerDetails = async () => {
      if (post?.fixed_by && supabase) {
        const { data, error } = await supabase
          .from("profiles")
          .select("name, username, avatar_url")
          .eq("id", post.fixed_by)
          .single()
        if (data) {
          setFixerProfile(data)
        } else {
          console.error("Error fetching fixer profile:", error?.message)
        }
      }
    }
    if (post?.fixed_by) {
      fetchFixerDetails()
    }
  }, [post?.fixed_by, supabase])

  const handleCaptureFixImage = (imageSrc: string) => {
    setFixImage(imageSrc)
    setShowCamera(false)
    setShowBeforeAfter(true)
  }

  const handleRetakePhoto = () => {
    setShowBeforeAfter(false)
    setShowCamera(true)
  }

  const handleSaveNote = () => {
    setShowNoteDialog(false)
    toast.success("Note saved", {
      description: "Your note has been added to the fix",
    })
  }

  const handleSubmitTextProof = async () => {
    if (!fixProofText.trim()) {
      toast.error("Proof required", {
        description: "Please describe how you completed this task, including any relevant links.",
      })
      return
    }
    if (!post) {
      toast.error("Error", { description: "Post data not loaded." })
      return
    }

    setSubmittingFix(true)
    try {
      if (user) {
        const userId = activeUserId || user.id
        const result = await submitLoggedInFixForReviewAction({
          postId: post.id,
          userId,
          fixImageUrl: null,
          fixerNote: fixerNote || null,
          aiConfidence: null,
          aiAnalysis: null,
          fixProofText: fixProofText.trim(),
        })

        if (result.success) {
          const nowIso = new Date().toISOString()
          setPost((prevPost) =>
            prevPost
              ? {
                  ...prevPost,
                  claimed: true,
                  under_review: true,
                  submitted_fix_image_url: null,
                  submitted_fix_note: fixerNote || "",
                  submitted_fix_proof_text: fixProofText.trim(),
                  submitted_fix_by: userId,
                  submitted_fix_by_name: profile?.name || user.email || "Unknown",
                  submitted_fix_by_avatar: profile?.avatar_url || null,
                  submitted_fix_at: nowIso,
                  ai_confidence_score: null,
                  ai_analysis: null,
                  fixed: false,
                  fixed_by_is_anonymous: false,
                }
              : null,
          )
          setShowTextProofForm(false)
          toast.success("Fix Submitted for Review", {
            description: "The post owner will be notified to review your fix.",
          })
        } else {
          toast.error("Error Submitting for Review", {
            description: result.error || "Could not submit your fix for review.",
          })
        }
      } else {
        const actionResult = await submitAnonymousFixForReviewAction(
          post.id,
          null,
          fixerNote || null,
          null,
          null,
          fixProofText.trim(),
        )

        if (actionResult.success) {

          saveClaimToken(post.id, actionResult.claimToken)
          const nowIso = new Date().toISOString()
          setPost((prevPost) =>
            prevPost
              ? {
                  ...prevPost,
                  claimed: true,
                  under_review: true,
                  submitted_fix_image_url: null,
                  submitted_fix_note: fixerNote || "",
                  submitted_fix_proof_text: fixProofText.trim(),
                  submitted_fix_by_name: "Anonymous Fixer (Pending Review)",
                  submitted_fix_at: nowIso,
                  ai_confidence_score: null,
                  ai_analysis: null,
                  fixed: false,
                  fixed_by_is_anonymous: false,
                }
              : null,
          )
          setShowTextProofForm(false)
          setPendingAnonymousFixPostId(post.id)
          setShowAnonymousFixSubmissionModal(true)
        } else {
          toast.error("Error Submitting for Review", {
            description: actionResult.error || "Could not submit your anonymous fix for review.",
          })
        }
      }
    } catch (error) {
      console.error("Error submitting text proof:", error)
      toast.error("Error", {
        description: "An unexpected error occurred. Please try again.",
      })
    } finally {
      setSubmittingFix(false)
    }
  }

  const handleSubmitFix = async () => {
    if (!fixImage) {
      toast.error("Image required", {
        description: "Please take a photo of the fixed issue",
      })
      return
    }
    if (!post) {
      toast.error("Error", { description: "Post data not loaded." })
      return
    }

    setSubmittingFix(true)
    try {
      // Upload fix image to storage if it's base64
      let finalFixImageUrl = fixImage
      if (fixImage && isBase64Image(fixImage)) {
        console.log("📤 Uploading fix image to storage...")
        const imagePath = generateImagePath(user?.id || "anonymous", "fixes")
        const { url, error: uploadError } = await uploadImage(fixImage, imagePath)
        
        if (uploadError || !url) {
          console.error("Failed to upload fix image:", uploadError)
          toast.error("Upload Error", {
            description: "Failed to upload fix image. Please try again.",
          })
          setSubmittingFix(false)
          return
        }
        
        finalFixImageUrl = url
        console.log("✅ Fix image uploaded successfully")
      }

      // Image-less post: skip AI verification entirely and route to manual review
      if (!post.has_image) {
        console.log("🔍 FIX SUBMISSION - Image-less post detected, skipping AI verification")
        
        if (user) {
          // Logged-in user: submit for review
          const userId = activeUserId || user.id
          const result = await submitLoggedInFixForReviewAction({
            postId: post.id,
            userId,
            fixImageUrl: finalFixImageUrl || '',
            fixerNote: fixerNote,
            aiConfidence: null,
            aiAnalysis: null,
          })

          if (result.success) {
            setPost((prevPost) =>
              prevPost
                ? {
                    ...prevPost,
                    claimed: true,
                    under_review: true,
                    submitted_fix_image_url: finalFixImageUrl || "",
                    submitted_fix_note: fixerNote || "",
                    submitted_fix_by: userId,
                    submitted_fix_by_name: profile?.name || user.email || "Unknown",
                    submitted_fix_by_avatar: profile?.avatar_url || null,
                    ai_confidence_score: null,
                    ai_analysis: null,
                    fixed: false,
                    fixed_by_is_anonymous: false,
                  }
                : null,
            )
            toast.success("Fix Submitted for Review", {
              description: "The post owner will be notified to review your fix.",
            })
          } else {
            toast.error("Error Submitting for Review", {
              description: result.error || "Could not submit your fix for review.",
            })
          }
        } else {
          // Anonymous fixer: submit for review (do NOT auto-approve)
          const actionResult = await submitAnonymousFixForReviewAction(
            post.id,
            finalFixImageUrl || "",
            fixerNote,
            null, // aiConfidence is null for image-less posts
            null, // aiAnalysis is null for image-less posts
          )

          if (actionResult.success) {

            saveClaimToken(post.id, actionResult.claimToken)
            setPost((prevPost) =>
              prevPost
                ? {
                    ...prevPost,
                    claimed: true,
                    under_review: true,
                    submitted_fix_image_url: finalFixImageUrl || "",
                    submitted_fix_note: fixerNote || "",
                    submitted_fix_by_name: "Anonymous Fixer (Pending Review)",
                    ai_confidence_score: null,
                    ai_analysis: null,
                    fixed: false,
                    fixed_by_is_anonymous: false,
                  }
                : null,
            )
            // Show modal to prompt for Lightning address or account creation
            setPendingAnonymousFixPostId(post.id)
            setShowAnonymousFixSubmissionModal(true)
          } else {
            toast.error("Error Submitting for Review", {
              description: actionResult.error || "Could not submit your anonymous fix for review.",
            })
          }
        }
        setSubmittingFix(false)
        return // Early return - skip AI verification flow
      }

      console.log("🔍 FIX SUBMISSION - Starting AI verification process")
      const verificationResponse = await fetch("/api/verify-fix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          beforeImage: post?.imageUrl || post?.image_url,
          afterImage: finalFixImageUrl,
          description: post?.description,
          title: post?.title,
        }),
      })
      console.log("🔍 FIX SUBMISSION - Verification API response status:", verificationResponse.status)
      // If the AI check is down, the fix still goes to the poster for a
      // manual review (the low-confidence path below) instead of failing.
      // Approval never relies on this number: the server re-checks.
      let verificationResult: { confidence: number; reasoning: string | null }
      if (verificationResponse.ok) {
        verificationResult = await verificationResponse.json()
      } else {
        const errorData = await verificationResponse.text().catch(() => "")
        console.error("🔍 FIX SUBMISSION - AI verification unavailable, sending for manual review:", verificationResponse.status, errorData)
        verificationResult = { confidence: 0, reasoning: null }
      }
      console.log("🔍 FIX SUBMISSION - AI Verification Result:", verificationResult)

      // ANONYMOUS FIX HANDLING
      if (!user) {
        console.log("Anonymous user submitted fix. Confidence:", verificationResult.confidence)
        if (verificationResult.confidence >= 7) {
          // High confidence: Auto-approve anonymous fix
          const actionResult = await markPostFixedAnonymouslyAction(
            post.id,
            finalFixImageUrl || "",
            fixerNote,
            verificationResult.confidence,
            verificationResult.reasoning,
          )

          if (actionResult.success) {

            saveClaimToken(post.id, actionResult.claimToken)
            setPost((prevPost) =>
              prevPost
                ? {
                    ...prevPost,
                    fixed: true,
                    fixed_at: new Date().toISOString(),
                    fixed_by: null,
                    fixed_by_is_anonymous: true,
                    fixed_image_url: finalFixImageUrl || "",
                    fixer_note: fixerNote,
                    under_review: false,
                    ai_confidence_score: verificationResult.confidence,
                    ai_analysis: verificationResult.reasoning,
                  }
                : null,
            )
            toast.success("Fix Verified (Anonymous)!", {
              description: "Your fix has been successfully recorded. Thank you for your contribution!",
            })
            setAnonymousFixedPostId(post?.id || "")
            setShowAnonymousRewardOptions(true)
            setShowBeforeAfter(false)
            // Do not redirect yet, the UI will change based on showAnonymousRewardOptions
          } else {
            toast.error("Error Recording Fix", {
              description: actionResult.error || "Could not record your anonymous fix.",
            })
          }
        } else {
          // Low confidence: Submit anonymous fix for review
          const actionResult = await submitAnonymousFixForReviewAction(
            post.id,
            finalFixImageUrl || "",
            fixerNote,
            verificationResult.confidence,
            verificationResult.reasoning,
          )

          if (actionResult.success) {

            saveClaimToken(post.id, actionResult.claimToken)
            const nowIso = new Date().toISOString()
            setPost((prevPost) =>
              prevPost
                ? {
                    ...prevPost,
                    under_review: true,
                    submitted_fix_by_id: null,
                    submitted_fix_by_name: "Anonymous Fixer (Pending Review)",
                    submitted_fix_by_avatar: null,
                    submitted_fix_at: nowIso,
                    submitted_fix_image_url: finalFixImageUrl || "",
                    submitted_fix_note: fixerNote || "",
                    ai_confidence_score: verificationResult.confidence,
                    ai_analysis: verificationResult.reasoning,
                    fixed: false, // Ensure fixed is false as it's under review
                    fixed_by_is_anonymous: false, // Not yet fixed by anonymous
                  }
                : null,
            )
            // Show modal to prompt for Lightning address or account creation
            setPendingAnonymousFixPostId(post.id)
            setShowAnonymousFixSubmissionModal(true)
          } else {
            toast.error("Error Submitting for Review", {
              description: actionResult.error || "Could not submit your anonymous fix for review.",
            })
          }
        }
        setSubmittingFix(false)
        return
      }

      // Logged-in user fix handling (remains largely the same)
      if (verificationResult.confidence >= 7) {
        // ... (existing high-confidence logged-in user logic)
        console.log("🔍 FIX SUBMISSION - HIGH CONFIDENCE: Auto-approving fix for logged-in user")
        if (post && user && profile) {
          const now = new Date()
          const nowIso = now.toISOString()

          // Use server action to update post AND process reward
          // This is needed because RLS only allows post owners to update posts,
          // but the fixer may be a different user
          const { createFixRewardAction } = await import("@/app/actions/post-actions")
          const rewardResult = await createFixRewardAction({
            postId: post.id,
            userId: activeUserId || user?.id,
            reward: post?.reward || 0,
            postTitle: post?.title,
            // Pass fix details to also update the posts table
            fixDetails: {
              fixImageUrl: finalFixImageUrl || "",
              fixerNote: fixerNote || "",
              aiConfidence: verificationResult.confidence,
              aiAnalysis: verificationResult.reasoning || null,
            }
          })

          if (!rewardResult.success) {
            console.error("Error processing fix:", rewardResult.error)
            throw new Error(rewardResult.error || "Failed to process fix.")
          }
          
          console.log("🔍 FIX PROCESSED - Post marked as fixed and balance updated for user:", activeUserId || user?.id)
          console.log("💰 Manually refreshing profile to update UI")
          // Refresh profile to get updated balance
          await refreshProfile()

          // Update local state
          setPost((prevPost) =>
            prevPost
              ? {
                  ...prevPost,
                  fixed: true,
                  fixed_at: nowIso,
                  fixed_by: activeUserId || user?.id,
                  fixed_image_url: finalFixImageUrl || "",
                  fixer_note: fixerNote || "",
                  under_review: false,
                  ai_confidence_score: verificationResult.confidence,
                  ai_analysis: verificationResult.reasoning,
                  fixed_by_is_anonymous: false,
                }
              : null,
          )

          // The mockPosts update is likely not needed if Supabase is the source of truth
          // const postIndex = mockPosts.findIndex((p) => p.id === post.id)
          // if (postIndex !== -1) mockPosts[postIndex] = updatedPost

          // Balance update logic for logged-in user
          // This part might be redundant if updateBalance in useAuth already handles Supabase update
          // and local state update. The key is to ensure Supabase is updated first.
          // The updateBalance call above should handle the UI part.

          window.dispatchEvent(new Event("storage")) // To sync across tabs/components if needed
          if (post) notifyPostGone(post.id)
          router.push("/")
          // Show toast after navigation to prevent race condition
          setTimeout(() => {
            toast.success("🎊 Fix verified!", {
              description: `${formatSatsValue(post?.reward || 0)} sats have been added to your balance 💰`,
            })
          }, 100)
        }
      } else {
        // Low confidence for logged-in user: Submit for review
        console.log("🔍 FIX SUBMISSION - LOW CONFIDENCE: Submitting for review (logged-in user)")
        if (post && user) {
          const userId = activeUserId || user.id
          
          // Call server action to submit fix for review and send email
          const result = await submitLoggedInFixForReviewAction({
            postId: post.id,
            userId: userId,
            fixImageUrl: finalFixImageUrl || "",
            fixerNote: fixerNote,
            aiConfidence: verificationResult.confidence,
            aiAnalysis: verificationResult.reasoning
          })

          if (!result.success) {
            console.error("Error submitting fix for review:", result.error)
            throw new Error(result.error || "Failed to submit fix for review.")
          }
          notifyPostGone(post.id)

          const nowIso = new Date().toISOString()
          setPost((prevPost) =>
            prevPost
              ? {
                  ...prevPost,
                  under_review: true,
                  submitted_fix_by_id: userId,
                  submitted_fix_by_name: profile?.name || user?.email?.split("@")[0] || "Unknown User",
                  submitted_fix_by_avatar: profile?.avatar_url,
                  submitted_fix_at: nowIso,
                  submitted_fix_image_url: finalFixImageUrl || "",
                  submitted_fix_note: fixerNote || "",
                  ai_confidence_score: verificationResult.confidence,
                  ai_analysis: verificationResult.reasoning,
                  fixed: false,
                  fixed_by_is_anonymous: false,
                }
              : null,
          )
        }
        router.push("/")
        // Show toast after navigation to prevent race condition
        setTimeout(() => {
          toast("Fix submitted for review", {
            description: "Your fix has been submitted for review. The original poster will be notified to approve it.",
          })
        }, 100)
      }
    } catch (error) {
      console.error("🔍 FIX SUBMISSION - Error during verification or submission:", error)
      toast.error("Error", {
        description: `Could not process the fix: ${error instanceof Error ? error.message : "Unknown error"}`,
      })
    } finally {
      setSubmittingFix(false)
    }
  }

  const handleApproveFix = async () => {
    if (!post || !user) return
    setIsReviewing(true)
    try {
      if (supabase) {
        const nowIso = new Date().toISOString()
        const isAnonymousFixer = !post.submitted_fix_by_id
        
        // For anonymous fixers with Lightning address, try payment FIRST before marking as fixed
        if (isAnonymousFixer && post.submitted_fix_lightning_address) {
          const { payAnonymousFixLightningAddressAction } = await import("@/app/actions/post-actions")
          
          // The server action approves and pays atomically (it marks the post
          // fixed only after the payment succeeds).
          // Now attempt payment
          // Server pays the address the fixer submitted (stored on the post)
          const paymentResult = await payAnonymousFixLightningAddressAction(post.id, undefined, actingForUserId)

          if (!paymentResult.success) {
            console.error("Error paying Lightning address:", paymentResult.error)
            // Nothing was approved server-side; the fix stays under review.
            toast.error("Payment Failed", {
              description: paymentResult.error || "Failed to send reward to Lightning address. Please try again or ask the fixer to provide a new invoice.",
            })
            return // Exit early - don't update local state to show as fixed
          }
          
          // Payment succeeded - update local state
          console.log('💰 Lightning payment successful:', paymentResult.paymentHash)
          setPost((prevPost) =>
            prevPost
              ? {
                  ...prevPost,
                  fixed: true,
                  fixed_at: nowIso,
                  fixed_by: null,
                  fixed_by_is_anonymous: true,
                  fixed_image_url: post.submitted_fix_image_url,
                  fixer_note: post.submitted_fix_note,
                  fix_proof_text: post.submitted_fix_proof_text || null,
                  under_review: false,
                }
              : null,
          )
          toast.success("Fix approved!", {
            description: `${formatSatsValue(post.reward || 0)} sats sent via Lightning.`,
          })
        } else if (isAnonymousFixer) {
          // Anonymous without Lightning address: approve server-side; the
          // fixer claims the reward later with their claim token.
          const { approveAnonymousFixAction } = await import("@/app/actions/post-actions")
          const approval = await approveAnonymousFixAction(post.id, actingForUserId)
          if (!approval.success) {
            throw new Error(approval.error || "Failed to approve fix")
          }
          setPost((prevPost) =>
            prevPost
              ? {
                  ...prevPost,
                  fixed: true,
                  fixed_at: nowIso,
                  fixed_by: null,
                  fixed_by_is_anonymous: true,
                  fixed_image_url: post.submitted_fix_image_url,
                  fixer_note: post.submitted_fix_note,
                  fix_proof_text: post.submitted_fix_proof_text || null,
                  under_review: false,
                }
              : null,
          )
          toast.success("Fix Approved", {
            description: "Fix approved! The anonymous fixer can claim the reward by creating an account.",
          })
        } else {
          // For logged-in users: the server action authorizes the reviewer,
          // marks the post fixed and pays the submitter atomically. Nothing is
          // changed here until it succeeds.
          if (post.submitted_fix_by_id) {
            const { createFixRewardAction } = await import("@/app/actions/post-actions")
            const rewardResult = await createFixRewardAction({
              postId: post.id,
              userId: post.submitted_fix_by_id,
              reward: post.reward || 0,
              postTitle: post.title,
              isPostOwnerClosing: true, // Post owner is approving another user's fix
              actingForUserId,
            })

            if (!rewardResult.success) {
              console.error("Error approving fix:", rewardResult.error)
              toast.error("Couldn't approve", {
                description: rewardResult.error || "The fix wasn't approved. Please try again.",
              })
            } else {
              console.log('💰 Fix reward transaction created, balance updated to:', rewardResult.newBalance)

              setPost((prevPost) =>
                prevPost
                  ? {
                      ...prevPost,
                      fixed: true,
                      fixed_at: nowIso,
                      fixed_by: post.submitted_fix_by_id,
                      fixed_by_is_anonymous: isAnonymousFixer,
                      fixed_image_url: post.submitted_fix_image_url,
                      fixer_note: post.submitted_fix_note,
                      fix_proof_text: post.submitted_fix_proof_text || null,
                      under_review: false,
                    }
                  : null,
              )
              
              // If the fixer is viewing this page, manually refresh their profile
              if (user && post.submitted_fix_by_id === (activeUserId || user.id)) {
                console.log('💰 Fixer is current user, manually refreshing profile')
                await refreshProfile()
              }
              toast.success("Fix approved!", {
                description: `${formatSatsValue(post.reward || 0)} sats sent to fixer.`,
              })
            }
          } else {
            // Logged-in branch without a submitter account: nothing to pay
            toast.error("Couldn't approve", { description: "This fix has no fixer account to pay." })
          }
        }
      }
    } catch (error) {
      console.error("Error during fix approval:", error)
      toast.error("Error", { description: "Could not approve the fix" })
    } finally {
      refreshPendingReviews()
      setIsReviewing(false)
    }
  }

  // The submitter takes their own fix back while it awaits review. The DB
  // function locks the post like approval does, so the two can't interleave.
  const handleWithdrawFix = async () => {
    if (!post || !user || !supabase) return
    setIsWithdrawing(true)
    try {
      const { error } = await supabase.rpc("withdraw_submitted_fix", {
        p_post_id: post.id,
        p_acting_for: actingForUserId,
      })
      if (error) {
        console.error("Error withdrawing fix:", error)
        toast.error("Couldn't withdraw", { description: error.message || "Please try again." })
        return
      }
      setPost((prevPost) =>
        prevPost
          ? {
              ...prevPost,
              under_review: false,
              submitted_fix_by_id: null,
              submitted_fix_by_name: null,
              submitted_fix_by_avatar: null,
              submitted_fix_at: null,
              submitted_fix_image_url: null,
              submitted_fix_note: null,
              submitted_fix_proof_text: null,
            }
          : null,
      )
      setShowWithdrawSheet(false)
      markFixWithdrawnHere(post.id)
      refreshPendingReviews()
      const postId = post.id
      toast("Submission withdrawn", {
        id: `withdrawn-${postId}`,
        duration: 8000,
        action: { label: "View", onClick: () => router.push(`/post/${postId}`) },
      })
    } finally {
      setIsWithdrawing(false)
    }
  }

  const handleRejectFix = async () => {
    if (!post || !user) return
    setIsReviewing(true)
    try {
      if (supabase) {
        // Store the fixer ID before clearing it (needed for device notification)
        const fixerUserId = post.submitted_fix_by_id
        
        // Server-side, atomic: the DB function checks the caller may review
        // this post (owner, group admin, or a parent switched to one) and that
        // a fix is actually pending, then reopens the post.
        const { error } = await supabase.rpc("review_submitted_fix_atomic", {
          p_post_id: post.id,
          p_approve: false,
          p_rejection_reason: null,
          p_acting_for: actingForUserId,
        })
        if (error) {
          console.error("Error rejecting fix:", error)
          throw new Error("Failed to reject fix")
        }
        setPost((prevPost) =>
          prevPost
            ? {
                ...prevPost,
                under_review: false,
                submitted_fix_by_id: null,
                submitted_fix_by_name: null,
                submitted_fix_by_avatar: null,
                submitted_fix_at: null,
                submitted_fix_image_url: null,
                submitted_fix_note: null,
                submitted_fix_proof_text: null,
              }
            : null,
        )
        refreshPendingReviews()
        toast("Fix rejected", { description: "The issue is open again." })

        // Add activity for reject
        if (fixerUserId) {
          await supabase.from("activities").insert({
            id: uuidv4(),
            user_id: fixerUserId,
            type: "reject",
            related_id: post.id,
            related_table: "posts",
            timestamp: new Date().toISOString(),
            metadata: {},
          })
          
          // Notify the fixer's device (if they have one) about the rejection
          await recordDeviceRejectionAction({
            fixerUserId,
            postId: post.id,
            message: `"${post.title?.substring(0, 30) || 'Issue'}" was rejected`,
          })
        }
      }
    } catch (error) {
      console.error("Error during fix rejection:", error)
      toast.error("Error", { description: "Could not reject the fix" })
    } finally {
      setIsReviewing(false)
    }
  }

  // Check if current user is the original poster or a group admin
  // Group admins have the same authority as post owners for posts in their group
  // The account in view: a parent acts for a child only after switching to it
  // (unknown until a restored "viewing as" account has been verified)
  const viewerId = accountResolved ? activeUserId || user?.id || null : null
  const isOriginalPoster = !!post && !!viewerId && post.user_id === viewerId
  // Group admins can't review a fix they submitted themselves
  const canReviewFix = isOriginalPoster || (isGroupAdmin && !!post && post.submitted_fix_by_id !== viewerId)
  const canManagePost = isOriginalPoster || isGroupAdmin
  // The account in view submitted the fix that awaits review
  const viewerSubmittedFix =
    !!post && !!viewerId && !post.fixed && !!post.under_review && post.submitted_fix_by_id === viewerId
  const canCloseIssue = canManagePost && !post?.fixed && !post?.under_review && !post?.deleted_at
  // Deadlines only matter while a post is open
  const canEditDeadline = !!isOriginalPoster && !!post && !post.fixed && !post.deleted_at

  // Right after this viewer approved or sent back this job's fix: the next
  // fix waiting for their review (the oldest one), if any. The pending list
  // is the authority: a reviewed fix leaves it, a resubmitted one comes back.
  const { reviews: pendingReviewList, resolved: reviewedThisSession } = usePendingReviews()
  const reviewsLeft =
    post && reviewedThisSession.has(post.id)
      ? pendingReviewList.filter((r) => r.id !== post.id)
      : []
  const nextReview = reviewsLeft.length ? reviewsLeft[reviewsLeft.length - 1] : null

  // On the photo: which group a group's job belongs to (only its members see it)
  const groupName: string | null = (post as any)?.group?.name ?? null
  const groupPill = groupName ? (
    <div className="pointer-events-none absolute bottom-2 left-2 flex max-w-[75%] items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-xs font-semibold text-white backdrop-blur-sm">
      <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{groupName}</span>
    </div>
  ) : null

  // Header "⋯" menu: Share, plus rarely used actions like the deadline. When
  // Share is the only action (anyone but the poster), it's just a Share button.
  const renderMoreMenu = (buttonClassName: string) =>
    !canEditDeadline ? (
      <Button
        variant="ghost"
        size="icon"
        onClick={(e) => {
          e.stopPropagation()
          handleShare()
        }}
        className={buttonClassName}
        aria-label="Share"
      >
        <Share className="h-4 w-4" aria-hidden="true" />
      </Button>
    ) : (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          onClick={(e) => e.stopPropagation()}
          className={buttonClassName}
          onPointerDown={() => { moreMenuOpenedByPointer.current = true }}
          onKeyDown={() => { moreMenuOpenedByPointer.current = false }}
          aria-label="More actions"
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      {/* Portaled, but React still bubbles its clicks to the photo (which opens fullscreen) */}
      <DropdownMenuContent
        align="end"
        className="w-52 p-1.5"
        onClick={(e) => e.stopPropagation()}
        // After a tap, don't hand focus back to ⋯ (Safari then shows its focus
        // ring); keyboard users still get focus restored to it
        onCloseAutoFocus={(e) => {
          if (moreMenuOpenedByPointer.current) e.preventDefault()
        }}
      >
        <DropdownMenuItem onClick={() => handleShare()} className="gap-2.5 py-2.5">
          <Share className="h-4 w-4" aria-hidden="true" />
          Share
        </DropdownMenuItem>
        {canEditDeadline && (
          <DropdownMenuItem onClick={() => setShowDeadlinePicker(true)} className="gap-2.5 py-2.5">
            <Clock className="h-4 w-4" aria-hidden="true" />
            {deadline ? "Change deadline" : "Add deadline"}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
    )

  // Get available fixers (family members, excluding self)
  const getAvailableFixers = () => {
    // Use a Map to deduplicate by ID
    const fixerMap = new Map<string, { id: string; username: string; name: string; avatar_url: string | null; balance?: number }>()
    
    // Add connected accounts (child accounts)
    ;(connectedAccounts || []).forEach(account => {
      if (account?.id && account?.username) {
        fixerMap.set(account.id, {
          id: account.id,
          username: account.username,
          name: account.name || '',
          avatar_url: account.avatar_url,
          balance: account.balance
        })
      }
    })
    
    // Add family members (quick contacts)
    familyMembers.forEach(member => {
      if (member?.id && member?.username && !fixerMap.has(member.id)) {
        fixerMap.set(member.id, member)
      }
    })
    
    // If viewing from child account, add main account at the start
    if (activeUserId && user && mainAccountProfile && mainAccountProfile.username) {
      const mainEntry = {
        id: mainAccountProfile.id,
        username: mainAccountProfile.username,
        name: mainAccountProfile.name || '',
        avatar_url: mainAccountProfile.avatar_url,
        balance: mainAccountProfile.balance
      }
      // Remove if already exists, then add to start
      fixerMap.delete(mainAccountProfile.id)
      return [mainEntry, ...Array.from(fixerMap.values())]
    }
    
    // Don't filter out the poster - self-assignment is allowed
    return Array.from(fixerMap.values())
  }

  // Search for users by username (partial match)
  const searchFixerByUsername = async (username: string) => {
    const cleanUsername = username.startsWith('@') ? username.substring(1) : username
    
    if (cleanUsername.length < 2) {
      setUsernameSearchResults([])
      setHasSearchedUsername(false)
      return
    }
    
    setIsSearchingUsername(true)
    
    const { data, error } = await supabase
      .from('profiles')
      .select('id, username, name, avatar_url')
      .ilike('username', `${cleanUsername}%`)
      .limit(4)
    
    setIsSearchingUsername(false)
    setHasSearchedUsername(true)
    
    if (!error && data && data.length > 0) {
      setUsernameSearchResults(data)
    } else {
      setUsernameSearchResults([])
    }
  }

  // Debounced username search effect
  useEffect(() => {
    const cleanQuery = fixerSearchQuery.startsWith('@') ? fixerSearchQuery.substring(1) : fixerSearchQuery
    
    if (cleanQuery.length < 2) {
      setUsernameSearchResults([])
      setHasSearchedUsername(false)
      return
    }

    const timeoutId = setTimeout(() => {
      searchFixerByUsername(fixerSearchQuery)
    }, 300)

    return () => clearTimeout(timeoutId)
  }, [fixerSearchQuery])

  // Handle close issue submit
  const handleCloseIssue = async () => {
    if (!post || !selectedFixerUsername) return
    
    setIsClosingIssue(true)
    try {
      const effectiveUserId = activeUserId || user?.id
      if (!effectiveUserId) {
        toast.error("Error", { description: "You must be logged in" })
        return
      }

      const result = await closeIssueAction(post.id, effectiveUserId, selectedFixerUsername)
      
      if (result.success) {
        notifyPostGone(post.id)
        toast.success("Issue Closed", {
          description: `Reward sent to @${selectedFixerUsername}`,
        })
        setShowCloseIssueDialog(false)
        // Refresh the post data
        const { data: updatedPost } = await supabase
          .from("posts")
          .select("*")
          .eq("id", post.id)
          .single()
        if (updatedPost) {
          setPost(updatedPost as Post)
        }
        await refreshProfile()
      } else {
        toast.error("Error", { description: result.error || "Failed to close issue" })
      }
    } catch (error) {
      console.error("Error closing issue:", error)
      toast.error("Error", { description: "An unexpected error occurred" })
    } finally {
      setIsClosingIssue(false)
    }
  }

  // Handle delete post
  const handleDeletePost = async () => {
    if (!post) return
    
    setIsDeletingPost(true)
    try {
      const effectiveUserId = activeUserId || user?.id
      if (!effectiveUserId) {
        toast.error("Error", { description: "You must be logged in" })
        return
      }

      const result = await deletePostAction(post.id, effectiveUserId)
      
      if (result.success) {
        notifyPostGone(post.id)
        // Refresh profile to update balance in UI
        await refreshProfile()
        toast.success("Post Deleted", {
          description: "Your post has been deleted and reward refunded",
        })
        router.push("/")
      } else {
        toast.error("Error", { description: result.error || "Failed to delete post" })
      }
    } catch (error) {
      console.error("Error deleting post:", error)
      toast.error("Error", { description: "An unexpected error occurred" })
    } finally {
      setIsDeletingPost(false)
      setShowDeleteConfirm(false)
    }
  }


  // Handle reject device-submitted fix
  // This is for when a fixer was pre-selected (from device email) but the poster determines it's not actually fixed  
  const handleRejectDeviceFix = async () => {
    if (!post || !selectedFixerUsername || !searchedFixerProfile) return
    
    setIsRejectingDeviceFix(true)
    try {
      // Notify the fixer's device about the rejection
      await recordDeviceRejectionAction({
        fixerUserId: searchedFixerProfile.id,
        postId: post.id,
        message: `"${post.title?.substring(0, 30) || 'Issue'}" was rejected`,
      })
      
      toast("Fix rejected", { description: "The issue is open again." })
      
      // Clear the selected fixer and close dialog
      setSelectedFixerUsername("")
      setSearchedFixerProfile(null)
      setShowCloseIssueDialog(false)
    } catch (error) {
      console.error("Error rejecting device fix:", error)
      toast.error("Error", { description: "Failed to send rejection notification" })
    } finally {
      setIsRejectingDeviceFix(false)
    }
  }

  const getFixerInitials = () => {
    if (!fixerProfile?.name) return "U"
    return fixerProfile.name
      .split(" ")
      .map((part) => part.charAt(0))
      .join("")
      .toUpperCase()
  }

  const formatFixerName = () => {
    if (!fixerProfile?.name) return "Unknown User"
    const nameParts = fixerProfile.name.split(" ")
    const firstName = nameParts[0] || ""
    const lastInitial = nameParts.length > 1 ? `${nameParts[nameParts.length - 1].charAt(0)}.` : ""
    return `${firstName} ${lastInitial}`.trim()
  }

  // Remove early return for loading - let our overlay system handle it

  if (!loading && !post) {
    return (
      <div className="container px-4 py-6 mx-auto">
        <div className="text-center">
          <h1 className="text-2xl font-bold">Post not found</h1>
          <p className="mt-2 text-muted-foreground">The post you're looking for doesn't exist or has been removed.</p>
          <Button className="mt-4" onClick={() => router.push("/")}>
            Back to Dashboard
          </Button>
        </div>
      </div>
    )
  }

  // THIS IS THE CORRECT WAY TO HANDLE CAMERA DISPLAY
  if (showCamera) {
    return (
      <div className="relative w-screen h-screen bg-black">
        <div className="absolute top-6 left-1/2 transform -translate-x-1/2 z-50">
          <div className="bg-black/50 text-white/70 px-4 py-2 rounded-full text-sm font-medium backdrop-blur-sm">
            Take a photo
          </div>
        </div>
        <CameraCapture onCapture={handleCaptureFixImage} />
      </div>
    )
  }

  if (showBeforeAfter) {
    return (
      <div className="container px-4 py-6 mx-auto max-w-md comparison-page" data-comparison-active="true">
        <div className="flex items-center mb-6">
          <Button variant="ghost" size="icon" onClick={() => setShowBeforeAfter(false)} className="mr-2">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              {" "}
              <path d="m15 18-6-6 6-6" />{" "}
            </svg>
            <span className="sr-only">Back</span>
          </Button>
          <h1 className="text-2xl font-bold">Submit fix</h1>
        </div>
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="relative w-full h-48 overflow-hidden rounded-lg">
                <Image
                  src={post?.imageUrl || post?.image_url || "/placeholder.svg"}
                  alt="Before"
                  fill
                  className="object-cover"
                />
                <div className="absolute top-2 left-2">
                  {" "}
                  <span className="bg-black/50 text-white text-xs px-2 py-1 rounded">Before</span>{" "}
                </div>
              </div>
            </div>
            <div>
              <div className="relative w-full h-48 overflow-hidden rounded-lg">
                <Image src={fixImage || "/placeholder.svg"} alt="After" fill className="object-cover" />
                <div className="absolute top-2 left-2">
                  {" "}
                  <span className="bg-black/50 text-white text-xs px-2 py-1 rounded">After</span>{" "}
                </div>
                <div className="absolute top-2 right-2 flex space-x-1">
                  <BottomSheet open={showNoteDialog} onOpenChange={setShowNoteDialog}>
                    <BottomSheetTrigger asChild>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="bg-black/50 hover:bg-black/70 text-white border-0 p-2"
                      >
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
                          {" "}
                          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />{" "}
                        </svg>
                      </Button>
                    </BottomSheetTrigger>
                    <BottomSheetContent
                      onDismiss={() => setShowNoteDialog(false)}
                      aria-describedby={undefined}
                      header={
                        <div className="px-5 pb-3 pt-1 text-left lg:pt-6">
                          <BottomSheetTitle className="pr-10 text-xl font-bold">Add a note</BottomSheetTitle>
                        </div>
                      }
                    >
                      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 pt-3">
                        <div className="space-y-4">
                          <div>
                            <Label htmlFor="note">Note (optional)</Label>
                            <Textarea
                              id="note"
                              placeholder="Add any details about how you fixed this issue..."
                              value={fixerNote}
                              onChange={(e) => setFixerNote(e.target.value)}
                              className="mt-1"
                              rows={4}
                            />
                          </div>
                          <div className="space-y-2 pt-2">
                            <Button size="xl" onClick={handleSaveNote} className="w-full">
                              Save note
                            </Button>
                            <Button size="xl" variant="outline" onClick={() => setShowNoteDialog(false)} className="w-full">
                              Cancel
                            </Button>
                          </div>
                        </div>
                      </div>
                    </BottomSheetContent>
                  </BottomSheet>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={handleRetakePhoto}
                    className="bg-black/50 hover:bg-black/70 text-white border-0 p-2"
                  >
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
                      {" "}
                      <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />{" "}
                      <circle cx="12" cy="12" r="3" />{" "}
                    </svg>
                  </Button>
                </div>
              </div>
            </div>
          </div>
          <div className="space-y-3">
            <div>
              {" "}
              <h3 className="font-semibold text-lg">{post?.title}</h3>{" "}
            </div>
            <div className="flex items-center p-3 bg-amber-50 dark:bg-amber-950/20 rounded-lg">
              <div className="p-2 mr-3 bg-amber-100 rounded-full dark:bg-amber-950/50">
                {" "}
                <BitcoinLogo size={16} />{" "}
              </div>
              <div>
                <p className="text-sm font-medium">Reward</p>
                <p className="text-lg font-bold">{formatSatsValue(post?.reward || 0)}</p>
              </div>
            </div>
            {fixerNote && (
              <div className="p-3 bg-gray-50 dark:bg-gray-900/50 rounded-lg">
                <p className="text-sm font-medium mb-1">Your note:</p>
                <p className="text-sm text-muted-foreground">{fixerNote}</p>
              </div>
            )}
          </div>
          <Button
            onClick={handleSubmitFix}
            disabled={submittingFix}
            className="w-full h-12 bg-green-600 hover:bg-green-700 text-white text-lg font-semibold"
          >
            {submittingFix ? (
              <div className="flex items-center">
                <svg
                  className="animate-spin -ml-1 mr-2 h-4 w-4 text-white"
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                >
                  {" "}
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>{" "}
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                  ></path>{" "}
                </svg>
                Verifying...
              </div>
            ) : (
              "Claim reward"
            )}
          </Button>
        </div>
        {/* Anonymous Fix Submission Modal - must be inside this return for anonymous users */}
        {pendingAnonymousFixPostId && (
          <AnonymousFixSubmissionModal
            open={showAnonymousFixSubmissionModal}
            onOpenChange={setShowAnonymousFixSubmissionModal}
            postId={pendingAnonymousFixPostId}
            rewardAmount={post?.reward || 0}
            onLightningAddressSubmitted={() => {
              toast.success("Lightning Address Saved", {
                description: "If your fix is approved, your reward will be sent to this address.",
              })
              setPendingAnonymousFixPostId(null)
              router.push("/")
            }}
            onAccountCreationRequested={() => {
              setPendingAnonymousFixPostId(null)
            }}
          />
        )}
      </div>
    )
  }

  if (showTextProofForm) {
    return (
      <div className="container px-4 py-6 mx-auto max-w-md">
        <div className="flex items-center mb-6">
          <Button variant="ghost" size="icon" onClick={() => setShowTextProofForm(false)} className="mr-2">
            <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m15 18-6-6 6-6" />
            </svg>
            <span className="sr-only">Back</span>
          </Button>
          <h1 className="text-2xl font-bold">Submit fix</h1>
        </div>
        <div className="space-y-6">
          <div>
            <h3 className="font-semibold text-lg">{post?.title}</h3>
            {post?.description && (
              <p className="text-sm text-muted-foreground mt-1">{post.description}</p>
            )}
          </div>

          <div className="space-y-2">
            <Textarea
              placeholder="Describe how you completed this task..."
              value={fixProofText}
              onChange={(e) => setFixProofText(e.target.value)}
              rows={4}
              autoFocus
              className="resize-none focus:ring-2 focus:ring-green-500 focus:border-green-500"
            />
            <p className="text-xs text-muted-foreground">
              Include links, URLs, or any evidence that proves you completed the task.
            </p>
          </div>

          <div className="space-y-2">
            <Textarea
              placeholder="Add a note (optional)..."
              value={fixerNote}
              onChange={(e) => setFixerNote(e.target.value)}
              rows={2}
              className="resize-none focus:ring-2 focus:ring-green-500 focus:border-green-500"
            />
          </div>

          <div className="flex items-center p-3 bg-amber-50 dark:bg-amber-950/20 rounded-lg">
            <div className="p-2 mr-3 bg-amber-100 rounded-full dark:bg-amber-950/50">
              <BitcoinLogo size={16} />
            </div>
            <div>
              <p className="text-sm font-medium">Reward</p>
              <p className="text-lg font-bold">{formatSatsValue(post?.reward || 0)}</p>
            </div>
          </div>

          <Button
            onClick={handleSubmitTextProof}
            disabled={submittingFix || !fixProofText.trim()}
            className="w-full h-12 bg-green-600 hover:bg-green-700 text-white text-lg font-semibold"
          >
            {submittingFix ? (
              <div className="flex items-center">
                <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg>
                Submitting...
              </div>
            ) : (
              "Claim reward"
            )}
          </Button>
        </div>

        {pendingAnonymousFixPostId && (
          <AnonymousFixSubmissionModal
            open={showAnonymousFixSubmissionModal}
            onOpenChange={setShowAnonymousFixSubmissionModal}
            postId={pendingAnonymousFixPostId}
            rewardAmount={post?.reward || 0}
            onLightningAddressSubmitted={() => {
              toast.success("Lightning Address Saved", {
                description: "If your fix is approved, your reward will be sent to this address.",
              })
              setPendingAnonymousFixPostId(null)
              router.push("/")
            }}
            onAccountCreationRequested={() => {
              setPendingAnonymousFixPostId(null)
            }}
          />
        )}
      </div>
    )
  }

  // Device Fix Review - early return when reviewing a device-submitted fix
  // Device-submitted fix this viewer can review: go straight to the review
  // screen (the fixer's name fills in when it loads) instead of showing the
  // issue page first.
  const deviceSubmittedFix =
    !!post && !post.fixed && !!post.under_review && !!post.submitted_fix_by_id &&
    !post.submitted_fix_image_url && !post.submitted_fix_proof_text
  const viewerOwnsPost = isOriginalPoster
  const deviceReviewExpected =
    deviceSubmittedFix && !loading && !!user && !deviceReviewClosed && (viewerOwnsPost || (groupAdminCheckComplete && canReviewFix))
  // Who may see the review screen at all, however they got here (a review
  // link opens it without asking): the poster, or a group admin who isn't
  // the fixer. Everyone else, the fixer included, gets the job page (the
  // fixer sees "Withdraw submission" there). The server checks again on
  // approve; this keeps a button they can't use off their screen.
  const mayReviewFix = viewerOwnsPost || (groupAdminCheckComplete && canReviewFix)
  // A review link for someone who may be a group admin: wait for that check
  const reviewLinkPending =
    showDeviceFixReview && !!post && !loading && !viewerOwnsPost && !!post.group_id && !groupAdminCheckComplete
  // Not the poster, but may be a group admin: hold the skeleton until we know
  if (deviceSubmittedFix && !loading && !!user && !deviceReviewClosed && !viewerOwnsPost && !!post?.group_id && !groupAdminCheckComplete) {
    return <PostDetailSkeleton />
  }

  if (reviewLinkPending) {
    return <PostDetailSkeleton />
  }

  if ((showDeviceFixReview || deviceReviewExpected) && mayReviewFix && post && post.user_id != null) {
    const fixer = deviceFixerProfile
    return (
      <div className="container px-4 py-6 mx-auto max-w-md">
        {/* Header: centered title, close on the right (matches the issue page) */}
        <div className="relative flex items-center justify-center mb-4 h-10">
          <h1 className="text-xl font-bold">Review fix</h1>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => {
              closeDeviceFixReview()
              setDeviceFixerProfile(null)
              if (window.history.length > 1) router.back()
              else router.push("/")
            }}
            className="absolute right-0 top-1/2 -translate-y-1/2 h-10 w-10 rounded-full"
          >
            <X className="h-5 w-5" aria-hidden="true" />
            <span className="sr-only">Close</span>
          </Button>
        </div>

        <div className="space-y-4">
          {/* Issue Image + Device Notice Side by Side */}
          <div className="grid grid-cols-2 gap-3">
            {/* Original Issue Image */}
            <div className="relative w-full h-40 overflow-hidden rounded-lg">
              {post.image_url ? (
                <Image src={post.image_url} alt="Issue" fill className="object-cover" />
              ) : (
                <div className="w-full h-full bg-muted flex items-center justify-center">
                  <span className="text-muted-foreground text-sm">No image</span>
                </div>
              )}
              <div className="absolute top-2 left-2">
                <span className="bg-black/50 text-white text-xs px-2 py-1 rounded">Before</span>
              </div>
            </div>

            {/* Device Submission Notice (replaces "After" photo) */}
            <div className="relative w-full h-40 overflow-hidden rounded-lg bg-amber-50 border border-amber-200 dark:bg-amber-950/30 dark:border-amber-700/50 flex flex-col items-center justify-center gap-1 p-3">
              <PawPrint className="h-10 w-10 text-amber-600 dark:text-amber-300" aria-hidden="true" />
              <p className="text-sm font-semibold text-amber-900 dark:text-amber-200 text-center">Done on SatoshiPet</p>
              <p className="text-xs text-amber-800/80 dark:text-amber-300/70 text-center">No photo taken</p>
              <div className="absolute top-2 left-2">
                <span className="bg-black/50 text-white text-xs px-2 py-1 rounded">After</span>
              </div>
            </div>
          </div>

          {/* Issue Title + Fixer + Reward - Compact Row */}
          <div className="space-y-3">
            <h3 className="font-semibold">{post.title}</h3>
            
            {/* Fixer and Reward in a row */}
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Fixed by</p>
            <div className="-mt-1.5 flex items-center justify-between p-3 bg-muted/50 rounded-lg">
              <div className="flex items-center gap-2">
                <Avatar className="h-8 w-8">
                  <AvatarImage src={fixer?.avatar_url ?? undefined} alt={fixer?.name || "User"} />
                  <AvatarFallback><User className="h-4 w-4" /></AvatarFallback>
                </Avatar>
                {fixer ? (
                  <div>
                    <p className="text-sm font-medium">{fixer.name}</p>
                    <p className="text-xs text-muted-foreground">@{fixer.username}</p>
                  </div>
                ) : (
                  <div className="space-y-1.5" aria-label="Loading fixer">
                    <div className="h-3.5 w-24 rounded bg-muted animate-pulse" />
                    <div className="h-3 w-16 rounded bg-muted animate-pulse" />
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1.5 bg-amber-50 dark:bg-amber-950/30 px-3 py-1.5 rounded-full">
                <BitcoinLogo size={14} />
                <span className="font-bold text-sm">{formatSatsValue(post.reward || 0)}</span>
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="space-y-2 pt-2">
            <Button
              size="xl"
              onClick={async () => {
                if (!fixer) return
                setIsClosingIssue(true)
                try {
                  const effectiveUserId = activeUserId || user?.id
                  if (!effectiveUserId) {
                    toast.error("Error", { description: "You must be logged in" })
                    return
                  }
                  const result = await closeIssueAction(post.id, effectiveUserId, fixer.username)
                  if (result.success) {
                    notifyPostGone(post.id)
                    refreshPendingReviews()
        toast.success("Fix Approved!", {
                      description: `${formatSatsValue(post.reward || 0)} sent to @${fixer.username}`,
                    })
                    closeDeviceFixReview()
                    setDeviceFixerProfile(null)
                    const { data: updatedPost } = await supabase.from("posts").select("*").eq("id", post.id).single()
                    if (updatedPost) setPost(updatedPost as Post)
                    await refreshProfile()
                  } else {
                    toast.error("Error", { description: result.error || "Failed to approve fix" })
                  }
                } catch (error) {
                  console.error("Error approving fix:", error)
                  toast.error("Error", { description: "An unexpected error occurred" })
                } finally {
                  setIsClosingIssue(false)
                }
              }}
              disabled={isClosingIssue || !fixer}
              className="w-full bg-green-600 hover:bg-green-700 text-white"
            >
              {isClosingIssue ? "Processing..." : `Approve & pay ${formatSatsValue(post.reward || 0)}`}
            </Button>
            
            <Button
              variant="outline"
              onClick={async () => {
                // A pending submission: clear it so the job reopens for
                // everyone (feed and devices), and notify the fixer's pet.
                if (post.under_review) {
                  await handleRejectFix()
                  closeDeviceFixReview()
                  setDeviceFixerProfile(null)
                  return
                }
                if (!fixer) return
                setIsRejectingDeviceFix(true)
                try {
                  await recordDeviceRejectionAction({
                    fixerUserId: fixer.id,
                    postId: post.id,
                    message: `"${post.title?.substring(0, 30) || 'Issue'}" was rejected`,
                  })
                  toast("Fix rejected", { description: "The issue is open again." })
                  closeDeviceFixReview()
                  setDeviceFixerProfile(null)
                } catch (error) {
                  console.error("Error rejecting fix:", error)
                  toast.error("Error", { description: "Failed to reject fix" })
                } finally {
                  setIsRejectingDeviceFix(false)
                }
              }}
              size="xl"
              disabled={isRejectingDeviceFix || isReviewing}
              className="w-full text-orange-600 border-orange-500 hover:bg-orange-500/10 dark:text-orange-400"
            >
              {isRejectingDeviceFix || isReviewing ? "Rejecting..." : "Reject"}
            </Button>
            
            <button
              onClick={() => {
                closeDeviceFixReview()
                setDeviceFixerProfile(null)
                setShowCloseIssueDialog(true)
              }}
              className="w-full text-sm text-muted-foreground hover:text-foreground py-2"
            >
              Wrong person?{" "}
              <span className="underline decoration-dotted decoration-1 underline-offset-4">Select a different fixer</span>
            </button>
          </div>
        </div>
      </div>
    )
  }

  // Main content of the page when not in camera or before/after view

  return (
    <div className="relative">
      {!showContent && (
        <div className="absolute inset-0 z-10 transition-opacity duration-150 opacity-100">
          <PostDetailSkeleton />
        </div>
      )}
      
      {/* Real Content: fades in when showContent is true */}
      <div className={`transition-opacity duration-150 ${showContent ? 'opacity-100' : 'opacity-0'}`}>
        {post && (
          <>
            {/* Desktop: Side-by-side layout | Mobile: Single column */}
            <div className="min-h-[100dvh] lg:min-h-0 lg:flex lg:h-[calc(100vh-64px-var(--viewing-as-h))] lg:overflow-hidden bg-background animate-in fade-in duration-300">
              {/* Left Panel - Post Details (scrollable) */}
              {/* A column as tall as the screen, so the treasure pile sits at its bottom */}
              <div className="flex min-h-[100dvh] w-full flex-col lg:min-h-0 lg:w-[380px] xl:w-[420px] lg:flex-shrink-0 lg:overflow-y-auto lg:border-r lg:border-gray-200 lg:dark:border-gray-800">
                {/* Children keep their own height ([&>*]:shrink-0): in the desktop panel the column scrolls instead of squeezing the photo */}
                <div className="container flex flex-1 flex-col px-4 pt-4 pb-6 lg:pt-4 lg:pb-8 mx-auto max-w-md lg:max-w-none [&>*]:shrink-0">
            {/* Updated image display logic to handle anonymous reviews */}
            {/* Show before/after for post owner, group admins, or completed fixes */}
            {/* Fixed takes priority over under_review */}
            {((post.fixed && (post.fixed_image_url || post.fix_proof_text)) ||
            (!post.fixed && post.under_review &&
            (post.submitted_fix_image_url || post.submitted_fix_proof_text) &&
            user &&
            post.user_id != null &&
            canReviewFix)) ? (
            (post.fixed ? (!post.fixed_image_url && post.fix_proof_text) : (!post.submitted_fix_image_url && post.submitted_fix_proof_text)) ? (
            <div className="mb-4">
              <div 
                className="relative w-full h-48 overflow-hidden rounded-lg cursor-pointer transition-opacity hover:opacity-90 mb-3"
                onClick={() => {
                  if (post.imageUrl || post.image_url) {
                    openFullscreenImage(post.imageUrl || post.image_url || '/placeholder.svg')
                  }
                }}
              >
                {post.has_image === false && !post.imageUrl && !post.image_url ? (
                  <div className="w-full h-full flex items-center justify-center bg-white dark:bg-gray-800">
                    <Image src="/icon-512x512.png" alt="Post" width={64} height={64} className="rounded-lg" />
                  </div>
                ) : (
                  <Image
                    src={post.imageUrl || post.image_url || '/placeholder.svg'}
                    alt={post.title}
                    fill
                    className="object-cover"
                  />
                )}
                {groupPill}
              </div>
              <div className="p-3 bg-green-50 dark:bg-green-950/20 rounded-lg border border-green-200 dark:border-green-800">
                <p className="text-sm font-medium mb-1">Proof of completion:</p>
                <p className="text-sm text-muted-foreground whitespace-pre-line break-words">
                  {renderTextWithLinks((post.fixed ? post.fix_proof_text : post.submitted_fix_proof_text) || "")}
                </p>
              </div>
            </div>
            ) : (
            <div className="grid grid-cols-2 gap-2 mb-4">
              <div>
                <div 
                  className="relative w-full h-40 overflow-hidden rounded-lg cursor-pointer transition-opacity hover:opacity-90"
                  onClick={() => {
                    if (post.imageUrl || post.image_url) {
                      openFullscreenImage(post.imageUrl || post.image_url || '/placeholder.svg')
                    }
                  }}
                >
                  {post.has_image === false && !post.imageUrl && !post.image_url ? (
                    <div className="w-full h-full flex items-center justify-center bg-white dark:bg-gray-800">
                      <Image src="/icon-512x512.png" alt="Before" width={64} height={64} className="rounded-lg" />
                    </div>
                  ) : (
                    <Image
                      src={post.imageUrl || post.image_url || '/placeholder.svg'}
                      alt="Before"
                      fill
                      className="object-cover"
                    />
                  )}
                  <div className="absolute top-2 left-2">
                    <span className="bg-black/50 text-white text-xs px-2 py-1 rounded">Before</span>
                  </div>
                  {groupPill}
                </div>
              </div>
              <div>
                <div 
                  className="relative w-full h-40 overflow-hidden rounded-lg cursor-pointer transition-opacity hover:opacity-90"
                  onClick={() => openFullscreenImage((post.fixed ? post.fixed_image_url : post.submitted_fix_image_url) || "/placeholder.svg")}
                >
                  <Image
                    src={(post.fixed ? post.fixed_image_url : post.submitted_fix_image_url) || "/placeholder.svg"}
                    alt="After"
                    fill
                    className="object-cover"
                  />
                  <div className="absolute top-2 left-2">
                    <span className="bg-black/50 text-white text-xs px-2 py-1 rounded">After</span>
                  </div>
                  {/* Action buttons overlaid on top-right */}
                  <div className="absolute top-2 right-2 flex gap-2">
                    {renderMoreMenu("bg-black/50 hover:bg-black/70 text-white border-0 p-2")}
                    <Button 
                      variant="ghost" 
                      size="icon" 
                      onClick={(e) => {
                        e.stopPropagation()
                        router.push("/")
                      }}
                      className="bg-black/50 hover:bg-black/70 text-white border-0 p-2"
                    >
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
                        <path d="M18 6 6 18" />
                        <path d="m6 6 12 12" />
                      </svg>
                      <span className="sr-only">Close</span>
                    </Button>
                  </div>
                </div>
              </div>
            </div>
            )) : !post.imageUrl && !post.image_url && post.has_image === false ? (
            <div className="mb-4">
              {/* Action buttons row - not overlaid since there's no image */}
              <div className="flex justify-end gap-2 mb-3">
                {renderMoreMenu("bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 p-2")}
                <Button 
                  variant="ghost" 
                  size="icon" 
                  onClick={(e) => {
                    e.stopPropagation()
                    router.push("/")
                  }}
                  className="bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 p-2"
                >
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
                    <path d="M18 6 6 18" />
                    <path d="m6 6 12 12" />
                  </svg>
                  <span className="sr-only">Close</span>
                </Button>
              </div>
              {/* The words in place of an image, all of them (the title stops at 50 characters), in the card's colour */}
              <BigWordsPanel
                full
                id={String(post.id)}
                color={rememberedBigWordsColor(String(post.id))}
                text={post.description || post.title}
                className="rounded-2xl"
              />
            </div>
          ) : (
            <div 
              className="relative w-full h-64 mb-4 overflow-hidden rounded-lg cursor-pointer transition-opacity hover:opacity-95"
              onClick={() => openFullscreenImage(post.imageUrl || post.image_url || '/placeholder.svg')}
            >
              <Image
                src={post.imageUrl || post.image_url || '/placeholder.svg'}
                alt={post.title}
                fill
                className="object-cover"
              />
              {groupPill}
              {/* Action buttons overlaid on top-right */}
              <div className="absolute top-2 right-2 flex gap-2">
                {renderMoreMenu("bg-black/50 hover:bg-black/70 text-white border-0 p-2")}
                <Button 
                  variant="ghost" 
                  size="icon" 
                  onClick={(e) => {
                    e.stopPropagation()
                    router.push("/")
                  }}
                  className="bg-black/50 hover:bg-black/70 text-white border-0 p-2"
                >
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
                    <path d="M18 6 6 18" />
                    <path d="m6 6 12 12" />
                  </svg>
                  <span className="sr-only">Close</span>
                </Button>
              </div>
            </div>
          )}
          <div className="mb-8 flex items-start justify-between gap-4">
            <div className="flex-1 min-w-0">
              {!(post.has_image === false && !post.imageUrl && !post.image_url) && (
                <h2 className="text-xl font-bold mb-1 whitespace-pre-line" style={{ overflowWrap: 'anywhere' }}>{renderTextWithLinks(jobHeading(post))}</h2>
              )}
              <div className="flex flex-col gap-1">
              {/* First line: Status, Time ago, and Creator */}
              <div className="flex items-center text-sm text-muted-foreground flex-wrap gap-x-2">
                {/* Status indicators are mutually exclusive: fixed takes priority over under_review */}
                {post.fixed ? (
                  <>
                    <div className="flex items-center whitespace-nowrap">
                      <span className="w-1.5 h-1.5 rounded-full bg-green-500 mr-1.5"></span>
                      <span>
                        Fixed{fixerProfile?.username && ` by @${fixerProfile.username}`}
                      </span>
                    </div>
                    <span className="hidden sm:inline">•</span>
                  </>
                ) : post.under_review ? (
                  <>
                    <div className="flex items-center whitespace-nowrap">
                      <span className="w-1.5 h-1.5 rounded-full bg-yellow-500 mr-1.5"></span>
                      <span>Under Review</span>
                    </div>
                    <span className="hidden sm:inline">•</span>
                  </>
                ) : (
                  <>
                    <div className="flex items-center whitespace-nowrap">
                      <span className="w-1.5 h-1.5 rounded-full bg-primary mr-1.5"></span>
                      <span>Open</span>
                    </div>
                    <span className="hidden sm:inline">•</span>
                  </>
                )}
                {/* Time ago */}
                <span className="whitespace-nowrap">
                  {formatDistanceToNow(new Date(post.fixed ? (post.fixed_at || post.createdAt || post.created_at) : (post.createdAt || post.created_at || Date.now())), { addSuffix: false })
                    .replace("about ", "")
                    .replace(" hours", " hrs")
                    .replace(" minutes", " mins")}{" "}
                  ago
                </span>
                {/* Creator */}
                {!post.fixed && post.created_by && (
                  <>
                    <span className="hidden sm:inline">•</span>
                    <span className="whitespace-nowrap">Created by {post.created_by.split(' ').map((name, i, arr) => i === arr.length - 1 && arr.length > 1 ? name.charAt(0) : name).join(' ')}</span>
                  </>
                )}
              </div>
              </div>
              {!post.fixed && post.under_review && post.submitted_fix_by_name && (
                <div className="flex items-center mt-1 text-sm text-muted-foreground">
                  <span>Fix submitted by {post.submitted_fix_by_name}</span>
                </div>
              )}

              
            </div>
            
            {/* Bitcoin Map Marker with Sats Reward on the right - EXACT copy from dashboard */}
            <div style={{ position: "relative", width: "48px", height: "48px" }}>
              <div
                className="marker-container"
                style={{
                  width: "48px",
                  height: "48px",
                  borderRadius: "50%",
                  background: "#FED56B",
                  border: "1px solid #C5792D",
                  boxShadow: "0 0 0 1px #F4C14F",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <img
                  src="/images/bitcoin-logo.png"
                  alt="Bitcoin"
                  width={43}
                  height={43}
                  style={{ zIndex: 1 }}
                />
              </div>
              {/* Badge absolutely positioned over the coin */}
              <div
                style={{
                  position: "absolute",
                  bottom: "-20px",
                  left: "50%",
                  transform: "translateX(-50%)",
                  background: "#fff",
                  color: "black",
                  padding: "2px 10px",
                  fontSize: "14.4px",
                  fontWeight: "bold",
                  borderRadius: "14.4px",
                  border: "1px solid #F7931A",
                  boxShadow: "0 2px 3px rgba(0, 0, 0, 0.1)",
                  fontFamily: "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
                  minWidth: "24px",
                  textAlign: "center",
                  zIndex: 3,
                  pointerEvents: "auto",
                  width: "max-content",
                }}
              >
                {(() => {
                  const sats = post.reward
                  if (sats === 0) return "0"
                  if (sats < 1000) return sats.toString()
                  const inK = sats / 1000
                  if (inK === Math.floor(inK)) {
                    return `${Math.floor(inK)}k`
                  }
                  return `${inK.toFixed(1)}k`.replace(".0k", "k")
                })()}
              </div>
            </div>
            
            <style jsx>{`
              .marker-container {
                position: relative;
                overflow: hidden;
              }
              .marker-container::before {
                content: '';
                position: absolute;
                top: -50%;
                left: -50%;
                width: 200%;
                height: 200%;
                background: linear-gradient(
                  120deg,
                  rgba(255, 255, 255, 0) 30%,
                  rgba(255, 255, 255, 0.5) 50%,
                  rgba(255, 255, 255, 0) 70%
                );
                transform: rotate(0deg);
                animation: shine 2.5s infinite ease-in-out;
                z-index: 2;
                pointer-events: none;
              }
              @keyframes shine {
                0% {
                  transform: translate(-100%, -100%) rotate(25deg);
                }
                100% {
                  transform: translate(100%, 100%) rotate(25deg);
                }
              }
            `}</style>
          </div>
          
          {/* Map Widget - Mobile only (hidden on desktop where we have side map) */}
          {post.latitude && post.longitude && (
            <div className="mb-4 lg:hidden">
              <StaticMapWidget
                latitude={Number(post.latitude)}
                longitude={Number(post.longitude)}
                title={post.title}
                locationLabel={displayLocation}
                height={160}
              />
            </div>
          )}
          
          {post.fixed && post.fix_proof_text && (
            <div className="mb-6 p-4 bg-green-50 dark:bg-green-950/20 rounded-lg border border-green-200 dark:border-green-800">
              <h3 className="font-medium mb-2">Proof of completion:</h3>
              <p className="text-sm text-muted-foreground whitespace-pre-line break-words">{renderTextWithLinks(post.fix_proof_text)}</p>
            </div>
          )}
          {post.fixed && post.fixer_note && (
            <div className="mb-6 p-4 bg-gray-50 dark:bg-gray-900/50 rounded-lg border">
              <h3 className="font-medium mb-2">Fixer's note:</h3>
              <p className="text-sm text-muted-foreground">{post.fixer_note}</p>
            </div>
          )}
          {nextReview && (
            <Button
              size="xl"
              variant="outline"
              className="w-full mb-6"
              onClick={() => router.push(`/post/${nextReview.id}`)}
            >
              <span className="whitespace-nowrap">Review next fix</span>
              {reviewsLeft.length > 1 && (
                <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-sm font-semibold text-muted-foreground">
                  {reviewsLeft.length} left
                </span>
              )}
            </Button>
          )}
          {/* AI Review - only visible to post owner or group admin when a fix is under review */}
          {!post.fixed &&
          post.under_review &&
          (post.submitted_fix_image_url || post.submitted_fix_proof_text) &&
          post.ai_analysis &&
          user &&
          post.user_id != null &&
          canReviewFix && (
            <div className="p-3 bg-muted rounded-lg mb-6">
              <p className="text-sm font-medium mb-1">AI Review</p>
              <p className="text-sm text-muted-foreground whitespace-pre-line">{post.ai_analysis}</p>
              {post.ai_confidence_score && (
                <div className="mt-2 text-xs text-muted-foreground">Confidence Score: {post.ai_confidence_score}/10</div>
              )}
            </div>
          )}
          {/* Check if this is the post owner or group admin viewing a fix under review */}
          {!post.fixed &&
          post.under_review &&
          (post.submitted_fix_image_url || post.submitted_fix_proof_text) &&
          user &&
          post.user_id != null &&
          canReviewFix ? (
            <div className="space-y-4 mb-6">
              {post.submitted_fix_proof_text && (
                <div className="p-3 bg-green-50 dark:bg-green-950/20 rounded-lg border border-green-200 dark:border-green-800">
                  <p className="text-sm font-medium mb-1">Proof of completion:</p>
                  <p className="text-sm text-muted-foreground whitespace-pre-line break-words">{renderTextWithLinks(post.submitted_fix_proof_text)}</p>
                </div>
              )}
              {post.submitted_fix_note && (
                <div className="p-3 bg-gray-50 dark:bg-gray-900/50 rounded-lg">
                  <p className="text-sm font-medium mb-1">Fixer's note:</p>
                  <p className="text-sm text-muted-foreground">{post.submitted_fix_note}</p>
                </div>
              )}
              <Card className="border dark:border-gray-800">
                <CardContent className="p-3">
                  <div className="flex items-center">
                    <div className="p-2 mr-3 bg-amber-100 rounded-full dark:bg-amber-950/50">
                      <BitcoinLogo size={16} />
                    </div>
                    <div>
                      <p className="text-lg font-bold">{formatSatsValue(post.reward)}</p>
                      <p className="text-sm font-medium text-muted-foreground">Reward</p>
                    </div>
                  </div>
                </CardContent>
              </Card>
              <div className="flex flex-col gap-3">
                <Button size="xl" onClick={handleApproveFix} disabled={isReviewing} className="w-full">
                  {isReviewing ? (
                    <div className="flex items-center">
                      <svg
                        className="animate-spin -ml-1 mr-2 h-4 w-4 text-white"
                        xmlns="http://www.w3.org/2000/svg"
                        fill="none"
                        viewBox="0 0 24 24"
                      >
                        <circle
                          className="opacity-25"
                          cx="12"
                          cy="12"
                          r="10"
                          stroke="currentColor"
                          strokeWidth="4"
                        ></circle>
                        <path
                          className="opacity-75"
                          fill="currentColor"
                          d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                        ></path>
                      </svg>
                      Processing...
                    </div>
                  ) : (
                    "Approve & Pay Reward"
                  )}
                </Button>
                <Button size="xl" onClick={handleRejectFix} disabled={isReviewing} variant="outline" className="w-full">
                  Reject
                </Button>
              </div>
            </div>
          ) : null}
          {/* Closing the sheet below must not strand the reward: until it is
              withdrawn (onSuccess clears anonymousFixedPostId), keep a way back. */}
          {anonymousFixedPostId === post.id && !showAnonymousRewardOptions && !showLightningModal && (
            <div className="fixed inset-x-0 bottom-0 z-40 px-4 pb-[calc(env(safe-area-inset-bottom,0px)+5.5rem)] lg:pb-6">
              <Button
                size="xl"
                className="mx-auto flex w-full max-w-md bg-green-600 text-white shadow-lg hover:bg-green-700"
                onClick={() => setShowAnonymousRewardOptions(true)}
              >
                Claim your {formatSatsValue(post.reward)}
              </Button>
            </div>
          )}
          {/* Fix approved (anonymous fixer): sheet with the standard X and drag-to-close.
              Closing only hides it; the withdraw flow opens on top as before. */}
          <BottomSheet
            open={showAnonymousRewardOptions && anonymousFixedPostId === post.id}
            onOpenChange={(open) => {
              if (!open) setShowAnonymousRewardOptions(false)
            }}
          >
            <BottomSheetContent
              onDismiss={() => setShowAnonymousRewardOptions(false)}
              onOpenAutoFocus={(e) => {
                e.preventDefault()
                ;(e.currentTarget as HTMLElement | null)?.focus()
              }}
              aria-describedby={undefined}
              header={
                <div className="px-5 pb-3 pt-1 text-left lg:pt-6">
                  <BottomSheetTitle className="pr-10 text-xl font-bold">Fix Approved!</BottomSheetTitle>
                </div>
              }
            >
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 pt-5 space-y-6">
                <div className="text-center">
                  <p className="text-lg mb-6 text-muted-foreground">
                    You earned
                  </p>

                  {/* Prominent reward amount */}
                  <div className="mb-2">
                    <div className="flex items-center justify-center gap-2">
                      <BitcoinLogo size={32} />
                      <span className="text-5xl font-bold">{post.reward.toLocaleString()}</span>
                      <span className="text-3xl font-normal text-muted-foreground">sats</span>
                    </div>
                    {calculateUsdValue(post.reward) && (
                      <p className="text-lg text-muted-foreground mt-2">
                        ${calculateUsdValue(post.reward)} USD
                      </p>
                    )}
                  </div>

                  <p className="mt-6 text-sm text-muted-foreground">
                    Withdraw your sats now or create an account to save your earnings.
                  </p>
                </div>

                <div className="space-y-3">
                  <Button size="xl" className="w-full bg-green-600 hover:bg-green-700 text-white" onClick={() => setShowLightningModal(true)}>
                    Withdraw {formatSatsValue(post.reward)}
                  </Button>
                  <Button
                    size="xl"
                    variant="outline"
                    className="w-full"
                    onClick={() => {
                      // Store anonymous reward info in localStorage for claiming after signup
                      if (typeof window !== 'undefined') {
                        localStorage.setItem('pending_anonymous_reward_post', anonymousFixedPostId || '')
                        localStorage.setItem('pending_anonymous_reward_amount', post.reward.toString())
                      }
                      router.push(`/auth/register?postId=${anonymousFixedPostId}`)
                    }}
                  >
                    Create Account & Save Reward
                  </Button>
                </div>
              </div>
            </BottomSheetContent>
          </BottomSheet>
          {/* Withdraw my submission: confirm in a bottom sheet */}
          <BottomSheet open={showWithdrawSheet} onOpenChange={(open) => !isWithdrawing && setShowWithdrawSheet(open)}>
            <BottomSheetContent
              onDismiss={() => setShowWithdrawSheet(false)}
              dismissible={!isWithdrawing}
              onOpenAutoFocus={(e) => {
                e.preventDefault()
                ;(e.currentTarget as HTMLElement | null)?.focus()
              }}
              header={
                <div className="px-5 pb-phi-2 pt-1 text-left lg:pt-6">
                  <BottomSheetTitle className="pr-10 text-xl font-bold">Withdraw your submission?</BottomSheetTitle>
                </div>
              }
            >
              <div className="space-y-phi-4 px-5 pb-phi-4 pt-phi-1">
                {/* Short enough for one line on a 390px-wide phone */}
                <BottomSheetDescription className="text-phi-base text-muted-foreground">
                  Your fix is removed and the issue reopens.
                </BottomSheetDescription>
                <div className="space-y-phi-2">
                  <Button size="xl" variant="destructive" onClick={handleWithdrawFix} disabled={isWithdrawing} className="w-full">
                    {isWithdrawing ? "Withdrawing..." : "Withdraw submission"}
                  </Button>
                  <Button size="xl" variant="outline" onClick={() => setShowWithdrawSheet(false)} disabled={isWithdrawing} className="w-full">
                    Cancel
                  </Button>
                </div>
              </div>
            </BottomSheetContent>
          </BottomSheet>
          <LightningInvoiceModal
            open={showLightningModal}
            onOpenChange={setShowLightningModal}
            rewardAmount={post.reward}
            postId={post.id}
            onSuccess={() => {
              // Immediately hide UI to prevent re-submission
              setShowAnonymousRewardOptions(false)
              setShowLightningModal(false)
              setAnonymousFixedPostId(null)
              
              // Clear localStorage to prevent showing option again on refresh
              if (typeof window !== 'undefined') {
                localStorage.removeItem('pending_anonymous_reward_post')
                localStorage.removeItem('pending_anonymous_reward_amount')
              }
              
              toast.success("Reward Claimed!", {
                description: `${formatSatsValue(post.reward)} sats sent to your Lightning wallet`,
              })
              router.push("/")
            }}
          />
          {pendingAnonymousFixPostId && (
            <AnonymousFixSubmissionModal
              open={showAnonymousFixSubmissionModal}
              onOpenChange={setShowAnonymousFixSubmissionModal}
              postId={pendingAnonymousFixPostId}
              rewardAmount={post.reward}
              onLightningAddressSubmitted={() => {
                toast.success("Lightning Address Saved", {
                  description: "If your fix is approved, your reward will be sent to this address.",
                })
                setPendingAnonymousFixPostId(null)
                router.push("/")
              }}
              onAccountCreationRequested={() => {
                setPendingAnonymousFixPostId(null)
              }}
            />
          )}
          
          {!post.fixed && !post.under_review && !post.deleted_at && (
            <Button className="w-full h-12 mt-6 bg-green-600 hover:bg-green-700 text-white text-lg font-semibold" onClick={() => {
              if (post.has_image === false) {
                setShowTextProofForm(true)
              } else {
                setShowCamera(true)
              }
            }}>Start</Button>
          )}
          
          {/* The submitter can take their fix back while it awaits review */}
          {viewerSubmittedFix && (
            <Button
              variant="outline"
              className="w-full h-12 mt-6 text-lg font-semibold text-orange-600 border-orange-500 hover:bg-orange-500/10 dark:text-orange-400"
              onClick={() => setShowWithdrawSheet(true)}
            >
              Withdraw submission
            </Button>
          )}

          {/* Mark Complete button - only visible to original poster */}
          {canCloseIssue && (
            <Button 
              variant="outline" 
              className="w-full h-12 mt-4 text-lg font-semibold"
              onClick={() => {
                setSelectedFixerUsername("")
                setFixerSearchQuery("")
                setSearchedFixerProfile(null)
                setShowCloseIssueDialog(true)
              }}
            >
              Mark complete
            </Button>
          )}

          {/* Deadline: set from the ⋯ menu (rarely used); shown here only when one exists */}
          {!!deadline && !post.fixed && !post.deleted_at && (
            <button
              type="button"
              disabled={!canEditDeadline}
              onClick={() => setShowDeadlinePicker(true)}
              className="mt-4 flex w-full items-center justify-center gap-1.5 text-sm text-muted-foreground enabled:hover:text-foreground disabled:cursor-default"
            >
              <Clock className="h-4 w-4" aria-hidden="true" />
              {`Expires ${formatAbbreviatedTimeRemaining(deadline)}`}
              {canEditDeadline && <span className="sr-only">. Change deadline</span>}
            </button>
          )}

          {/* The reward as treasure: open posts with sats on them */}
          {!post.fixed && !post.deleted_at && (post.reward || 0) > 0 && (
            <TreasurePile className="-mx-4 -mb-6 mt-auto pt-6 lg:-mb-8" />
          )}

          <BottomSheet open={showDeadlinePicker && canEditDeadline} onOpenChange={setShowDeadlinePicker}>
            <BottomSheetContent
              onDismiss={() => setShowDeadlinePicker(false)}
              onOpenAutoFocus={(e) => {
                e.preventDefault()
                ;(e.currentTarget as HTMLElement | null)?.focus()
              }}
              header={
                <div className="px-5 pb-3 pt-1 text-left lg:pt-6">
                  <BottomSheetTitle className="pr-10 text-xl font-bold">{deadline ? "Change deadline" : "Add deadline"}</BottomSheetTitle>
                  <BottomSheetDescription className="text-sm text-muted-foreground">The post closes and the reward is refunded if nobody fixes it in time.</BottomSheetDescription>
                </div>
              }
            >
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 pt-3">
              <div className="grid grid-cols-2 gap-2">
                {[{ label: '1 hour', hrs: 1 }, { label: '12 hours', hrs: 12 }, { label: '1 day', hrs: 24 },
                  { label: '3 days', hrs: 72 }, { label: '7 days', hrs: 168 }].map(({ label, hrs }) => (
                  <Button
                    key={label}
                    type="button"
                    variant="outline"
                    onClick={() => { handleUpdateDeadline(new Date(Date.now() + hrs * 3600_000)); setShowDeadlinePicker(false) }}
                    className={`h-12 text-base font-semibold ${
                      deadline && Math.abs(deadline.getTime() - Date.now() - hrs * 3600_000) < 60_000 ? 'border-green-600 text-green-700 dark:text-green-400' : ''
                    }`}
                  >
                    {label}
                  </Button>
                ))}
                {deadline && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => { handleUpdateDeadline(null); setShowDeadlinePicker(false) }}
                    className="h-12 text-base font-semibold text-red-600 dark:text-red-400"
                  >
                    Remove
                  </Button>
                )}
              </div>
              </div>
            </BottomSheetContent>
          </BottomSheet>

          {/* Deleted post banner */}
          {post.deleted_at && (
            <div className="mt-6 p-4 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded-lg">
              <p className="text-red-600 dark:text-red-400 font-medium text-center">
                This post has been deleted
              </p>
            </div>
          )}
                </div>
              </div>
              {/* End Left Panel */}

              {/* Right Panel - Map (Desktop only) */}
              {post.latitude && post.longitude && (
                <div className="hidden lg:block flex-1 relative">
                  <PostDetailMap post={post} />
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Close Issue sheet: who fixed it (or delete instead) */}
      <BottomSheet open={showCloseIssueDialog && canManagePost} onOpenChange={setShowCloseIssueDialog}>
        <BottomSheetContent
          onDismiss={() => setShowCloseIssueDialog(false)}
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            ;(e.currentTarget as HTMLElement | null)?.focus()
          }}
          header={
            <div className="px-5 pb-3 pt-1 text-left lg:pt-6">
              <BottomSheetTitle className="pr-10 text-xl font-bold">Close issue</BottomSheetTitle>
              <BottomSheetDescription className="text-sm text-muted-foreground">
                Who fixed it? They will get the {formatSatsValue(post?.reward || 0)} reward.
              </BottomSheetDescription>
            </div>
          }
        >
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 pt-3">
            <div className="space-y-4">
                {/* Family member quick select - horizontal scroll */}
                {getAvailableFixers().length > 0 && (
                  <div 
                    className="flex overflow-x-auto scrollbar-hide gap-3 py-2 -mx-2 px-2"
                    style={{ 
                      scrollbarWidth: 'none', 
                      msOverflowStyle: 'none'
                    }}
                  >
                    {getAvailableFixers().map((account) => (
                      <button
                        key={account.id}
                        onClick={() => {
                          // Toggle selection - deselect if already selected
                          if (selectedFixerUsername === account.username) {
                            setSelectedFixerUsername("")
                          } else {
                            setSelectedFixerUsername(account.username || "")
                          }
                          setFixerSearchQuery("")
                          setUsernameSearchResults([])
                          setHasSearchedUsername(false)
                        }}
                        className={`flex flex-col items-center gap-1 p-2 rounded-lg transition-all flex-shrink-0 min-w-[68px] ${
                          selectedFixerUsername === account.username 
                            ? 'bg-green-100 dark:bg-green-900/30 ring-2 ring-green-500' 
                            : 'hover:bg-gray-100 dark:hover:bg-gray-700'
                        }`}
                        title={`Assign to ${account.name}`}
                      >
                        <Avatar className="h-12 w-12">
                          <AvatarImage
                            src={account.avatar_url ?? undefined}
                            alt={account.name || "User"}
                          />
                          <AvatarFallback>
                            <User className="h-5 w-5" />
                          </AvatarFallback>
                        </Avatar>
                        <span className="text-xs text-gray-600 dark:text-gray-400 truncate max-w-[60px]">
                          {account.name?.split(' ')[0]}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              
                {/* Username search */}
                <div className="space-y-2">
                  <input
                    type="search"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="Or search by @username"
                    value={fixerSearchQuery}
                    onChange={(e) => setFixerSearchQuery(e.target.value)}
                    className="w-full h-11 px-3 border border-gray-200 dark:border-gray-700 rounded-lg bg-white dark:bg-gray-800 text-base"
                  />
                
                  {/* Search results / feedback */}
                  {fixerSearchQuery.length >= 2 && (
                    <div className="space-y-1">
                      {isSearchingUsername ? (
                        <p className="text-sm text-muted-foreground px-1">Searching...</p>
                      ) : hasSearchedUsername && usernameSearchResults.length === 0 ? (
                        <p className="text-sm text-muted-foreground px-1">No matching users</p>
                      ) : usernameSearchResults.length > 0 ? (
                        <div className="space-y-1">
                          {usernameSearchResults.map((result) => (
                            <button
                              key={result.id}
                              onClick={() => {
                                setSelectedFixerUsername(result.username)
                                setFixerSearchQuery('')
                                setUsernameSearchResults([])
                                setHasSearchedUsername(false)
                              }}
                              className={`w-full flex items-center gap-3 p-2 rounded-lg transition-all ${
                                selectedFixerUsername === result.username 
                                  ? 'bg-green-100 dark:bg-green-900/30 ring-2 ring-green-500' 
                                  : 'bg-gray-50 dark:bg-gray-700 hover:bg-gray-100 dark:hover:bg-gray-600'
                              }`}
                            >
                              <Avatar className="h-8 w-8">
                                <AvatarImage
                                  src={result.avatar_url ?? undefined}
                                  alt={result.name || "User"}
                                />
                                <AvatarFallback>
                                  <User className="h-4 w-4" />
                                </AvatarFallback>
                              </Avatar>
                              <div className="text-left min-w-0 flex-1">
                                <p className="font-medium text-sm truncate">{result.name}</p>
                                <p className="text-xs text-muted-foreground truncate">@{result.username}</p>
                              </div>
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              
                {/* Selected fixer display */}
                {selectedFixerUsername && (
                  <div className="p-3 bg-green-50 dark:bg-green-900/20 rounded-lg border border-green-200 dark:border-green-800">
                    <p className="text-sm text-green-700 dark:text-green-300">
                      <span className="font-medium">@{selectedFixerUsername}</span> will receive {formatSatsValue(post?.reward || 0)}
                    </p>
                  </div>
                )}
              

              {/* Action buttons */}
              <div className="space-y-2 pt-2">
                <Button
                  size="xl"
                  onClick={handleCloseIssue}
                  disabled={!selectedFixerUsername || isClosingIssue}
                  className="w-full bg-green-600 hover:bg-green-700 text-white"
                >
                  {isClosingIssue ? "Processing..." : "Confirm & Send Reward"}
                </Button>

                {/* Not Fixed Yet button - only show when a fixer is selected (e.g., from device email) */}
                {selectedFixerUsername && searchedFixerProfile && (
                  <Button
                    size="xl"
                    variant="outline"
                    onClick={handleRejectDeviceFix}
                    disabled={isRejectingDeviceFix}
                    className="w-full text-orange-600 border-orange-500 hover:bg-orange-500/10 dark:text-orange-400"
                  >
                    {isRejectingDeviceFix ? "Sending..." : "Not Fixed Yet"}
                  </Button>
                )}

                <p className="py-1 text-center text-sm text-muted-foreground">or</p>

                {/* Asks for confirmation before deleting */}
                <Button
                  size="xl"
                  variant="outline"
                  onClick={() => {
                    setShowCloseIssueDialog(false)
                    // Open once the close sheet has slid away, so the two
                    // sheets don't fight over focus and the page's pointer lock
                    setTimeout(() => setShowDeleteConfirm(true), 250)
                  }}
                  className="w-full"
                >
                  Delete post instead
                </Button>
              </div>
            </div>
          </div>
        </BottomSheetContent>
      </BottomSheet>

      {/* Delete: confirm in a bottom sheet */}
      <BottomSheet open={showDeleteConfirm} onOpenChange={(open) => !isDeletingPost && setShowDeleteConfirm(open)}>
        <BottomSheetContent
          onDismiss={() => setShowDeleteConfirm(false)}
          dismissible={!isDeletingPost}
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            ;(e.currentTarget as HTMLElement | null)?.focus()
          }}
          header={
            <div className="px-5 pb-phi-2 pt-1 text-left lg:pt-6">
              <BottomSheetTitle className="pr-10 text-xl font-bold">Delete this post?</BottomSheetTitle>
            </div>
          }
        >
          <div className="space-y-phi-4 px-5 pb-phi-4 pt-phi-1">
            <BottomSheetDescription className="text-phi-base text-muted-foreground">
              Your {formatSatsValue(post?.reward || 0)} reward goes back to your wallet.
            </BottomSheetDescription>
            <div className="space-y-phi-2">
              <Button size="xl" variant="destructive" onClick={handleDeletePost} disabled={isDeletingPost} className="w-full">
                {isDeletingPost ? "Deleting..." : "Delete post"}
              </Button>
              <Button size="xl" variant="outline" onClick={() => setShowDeleteConfirm(false)} disabled={isDeletingPost} className="w-full">
                Cancel
              </Button>
            </div>
          </div>
        </BottomSheetContent>
      </BottomSheet>

      {/* Fullscreen Image Viewer */}
      {showFullscreenImage && fullscreenImageSrc && (
        <div
          className="fixed inset-0 z-[100] bg-black/95 flex items-center justify-center"
          onClick={closeFullscreenImage}
        >
          <button
            onClick={closeFullscreenImage}
            className="absolute top-4 right-4 z-[101] w-10 h-10 flex items-center justify-center bg-white/10 hover:bg-white/20 text-white rounded-full transition-colors"
            aria-label="Close fullscreen image"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
          <div
            className="relative w-full h-full max-w-7xl max-h-screen p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <Image
              src={fullscreenImageSrc}
              alt="Fullscreen view"
              fill
              className="object-contain"
              quality={100}
            />
          </div>
        </div>
      )}
    </div>
  )
}

