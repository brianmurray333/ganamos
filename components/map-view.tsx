"use client"

import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from "react"
import { useRouter } from "next/navigation"
import { X, RefreshCw, AlertCircle, Heart, Plus, Clock, Gift, Earth, Map, Timer } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { Post } from "@/lib/types"
import { formatSatsValue, formatTimeAgo } from "@/lib/utils"
import { useAuth } from "@/components/auth-provider"
import { loadGoogleMaps } from "@/lib/google-maps-loader"
import {
  MapCanvasPlaceholder,
  MAP_CANVAS_LIGHT,
  MAP_FAB_CLASS,
  MAP_FAB_STACK_CLASS,
  MAP_SEARCH_INPUT_CLASS,
  MAP_SEARCH_TOP,
  MAP_SEARCH_WRAPPER_CLASS,
} from "@/components/map-placeholder"
import { createBrowserSupabaseClient } from "@/lib/supabase"
import { DonationModal } from "@/components/donation-modal"
import { getCurrentLocationWithName } from "@/lib/geocoding"
import dynamic from "next/dynamic"

const GlobeMapView = dynamic(
  () => import("./globe-map-view").then((mod) => mod.GlobeMapView),
  {
    ssr: false,
    loading: () => (
      <div className="w-full h-full flex items-center justify-center bg-background">
        <div className="w-12 h-12 border-4 border-amber-500/30 border-t-amber-500 rounded-full animate-spin" />
      </div>
    ),
  }
)

const containerStyle = {
  width: "100%",
  height: "100%",
}

// Docked bottom nav clearance for buttons (82px nav height + some padding)
const BOTTOM_NAV_CLEARANCE = 100

const defaultCenter = {
  lat: 37.7749,
  lng: -122.4194,
}

const defaultZoom = 13

/**
 * The full-screen /map page keeps a single google.maps.Map alive for the whole
 * session instead of constructing a new one (and re-downloading tiles) every
 * time the user switches back to the Map tab. Its DOM node is moved into the
 * new container on remount and detached on unmount. Embedded/modal maps
 * (desktop dashboard, donation flow) are not shared.
 * This also follows Google's guidance to reuse map instances (each new Map is
 * a billed map load).
 */
interface PersistentMap {
  map: google.maps.Map
  el: HTMLDivElement
  tilesLoaded: boolean
  centeredKey: string | null
}
let persistentMap: PersistentMap | null = null
// Last posts shown on /map, so markers appear immediately on a revisit while
// the fresh query runs.
let lastMapPosts: Post[] | null = null

function isGoogleMapsReady() {
  return typeof window !== "undefined" && !!(window.google?.maps?.Map && window.google?.maps?.LatLng)
}

/** @internal test hook */
export function __resetPersistentMapForTests() {
  persistentMap = null
  lastMapPosts = null
}

// Update the MapViewProps interface to include userLocation
interface MapViewProps {
  posts: Post[]
  centerPost?: Post // Optional post to center the map on
  center?: { lat: number; lng: number } // Custom center coordinates
  bounds?: any // google.maps.LatLngBounds at runtime
  onClose?: () => void // Made optional for desktop embedded use
  isLoading?: boolean
  isModal?: boolean // Flag to indicate if map is in a modal
  initialSearchQuery?: string // Initial search query to populate the search bar
  userLocation?: {
    latitude: number
    longitude: number
    zoomType: string
    name: string
    bounds?: any // google.maps.LatLngBounds at runtime
    lat: number
    lng: number
  } | null
  cityName?: string | null
  cityBounds?: {
    north: number
    south: number
    east: number
    west: number
  } | null
  onNewIssue?: () => void // Optional callback for floating "+" button (desktop dashboard)
  showPreviewCard?: boolean // Whether to show the post preview card when a marker is clicked (default: true)
  hideSearchOverlay?: boolean // Hide the search bar and donate button overlay (for embedded desktop use)
  disableMarkerClicks?: boolean // Explicitly disable marker click interactions (for donation modal)
}

// Declare google as a global type to avoid linting errors
declare global {
  interface Window {
    google?: any
  }
}

// Update the function parameters to include userLocation
function MapViewComponent({
  posts,
  centerPost,
  center,
  bounds,
  onClose,
  isLoading: externalLoading,
  isModal = false,
  initialSearchQuery = "",
  userLocation,
  cityName,
  cityBounds,
  onNewIssue,
  showPreviewCard = true,
  hideSearchOverlay = false,
  disableMarkerClicks = false,
}: MapViewProps) {
  const router = useRouter()
  const mapRef = useRef<HTMLDivElement>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [locationError, setLocationError] = useState<string | null>(null)
  const [mapInstance, setMapInstance] = useState<google.maps.Map | null>(null)
  const [mapInitialized, setMapInitialized] = useState(false)
  const [mapLoaded, setMapLoaded] = useState(false) // Track when map is visually loaded
  const [selectedPost, setSelectedPost] = useState<Post | null>(centerPost || null)
  const markersRef = useRef<{ [key: string]: any }>({})
  const PostMarkerClassRef = useRef<any>(null)
  const userLocationMarkerRef = useRef<google.maps.Marker | null>(null)
  // The pulsing overlay drawn under the user marker (must be detached too,
  // since the Google Map instance persists across visits)
  const userPulseOverlayRef = useRef<google.maps.OverlayView | null>(null)
  const isUnmountedRef = useRef(false) // Track if component is unmounting to abort operations
  const bitcoinLogoLoadedRef = useRef(false) // Track if Bitcoin logo image is preloaded

  const [searchQuery, setSearchQuery] = useState(initialSearchQuery)
  const [searchResults, setSearchResults] = useState<google.maps.places.AutocompletePrediction[]>([])
  const [showResults, setShowResults] = useState(false)
  const [autocompleteService, setAutocompleteService] = useState<google.maps.places.AutocompleteService | null>(null)
  const [placesService, setPlacesService] = useState<google.maps.places.PlacesService | null>(null)
  const [mapCenter, setMapCenter] = useState(
    userLocation ? { lat: userLocation.latitude, lng: userLocation.longitude } : defaultCenter,
  )
  const [zoom, setZoom] = useState(defaultZoom)
  const { user } = useAuth()
  const supabase = createBrowserSupabaseClient()
  const googleMapRef = useRef<google.maps.Map | null>(null)
  const [allPosts, setAllPosts] = useState<Post[]>(() =>
    posts.length === 0 && !isModal && lastMapPosts ? lastMapPosts : posts,
  )
  // Revisit of /map with the persistent map already showing tiles: skip the fade-in.
  const [instantReveal, setInstantReveal] = useState(false)
  const mapListenersRef = useRef<Array<{ remove: () => void } | null | undefined>>([])
  const attachedMapElRef = useRef<HTMLDivElement | null>(null)
  const localCenteredKeyRef = useRef<string | null>(null)
  const [isDonationModalOpen, setIsDonationModalOpen] = useState(false)
  const [userCleared, setUserCleared] = useState(false)
  const [viewMode, setViewMode] = useState<"flat" | "globe">("flat")
  const [searchedLocation, setSearchedLocation] = useState<{ lat: number; lng: number; zoom?: number } | null>(null)
  
  // Internal user location state - used when userLocation prop is not provided
  const [internalUserLocation, setInternalUserLocation] = useState<{
    latitude: number
    longitude: number
    zoomType: string
    name: string
    lat: number
    lng: number
  } | null>(null)
  
  // Use prop if provided, otherwise use internally fetched location
  const effectiveUserLocation = userLocation || internalUserLocation

  // Fetch user location if not provided as prop (for desktop dashboard)
  useEffect(() => {
    if (userLocation) return // Don't fetch if prop is provided
    
    const fetchLocation = async () => {
      try {
        // Background centring (desktop home map): never prompt
        const location = await getCurrentLocationWithName({ useCache: true, preferCached: true, noPrompt: true })
        if (location) {
          setInternalUserLocation({
            latitude: location.latitude,
            longitude: location.longitude,
            zoomType: "city",
            name: location.name,
            lat: location.latitude,
            lng: location.longitude,
          })
          // Update map center
          setMapCenter({ lat: location.latitude, lng: location.longitude })
        }
      } catch (error) {
        console.log('Could not get user location for map centering:', error)
        // Map will use default center (San Francisco)
      }
    }
    
    fetchLocation()
  }, [userLocation])

  // Sync posts prop with allPosts state when posts change (for dashboard where posts arrive async)
  useEffect(() => {
    if (posts && posts.length > 0) {
      setAllPosts(posts)
    }
  }, [posts])

  const onLoad = useCallback(
    (map: google.maps.Map) => {
      googleMapRef.current = map
      setMapInstance(map)

      // If we have city bounds, fit the map to those bounds
      if (cityBounds) {
        const bounds: any = new (window as any).google.maps.LatLngBounds(
          { lat: cityBounds.south, lng: cityBounds.west },
          { lat: cityBounds.north, lng: cityBounds.east },
        )
        map.fitBounds(bounds)
      }
      // Otherwise if we have user location, center on that
      else if (effectiveUserLocation) {
        map.setCenter({ lat: effectiveUserLocation.latitude, lng: effectiveUserLocation.longitude })
        map.setZoom(12)
      }

      // Set city name in search if available
      if (cityName) {
        setSearchQuery(cityName)
      }
    },
    [effectiveUserLocation, cityBounds, cityName],
  )

  const onUnmount = useCallback(() => {
    setMapInstance(null)
  }, [])

  const fetchPosts = useCallback(async () => {
    setIsLoading(true)
    try {
      if (supabase) {
        const { data, error } = await supabase
          .from("posts")
          .select(`
            *,
            group:group_id(
              id,
              name,
              description
            )
          `)
          .eq("fixed", false)
          .neq("under_review", true)
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
        if (error) {
          console.error("Error fetching posts:", error)
          setAllPosts([])
        } else {
          setAllPosts(data || [])
          if (!isModal) lastMapPosts = (data || []) as Post[]
        }
      } else {
        setAllPosts([])
      }
    } catch (error) {
      console.error("Error in fetchPosts:", error)
      setAllPosts([])
    } finally {
      setIsLoading(false)
    }
  }, [supabase, isModal])

  useEffect(() => {
    fetchPosts()
  }, [fetchPosts])

  useEffect(() => {
    if (mapInstance && effectiveUserLocation) {
      // Only recentre when the location actually changed since this map was
      // last centred, so returning to /map keeps the view where the user left it.
      const key = `${effectiveUserLocation.latitude},${effectiveUserLocation.longitude}|${
        cityBounds ? `${cityBounds.north},${cityBounds.south},${cityBounds.east},${cityBounds.west}` : ""
      }`
      const shared = !isModal && persistentMap && persistentMap.map === mapInstance ? persistentMap : null
      const lastKey = shared ? shared.centeredKey : localCenteredKeyRef.current
      if (lastKey === key) return
      if (shared) shared.centeredKey = key
      else localCenteredKeyRef.current = key

      // If we have city bounds, fit the map to those bounds
      if (cityBounds) {
        const bounds: any = new (window as any).google.maps.LatLngBounds(
          { lat: cityBounds.south, lng: cityBounds.west },
          { lat: cityBounds.north, lng: cityBounds.east },
        )
        mapInstance.fitBounds(bounds)
      } else {
        // Otherwise just center on user location
        mapInstance.setCenter({ lat: effectiveUserLocation.latitude, lng: effectiveUserLocation.longitude })
        mapInstance.setZoom(defaultZoom)
      }
    }
  }, [mapInstance, effectiveUserLocation, cityBounds])

  const handleMarkerClick = (post: Post) => {
    setSelectedPost(post)
  }

  const handleInfoWindowClose = () => {
    setSelectedPost(null)
  }

  const handleViewPost = () => {
    if (selectedPost) {
      router.push(`/post/${selectedPost.id}`)
    }
  }

  const handleNewPost = () => {
    router.push("/post/new")
  }

  const handleDonationClick = () => {
    setIsDonationModalOpen(true)
  }

  // Filter posts that have location data - memoized to prevent recalculation on every render
  const postsWithLocation = useMemo(() => {
    return allPosts.filter(
      (post) => post.latitude && post.longitude && !isNaN(Number(post.latitude)) && !isNaN(Number(post.longitude)),
    )
  }, [allPosts])

  // Re-add markers when posts arrive AFTER map is already loaded
  // This fixes the race condition where tilesloaded fires before fetchPosts completes
  useEffect(() => {
    if (mapInstance && mapLoaded) {
      addPostMarkers(mapInstance)
    }
  }, [mapInstance, mapLoaded, postsWithLocation])

  // Format date for preview card
  const formatPostDate = (post: Post) => {
    try {
      if (!post.createdAt && !post.created_at) return "Recently"
      const date = new Date(post.createdAt || post.created_at || Date.now())
      if (isNaN(date.getTime())) return "Recently"
      return formatTimeAgo(date)
    } catch (error) {
      return "Recently"
    }
  }

  // Format expiration time
  const formatExpiresIn = (expiresAt: string): string => {
    const diff = Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000)
    if (diff <= 0) return 'expired'
    if (diff < 3600) return `expires ${Math.floor(diff / 60)}m`
    if (diff < 86400) return `expires ${Math.floor(diff / 3600)}h`
    if (diff < 604800) return `expires ${Math.floor(diff / 86400)}d`
    return `expires ${Math.floor(diff / 604800)}w`
  }

  // Initialize map when component mounts. A layout effect so that, when the
  // persistent /map instance can be reused, it is attached before the first
  // paint (no placeholder flash on revisits).
  useLayoutEffect(() => {
    if (mapInitialized) return

    setLocationError(null)

    if (!isModal && persistentMap && isGoogleMapsReady()) {
      PostMarkerClassRef.current = PostMarkerClassRef.current || createPostMarkerClass()
      initializeMap()
      return
    }

    setIsLoading(true)
    loadGoogleMapsLocal()
  }, [mapInitialized])

  // Removed the problematic useEffect that was causing multiple marker redraws
  // Markers are now only added once during map initialization (line ~723)

  // Create PostMarker class after Google Maps is loaded
  const createPostMarkerClass = () => {
    if (!window.google || !window.google.maps) {
      console.error("Cannot create PostMarker class - Google Maps not available")
      return null
    }


    // Custom PostMarker class that extends OverlayView
    return class PostMarker extends window.google.maps.OverlayView {
      private position: google.maps.LatLng
      private containerDiv: HTMLDivElement
      private post: Post
      private map: google.maps.Map
      private isSelected: boolean
      private onClick: (post: Post) => void
      private markerId: string
      private isClickable: boolean
      private animationDelay: number
      private hasAnimated: boolean // Track if marker has been animated

      constructor(
        post: Post,
        map: google.maps.Map,
        isSelected: boolean,
        onClick: (post: Post) => void,
        isClickable = true,
        animationDelay = 0,
      ) {
        super()
        this.post = post
        this.markerId = post.id
        this.isClickable = isClickable
        this.animationDelay = animationDelay * 50 // 50ms stagger between markers
        this.hasAnimated = false // Initialize animation flag

        this.position = new window.google.maps.LatLng(Number(post.latitude), Number(post.longitude))
        this.isSelected = isSelected
        this.onClick = onClick
        this.map = map

        // Create container div for the marker
        this.containerDiv = document.createElement("div")
        this.containerDiv.className = "post-marker-container"
        this.containerDiv.style.position = "absolute"
        this.containerDiv.style.userSelect = "none"
        this.containerDiv.style.zIndex = "1"

        // Set cursor based on clickability
        this.containerDiv.style.cursor = this.isClickable ? "pointer" : "default"

        // Debug attribute to help identify in DOM
        this.containerDiv.setAttribute("data-marker-id", post.id)

        // Add click event listener only if clickable
        if (this.isClickable) {
          // Use both click and touchend for better mobile support
          const handleClick = (e: Event) => {
            e.stopPropagation()
            e.preventDefault()
            this.onClick(this.post)
          }
          
          this.containerDiv.addEventListener("click", handleClick)
          this.containerDiv.addEventListener("touchend", handleClick)
        }

        // Set the overlay's map
        this.setMap(map)
      }

      // Called when the overlay is added to the map
      onAdd() {
        // Create the marker content
        this.updateContent()

        // Add the element to the overlay pane
        const panes = this.getPanes()
        if (!panes) {
          console.error(`No panes available for marker ${this.markerId}`)
          return
        }

        // Use overlayMouseTarget for all markers to ensure visibility
        const targetPane = panes.overlayMouseTarget
        targetPane.appendChild(this.containerDiv)
      }

      // Called when the overlay's position should be drawn
      draw() {
        // Transform the position to pixel coordinates
        const projection = this.getProjection()
        if (!projection) {
          console.error(`No projection available for marker ${this.markerId}`)
          return
        }

        const point = projection.fromLatLngToDivPixel(this.position)
        if (point) {
          // Adjust positioning to center the marker (44px width / 2 = 22px)
          this.containerDiv.style.left = point.x - 22 + "px" // Center horizontally (44px / 2)
          this.containerDiv.style.top = point.y - 22 + "px" // Center vertically (44px / 2)

          // Make sure the marker is visible
          this.containerDiv.style.display = "block"
        } else {
          console.error(`Could not get pixel coordinates for marker ${this.markerId}`)
        }
      }

      // Called when the overlay is removed from the map
      onRemove() {
        if (this.containerDiv.parentElement) {
          this.containerDiv.parentElement.removeChild(this.containerDiv)
        }
      }

      // Update the marker's selected state
      setSelected(isSelected: boolean) {
        this.isSelected = isSelected
        this.updateSelection()
      }

      // Update only the selection state without recreating HTML
      private updateSelection() {
        const markerElement = this.containerDiv.querySelector('.btc-marker') as HTMLElement
        const badgeElement = this.containerDiv.querySelector('.btc-badge') as HTMLElement
        
        if (markerElement && badgeElement) {
          const markerScale = this.isSelected ? "1.1" : "1"
          const badgeOpacity = this.isSelected ? "1" : "0.95"
          
          markerElement.style.transform = `scale(${markerScale})`
          badgeElement.style.opacity = badgeOpacity
        }
      }

      // Format sats for display
      private formatSatsForPin(sats: number): string {
        if (sats === 0) return "0"
        if (sats < 1000) return sats.toString()

        const inK = sats / 1000
        if (inK === Math.floor(inK)) {
          return `${Math.floor(inK)}k`
        }
        return `${inK.toFixed(1)}k`.replace(".0k", "k")
      }

      // Update the marker's content based on selection state
      private updateContent() {
        const rewardText = this.formatSatsForPin(this.post.reward)
        const markerScale = this.isSelected ? "1.1" : "1"
        const badgeOpacity = this.isSelected ? "1" : "0.95"
        
        // Only apply animation if this is the first time creating the marker
        // Uses global CSS keyframes defined in globals.css
        const animationStyle = this.hasAnimated ? "" : `animation: markerDropIn 0.8s cubic-bezier(0.68, -0.55, 0.265, 1.55) ${this.animationDelay}ms both;`

        this.containerDiv.innerHTML = `
<div class="marker-wrapper" style="
  position: relative;
  width: 44px;
  height: 44px;
  transition: transform 0.2s ease;
  transform: scale(${markerScale});
  ${animationStyle}
">
  <div class="btc-marker" style="
    position: relative;
    width: 100%;
    height: 100%;
    border-radius: 50%;
    background: #FED56B;
    border: 1px solid #C5792D;
    box-shadow: 0 0 0 1px #F4C14F;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
  ">
    <img src="/images/bitcoin-logo.png" alt="Bitcoin" style="
      width: 38px;
      height: 38px;
      filter: drop-shadow(0px -1px 1px rgba(255, 255, 255, 0.4));
      position: relative;
      overflow: hidden;
    ">
    <div class="shine-effect" style="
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
      animation: markerShine 2.5s infinite ease-in-out;
      z-index: 2;
      pointer-events: none;
    "></div>
  </div>
  <div class="btc-badge" style="
    position: absolute;
    bottom: -12px;
    left: 50%;
    transform: translateX(-50%);
    background: white;
    color: black;
    padding: 2px 8px;
    font-size: 12px;
    font-weight: bold;
    border-radius: 16px;
    border: 1px solid #C5792D;
    box-shadow: 0 2px 3px rgba(0, 0, 0, 0.1);
    opacity: ${badgeOpacity};
    transition: opacity 0.2s ease;
    font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
    min-width: 28px;
    text-align: center;
    z-index: 3;
  ">${rewardText}</div>
</div>
`
        // Mark that this marker has been animated
        this.hasAnimated = true
      }
    }
  }

  // Preload Bitcoin logo image to prevent staggered marker rendering
  const preloadBitcoinLogo = (): Promise<void> => {
    return new Promise((resolve) => {
      // Already loaded, resolve immediately
      if (bitcoinLogoLoadedRef.current) {
        resolve()
        return
      }
      
      const img = new Image()
      img.onload = () => {
        bitcoinLogoLoadedRef.current = true
        resolve()
      }
      img.onerror = () => {
        // Still resolve even on error - we'll just have broken images
        console.warn('Failed to preload Bitcoin logo')
        bitcoinLogoLoadedRef.current = true
        resolve()
      }
      img.src = '/images/bitcoin-logo.png'
    })
  }

  // Load Google Maps with better error handling
  const loadGoogleMapsLocal = async () => {
    // Abort if component unmounted
    if (isUnmountedRef.current) return
    
    // Start preloading Bitcoin logo in parallel with Google Maps loading
    const logoPreloadPromise = preloadBitcoinLogo()
    
    try {
      // Load Google Maps using centralized loader
      await loadGoogleMaps()

      if (isUnmountedRef.current) return
      // Wait for Bitcoin logo to be preloaded before initializing map
      await logoPreloadPromise
      PostMarkerClassRef.current = createPostMarkerClass()
      initializeMap()
    } catch (error) {
      if (isUnmountedRef.current) return
      console.error("Error loading Google Maps:", error)
      setLocationError(`Failed to load map: ${error instanceof Error ? error.message : "Unknown error"}`)
      setIsLoading(false)
    }
  }

  // Initialize the map
  const initializeMap = () => {
    // Abort if component unmounted
    if (isUnmountedRef.current) return

    if (!window.google || !window.google.maps) {
      console.error("Google Maps is not available")
      if (!isUnmountedRef.current) setLocationError("Map library not loaded properly")
      if (!isUnmountedRef.current) setIsLoading(false)
      return
    }

    if (!mapRef.current) {
      console.error("Map container ref is not available")
      if (!isUnmountedRef.current) setLocationError("Map container not ready")
      if (!isUnmountedRef.current) setIsLoading(false)
      return
    }

    if (mapInstance) {
      return
    }

    try {

      // Determine center location
      let defaultCenter = { lat: 37.7749, lng: -122.4194 } // Default fallback

      // If we have a centerPost, use its location
      if (centerPost && centerPost.latitude && centerPost.longitude) {
        defaultCenter = { lat: Number(centerPost.latitude), lng: Number(centerPost.longitude) }
      } else if (center) {
        defaultCenter = center
      } else if (postsWithLocation.length > 0) {
        // Otherwise use first post with location
        const firstPost = postsWithLocation[0]
        defaultCenter = { lat: Number(firstPost.latitude), lng: Number(firstPost.longitude) }
      }

      const reusable = !isModal ? persistentMap : null
      const reused = !!reusable
      let map: google.maps.Map
      if (reusable) {
        mapRef.current.appendChild(reusable.el)
        attachedMapElRef.current = reusable.el
        map = reusable.map
      } else {
      const mapEl = document.createElement("div")
      mapEl.style.width = "100%"
      mapEl.style.height = "100%"
      mapRef.current.appendChild(mapEl)
      attachedMapElRef.current = mapEl
      // Create map instance with all controls disabled
      map = new window.google.maps.Map(mapEl, {
        backgroundColor: MAP_CANVAS_LIGHT,
        center: defaultCenter,
        zoom: 3,
        minZoom: 3,
        mapTypeId: window.google.maps.MapTypeId.ROADMAP,
        disableDefaultUI: true,
        zoomControl: false,
        mapTypeControl: false,
        scaleControl: false,
        streetViewControl: false,
        rotateControl: false,
        fullscreenControl: false,
        gestureHandling: "greedy",
        clickableIcons: false,
        keyboardShortcuts: false,
        restriction: {
          latLngBounds: {
            north: 85,
            south: -85,
            east: 180,
            west: -180,
          },
          strictBounds: true,
        },
      })
        if (!isModal) {
          const entry: PersistentMap = { map, el: mapEl, tilesLoaded: false, centeredKey: null }
          persistentMap = entry
          window.google.maps.event.addListenerOnce(map, "tilesloaded", () => {
            entry.tilesLoaded = true
          })
        }
      }

      setMapInstance(map)
      setMapInitialized(true)

      // Places powers the search box only; if it isn't ready, the map still works
      const places = (window as any).google.maps.places
      if (places?.AutocompleteService) {
        setAutocompleteService(new places.AutocompleteService())
        setPlacesService(new places.PlacesService(map))
      } else {
        console.warn("Google Maps Places library not loaded; map search disabled")
      }

      if (reusable?.tilesLoaded) {
        // Tiles are already on screen: show the map immediately. Post markers
        // are (re)added by the effect that watches mapLoaded + posts.
        addUserLocationMarker(map)
        setInstantReveal(true)
        setMapLoaded(true)
      } else {
      // Set mapLoaded to true when map tiles are ready, then add markers
      // This ensures markers appear AFTER the map is visible (prevents circle-before-map issue)
      mapListenersRef.current.push(window.google.maps.event.addListenerOnce(map, 'tilesloaded', () => {
        if (isUnmountedRef.current) return
        // Add post markers only after tiles are loaded
        addPostMarkers(map)
        
        // Add user location marker with pulsing dot
        addUserLocationMarker(map)
        
        setTimeout(() => {
          if (!isUnmountedRef.current) setMapLoaded(true)
        }, 100) // Small delay to ensure map is visually rendered
      }))
      }

      // Add click listener to map to deselect markers (only if not in modal)
      if (!isModal) {
        mapListenersRef.current.push(map.addListener("click", () => {
          setSelectedPost(null)
          setShowResults(false)
        }))
      }

      // A reused map keeps the viewport the user left it at.
      if (reused) {
        setIsLoading(false)
        return
      }

      // If bounds are provided, fit the map to those bounds
      if (bounds) {
        map.fitBounds(bounds)
      } else if (centerPost) {
        // If centering on a specific post, use higher zoom
        map.setZoom(15)
      }

      // In the initializeMap function, after creating the map instance but before adding markers,
      // add this code to handle user location:

      // Handle user location if provided (either from prop or internally fetched)
      if (effectiveUserLocation) {

        // Set the map center to user location
        const userLatLng = {
          lat: effectiveUserLocation.latitude,
          lng: effectiveUserLocation.longitude,
        }
        map.setCenter(userLatLng)

        // If city bounds are provided, use them for smart zooming
        if (cityBounds) {
          const bounds: any = new (window as any).google.maps.LatLngBounds(
            { lat: cityBounds.south, lng: cityBounds.west },
            { lat: cityBounds.north, lng: cityBounds.east },
          )
          map.fitBounds(bounds)
        } else {
          map.setZoom(12) // City level zoom fallback
        }

        // Set city name in search bar if available
        if (cityName) {
          setSearchQuery(cityName)
        }
      }

      // Markers are now added in the tilesloaded event handler above
      // to ensure the map is visible before markers appear
      
      setIsLoading(false)
    } catch (error) {
      console.error("Error initializing map:", error)
      setLocationError(`Failed to create map: ${error instanceof Error ? error.message : "Unknown error"}`)
      setIsLoading(false)
    }
  }

  // Create user location marker with pulsing dot
  const addUserLocationMarker = (map: google.maps.Map) => {
    if (!effectiveUserLocation || !map || !window.google) {
      return
    }

    // Remove existing user location marker and its pulsing overlay
    if (userLocationMarkerRef.current) {
      userLocationMarkerRef.current.setMap(null)
    }
    if (userPulseOverlayRef.current) {
      userPulseOverlayRef.current.setMap(null)
      userPulseOverlayRef.current = null
    }

    // Create custom pulsing dot icon
    const pulsingDotIcon = {
      path: window.google.maps.SymbolPath.CIRCLE,
      scale: 8,
      fillColor: '#4285F4',
      fillOpacity: 1,
      strokeColor: '#ffffff',
      strokeWeight: 2,
      strokeOpacity: 1,
    }

    // Create the user location marker
    const userMarker = new window.google.maps.Marker({
      position: { lat: effectiveUserLocation.latitude, lng: effectiveUserLocation.longitude },
      map: map,
      icon: pulsingDotIcon,
      title: 'Your Location',
      zIndex: 1000, // Ensure it appears above other markers
    })

    // Add pulsing animation using CSS
    const markerElement = userMarker.getIcon()
    
    // Create a custom overlay for the pulsing effect
    class PulsingDot extends window.google.maps.OverlayView {
      private position: google.maps.LatLng
      private div: HTMLElement | null = null

      constructor(position: google.maps.LatLng) {
        super()
        this.position = position
      }

      onAdd() {
        const div = document.createElement('div')
        div.style.cssText = `
          position: absolute;
          width: 20px;
          height: 20px;
          border-radius: 50%;
          background-color: #4285F4;
          border: 3px solid white;
          box-shadow: 0 0 0 0 rgba(66, 133, 244, 0.7);
          animation: map-location-pulse 2s infinite;
          transform: translate(-50%, -50%);
          z-index: 1000;
        `
        
        // Add CSS animation if not already added
        if (!document.getElementById('map-location-pulse-animation')) {
          const style = document.createElement('style')
          style.id = 'map-location-pulse-animation'
          style.textContent = `
            @keyframes map-location-pulse {
              0% {
                box-shadow: 0 0 0 0 rgba(66, 133, 244, 0.7);
              }
              70% {
                box-shadow: 0 0 0 10px rgba(66, 133, 244, 0);
              }
              100% {
                box-shadow: 0 0 0 0 rgba(66, 133, 244, 0);
              }
            }
          `
          document.head.appendChild(style)
        }

        this.div = div
        const panes = this.getPanes()
        if (panes) {
          panes.overlayMouseTarget.appendChild(div)
        }
      }

      draw() {
        if (this.div) {
          const overlayProjection = this.getProjection()
          const position = overlayProjection.fromLatLngToDivPixel(this.position)
          if (position) {
            this.div.style.left = position.x + 'px'
            this.div.style.top = position.y + 'px'
          }
        }
      }

      onRemove() {
        if (this.div && this.div.parentNode) {
          this.div.parentNode.removeChild(this.div)
          this.div = null
        }
      }
    }

    // Create and add the pulsing dot overlay
    const pulsingDot = new PulsingDot(
      new window.google.maps.LatLng(effectiveUserLocation.latitude, effectiveUserLocation.longitude)
    )
    pulsingDot.setMap(map)
    userPulseOverlayRef.current = pulsingDot

    userLocationMarkerRef.current = userMarker

  }

  // Add markers for posts with location data
  // Uses viewport-based prioritization: markers in view appear first
  const addPostMarkers = (map: google.maps.Map) => {
    if (isUnmountedRef.current) return
    
    if (!map || !window.google) {
      console.error("Map or Google Maps not available for adding post markers")
      return
    }

    if (!PostMarkerClassRef.current) {
      console.error("PostMarker class not available - creating it now")
      PostMarkerClassRef.current = createPostMarkerClass()
      if (!PostMarkerClassRef.current) {
        console.error("Failed to create PostMarker class")
        return
      }
    }

    // Clear existing markers first, so a refresh that returns no posts (e.g.
    // every cached issue was fixed) doesn't leave stale markers on the
    // persistent map.
    Object.values(markersRef.current).forEach((marker) => {
      if (marker && typeof marker.setMap === "function") {
        marker.setMap(null)
      }
    })
    markersRef.current = {}

    if (postsWithLocation.length === 0) {
      return
    }

    // Determine if markers should be clickable (explicitly disabled for donation flow)
    const markersClickable = !disableMarkerClicks

    // Get current map bounds for viewport prioritization
    const bounds = map.getBounds()
    
    // Sort posts: those in current viewport come first
    const sortedPosts = [...postsWithLocation].sort((a, b) => {
      if (!bounds) return 0
      
      const aInView = bounds.contains({ lat: Number(a.latitude), lng: Number(a.longitude) })
      const bInView = bounds.contains({ lat: Number(b.latitude), lng: Number(b.longitude) })
      
      if (aInView && !bInView) return -1
      if (!aInView && bInView) return 1
      return 0
    })
    
    // Create markers in batches to prevent blocking the main thread
    const BATCH_SIZE = 10
    let currentIndex = 0
    
    const createMarkerBatch = () => {
      // Abort if component unmounted
      if (isUnmountedRef.current) return
      
      const endIndex = Math.min(currentIndex + BATCH_SIZE, sortedPosts.length)
      
      for (let i = currentIndex; i < endIndex; i++) {
        if (isUnmountedRef.current) return
        
        const post = sortedPosts[i]
        const isSelected = selectedPost && post.id === selectedPost.id
        
        // Calculate animation delay - posts in viewport get no delay, others get small staggered delays
        const isInViewport = bounds?.contains({ lat: Number(post.latitude), lng: Number(post.longitude) })
        const animationDelay = isInViewport ? 0 : Math.min(i - currentIndex, 10) // Cap delay at 10 * 100ms = 1s max

        try {
          const marker = new PostMarkerClassRef.current(
            post,
            map,
            isSelected,
            (clickedPost: Post) => {
              if (markersClickable && !isUnmountedRef.current) {
                setSelectedPost(clickedPost)
                Object.entries(markersRef.current).forEach(([id, marker]) => {
                  marker.setSelected(id === clickedPost.id)
                })
              }
            },
            markersClickable,
            animationDelay,
          )
          markersRef.current[post.id] = marker
        } catch (error) {
          console.error(`Error creating marker for post ${post.id}:`, error)
        }
      }
      
      currentIndex = endIndex
      
      // Schedule next batch if there are more markers
      if (currentIndex < sortedPosts.length && !isUnmountedRef.current) {
        requestAnimationFrame(createMarkerBatch)
      }
    }
    
    // Start creating markers
    createMarkerBatch()
  }

  // Handle search input
  const handleSearchInput = (query: string) => {
    setSearchQuery(query)

    if (!query.trim() || !autocompleteService) {
      setSearchResults([])
      setShowResults(false)
      return
    }

    autocompleteService.getPlacePredictions(
      {
        input: query,
        types: ["establishment", "geocode"],
      },
      (predictions, status) => {
        if (status === window.google.maps.places.PlacesServiceStatus.OK && predictions) {
          setSearchResults(predictions)
          setShowResults(true)
        } else {
          setSearchResults([])
          setShowResults(false)
        }
      },
    )
  }

  // Handle place selection
  const handlePlaceSelect = (placeId: string, description: string) => {
    if (!placesService) return

    placesService.getDetails({ placeId }, (place, status) => {
      if (status === window.google.maps.places.PlacesServiceStatus.OK && place?.geometry?.location) {
        const lat = place.geometry.location.lat()
        const lng = place.geometry.location.lng()
        
        // Store searched location for globe view
        setSearchedLocation({ lat, lng, zoom: 15 })
        
        // Update flat map if available
        if (mapInstance) {
          // Use smart zoom logic based on place geometry
          if (place.geometry.viewport) {
            // If the place has viewport bounds, use them to show the entire area
            mapInstance.fitBounds(place.geometry.viewport)
          } else {
            // Fall back to center and zoom for specific points
            mapInstance.setCenter(place.geometry.location)
            mapInstance.setZoom(15)
          }
        }

        setSearchQuery(description)
        setShowResults(false)
      }
    })
  }

  // Handle preview card click
  const handlePreviewCardClick = () => {
    if (selectedPost) {
      router.push(`/post/${selectedPost.id}`)
    }
  }

  // Handle preview card close
  const handlePreviewCardClose = (e: React.MouseEvent) => {
    e.stopPropagation() // Prevent card click
    setSelectedPost(null)
  }

  // Retry loading the map
  const retryMapLoad = () => {
    setIsLoading(true)
    setLocationError(null)
    setMapInitialized(false)
    setMapInstance(null)

    loadGoogleMapsLocal()
  }

  // Update marker styles when selectedPost changes
  useEffect(() => {
    if (mapInstance && mapInitialized && PostMarkerClassRef.current) {
      // Update marker selection states
      Object.entries(markersRef.current).forEach(([id, marker]) => {
        marker.setSelected(selectedPost && id === selectedPost.id)
      })
    }
  }, [selectedPost])

  // Clean up markers when component unmounts
  useEffect(() => {
    // Reset unmounted flag on mount
    isUnmountedRef.current = false
    
    return () => {
      // Signal that we're unmounting - this will abort any ongoing marker operations
      isUnmountedRef.current = true
      
      // Clean up all markers
      Object.values(markersRef.current).forEach((marker) => {
        if (marker && typeof marker.setMap === "function") {
          marker.setMap(null)
        }
      })
      markersRef.current = {}
      
      // Clean up user location marker and its pulsing overlay
      if (userLocationMarkerRef.current) {
        userLocationMarkerRef.current.setMap(null)
        userLocationMarkerRef.current = null
      }
      if (userPulseOverlayRef.current) {
        userPulseOverlayRef.current.setMap(null)
        userPulseOverlayRef.current = null
      }
      
      // Drop this mount's map listeners (the persistent map outlives us)
      mapListenersRef.current.forEach((listener) => listener?.remove())
      mapListenersRef.current = []

      // Detach the persistent map's DOM node; it is re-attached on the next visit
      if (!isModal && persistentMap && attachedMapElRef.current === persistentMap.el) {
        persistentMap.el.remove()
      }
      attachedMapElRef.current = null

      // Clear map instance reference
      if (googleMapRef.current) {
        googleMapRef.current = null
      }
    }
  }, [])


  // Set container classes based on whether it's in a modal or not
  // For non-modal (full-screen map page), use fixed positioning to extend behind status bar
  const containerClasses = isModal ? "h-full w-full relative" : "fixed inset-0"
  // No paddingBottom needed here since map div handles its own bottom offset

  // Add this useEffect to handle cityName updates
  useEffect(() => {
    if (cityName && cityName !== searchQuery && !userCleared) {
      setSearchQuery(cityName)
    }
  }, [cityName, userCleared])

  return (
    <div className={containerClasses}>
      {/* Search Bar with Gift Button - Hidden when hideSearchOverlay is true (desktop embedded mode) */}
      {/* For full-screen map, account for safe area inset at top */}
      {/* Search Bar - Centered */}
      {!hideSearchOverlay && (
      <div
        className={MAP_SEARCH_WRAPPER_CLASS}
        style={{ top: isModal ? '8px' : MAP_SEARCH_TOP }}
      >
        <div className="relative">
          <input
            type="text"
            placeholder="Search location..."
            value={searchQuery}
            onChange={(e) => handleSearchInput(e.target.value)}
            onFocus={() => searchResults.length > 0 && setShowResults(true)}
            className={`${MAP_SEARCH_INPUT_CLASS} focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-colors caret-gray-900 dark:caret-white`}
          />

          {/* Clear button */}
          {searchQuery && (
            <button
              onClick={() => {
                setSearchQuery("")
                setSearchResults([])
                setShowResults(false)
                setUserCleared(true)
              }}
              className={`absolute right-3 top-1/2 transform -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center transition-colors ${
                true  // Use dark mode classes
                  ? 'bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600'
                  : 'bg-gray-200 hover:bg-gray-300'
              }`}
            >
              <X className="w-3 h-3 text-gray-600 dark:text-gray-300" />
            </button>
          )}

          {/* Search Results Dropdown */}
          {showResults && searchResults.length > 0 && (
            <div className="absolute top-full mt-1 w-full rounded-lg shadow-lg max-h-60 overflow-y-auto z-10 bg-white dark:bg-gray-900/95 dark:backdrop-blur-sm border border-gray-200 dark:border-gray-700">
              {searchResults.map((result) => (
                <button
                  key={result.place_id}
                  onClick={() => handlePlaceSelect(result.place_id, result.description)}
                  className="w-full px-4 py-3 text-left text-sm last:border-b-0 hover:bg-gray-50 dark:hover:bg-gray-800 border-b border-gray-100 dark:border-gray-700"
                >
                  <div className="font-medium text-gray-900 dark:text-white">
                    {result.structured_formatting.main_text}
                  </div>
                  <div className="text-xs text-gray-500 dark:text-gray-400">
                    {result.structured_formatting.secondary_text}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      )}

      {locationError && (
        <div className="absolute top-4 left-4 z-50 bg-white/90 dark:bg-gray-800/90 p-3 rounded-lg shadow-md max-w-xs">
          <div className="flex items-start gap-2">
            <AlertCircle className="h-4 w-4 text-red-500 mt-0.5 flex-shrink-0" />
            <div>
              <p className="text-sm mb-2">{locationError}</p>
              <Button variant="outline" size="sm" onClick={retryMapLoad} className="w-full text-xs">
                <RefreshCw className="h-3 w-3 mr-1" /> Try Again
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Neutral canvas until the tiles are ready (no spinner, no text) */}
      {!mapLoaded && viewMode === "flat" && <MapCanvasPlaceholder className="z-0" />}

      {/* Flat Map View - Always render but hide when in globe mode to preserve Google Maps instance.
          Fades in once tiles have loaded; instant on revisits and with reduced motion. */}
      <div
        ref={mapRef}
        data-testid="map-canvas"
        aria-busy={!mapLoaded}
        className={`absolute inset-0 z-0 ${instantReveal ? "" : "transition-opacity duration-300 ease-out motion-reduce:transition-none"}`}
        style={{
          visibility: viewMode === "flat" ? "visible" : "hidden",
          opacity: mapLoaded ? 1 : 0,
        }}
      />

      {/* Airbnb-style Preview Card - Only show in flat mode if showPreviewCard is true and post is selected */}
      {viewMode === "flat" && selectedPost && showPreviewCard && (
        <div 
          className="absolute left-1/2 transform -translate-x-1/2 w-[36rem] max-w-[calc(100%-2rem)] z-50"
          style={{
            bottom: 'calc(env(safe-area-inset-bottom, 0px) + 100px)',
          }}
        >
          <div
            className="bg-white rounded-xl shadow-xl p-3 cursor-pointer hover:shadow-2xl transition-shadow relative"
            onClick={handlePreviewCardClick}
          >
            {/* Close button */}
            <button
              onClick={handlePreviewCardClose}
              className="absolute top-2 right-2 w-6 h-6 rounded-full bg-gray-100 hover:bg-gray-200 flex items-center justify-center transition-colors z-10"
            >
              <X className="w-3 h-3 text-gray-600" />
            </button>

            <div className="flex gap-3">
              <img
                src={selectedPost.imageUrl || selectedPost.image_url || (selectedPost.has_image === false ? '/icon-512x512.png' : '/placeholder.svg')}
                alt="Issue"
                className={`w-16 h-16 rounded-lg flex-shrink-0 ${selectedPost.has_image === false && !selectedPost.imageUrl && !selectedPost.image_url ? 'object-contain p-2 bg-white' : 'object-cover bg-gray-100'}`}
              />
              <div className="flex-1 min-w-0 pr-6">
                <p className="font-medium text-lg text-gray-900 line-clamp-2 mb-2">
                  {selectedPost.description || "No description available"}
                </p>
                <div className="flex items-center gap-4">
                  <div className="flex items-center gap-1">
                    <img src="/images/bitcoin-logo.png" alt="Bitcoin" className="w-4 h-4 object-contain" />
                    <span className="font-medium text-xs text-gray-700">{formatSatsValue(selectedPost.reward)}</span>
                  </div>
                  <div className="flex items-center gap-1 text-xs text-gray-500">
                    <Clock className="w-3 h-3" />
                    {formatPostDate(selectedPost)}
                  </div>
                  {selectedPost.expires_at && (
                    <div className="flex items-center gap-1 text-xs text-gray-500">
                      <Timer className="w-3 h-3" />
                      {formatExpiresIn(selectedPost.expires_at)}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3D Globe View - Only mounted when active to avoid continuous WebGL rendering */}
      {viewMode === "globe" && (
        <div className="absolute inset-0">
          <GlobeMapView
            posts={postsWithLocation}
            userLocation={userLocation ? { latitude: userLocation.latitude, longitude: userLocation.longitude } : null}
            showPreviewCard={showPreviewCard}
            searchedLocation={searchedLocation}
          />
        </div>
      )}

      {/* Floating New Issue Button - Hidden on mobile (bottom nav has its own + button), shown on desktop/modal */}
      <button
        onClick={onNewIssue || handleNewPost}
        className={`absolute right-6 z-20 flex items-center justify-center w-14 h-14 rounded-full bg-primary hover:bg-primary/90 transition-all duration-200 transform hover:scale-105 shadow-lg ${isModal ? '' : 'hidden lg:flex'}`}
        style={{ bottom: isModal ? 24 : BOTTOM_NAV_CLEARANCE }}
        aria-label="New Issue"
      >
        <Plus className="w-6 h-6 text-white stroke-[2.5]" />
      </button>

      {/* Lower Right Button Stack - Donate + View Mode Toggle
          On mobile (non-modal): sits just above bottom nav (no floating + button on mobile)
          On desktop (non-modal): sits above the floating + button
          On modal (desktop side panel): sits above the floating + button */}
      <div
        className={`${MAP_FAB_STACK_CLASS} ${isModal ? 'bottom-[100px]' : 'bottom-[100px] lg:bottom-[176px]'}`}
      >
        {/* Donate Button */}
        <button
          onClick={() => router.push('/donate')}
          className={`${MAP_FAB_CLASS} hover:bg-gray-100 dark:hover:bg-gray-800 active:scale-95 transition-all duration-200 hover:scale-105`}
          aria-label="Donate"
        >
          <Gift className="w-6 h-6 text-gray-500 dark:text-gray-400" />
        </button>

        {/* View Mode Toggle Button */}
        <button
          onClick={() => setViewMode(viewMode === "flat" ? "globe" : "flat")}
          className={`${MAP_FAB_CLASS} hover:bg-gray-100 dark:hover:bg-gray-800 active:scale-95 transition-all duration-200 hover:scale-105`}
          aria-label={viewMode === "flat" ? "Switch to 3D Globe" : "Switch to Flat Map"}
        >
          {viewMode === "flat" ? (
            <Earth className="w-6 h-6 text-gray-500 dark:text-gray-400" />
          ) : (
            <Map className="w-6 h-6 text-gray-500 dark:text-gray-400" />
          )}
        </button>
      </div>

      {/* Donation Modal */}
      <DonationModal
        open={isDonationModalOpen}
        onOpenChange={setIsDonationModalOpen}
        preSelectedLocation={searchQuery || null}
      />
    </div>
  )
}

// Memoize MapView to prevent unnecessary re-renders when props haven't changed
export const MapView = React.memo(MapViewComponent, (prevProps, nextProps) => {
  // Return true if props are equal (component should NOT re-render)
  // Return false if props changed (component SHOULD re-render)
  
  // Compare posts array by reference (already memoized in parent)
  if (prevProps.posts !== nextProps.posts) return false
  
  // Compare centerPost by ID
  if (prevProps.centerPost?.id !== nextProps.centerPost?.id) return false
  
  // Compare loading state
  if (prevProps.isLoading !== nextProps.isLoading) return false
  
  // Compare user location coordinates
  if (prevProps.userLocation?.lat !== nextProps.userLocation?.lat ||
      prevProps.userLocation?.lng !== nextProps.userLocation?.lng) return false
  
  // Compare center coordinates
  if (prevProps.center?.lat !== nextProps.center?.lat ||
      prevProps.center?.lng !== nextProps.center?.lng) return false
  
  // If all comparisons passed, props are equal - don't re-render
  return true
})
