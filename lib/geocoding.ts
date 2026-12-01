export interface LocationData {
  name: string
  latitude: number
  longitude: number
  // Add standardized components
  locality?: string
  admin_area_1?: string
  admin_area_2?: string
  country?: string
  country_code?: string
}

export interface StandardizedLocation {
  locality?: string // City
  admin_area_1?: string // State/Province/Prefecture
  admin_area_2?: string // County/District
  country?: string
  country_code?: string
}

export interface TravelTimes {
  walking: string | null
  driving: string | null
}

// Location permission state management
export interface LocationPermissionState {
  status: 'granted' | 'denied' | 'prompt' | 'unknown'
  lastChecked: number
  cachedLocation?: LocationData
}

const LOCATION_PERMISSION_KEY = 'ganamos_location_permission'
const CACHED_LOCATION_KEY = 'ganamos_cached_location'
const PERMISSION_CACHE_DURATION = 6 * 30 * 24 * 60 * 60 * 1000 // ~6 months - how long we trust the user's "granted" permission state
const LOCATION_FRESH_DURATION = 4 * 60 * 60 * 1000 // 4 hours - preferCached callers skip GPS lookup if coordinates are this recent

// In-memory cache for geocoding results to prevent duplicate API calls
const geocodingCache = new Map<string, {result: string, timestamp: number}>()
const geocodingPromises = new Map<string, Promise<string>>()
const GEOCODING_CACHE_DURATION = 60 * 60 * 1000 // 1 hour

// In-memory deduplication for concurrent getCurrentPosition calls
let pendingLocationPromise: Promise<LocationData | null> | null = null

// Get stored location permission state
export function getLocationPermissionState(): LocationPermissionState {
  if (typeof window === 'undefined') {
    return { status: 'unknown', lastChecked: 0 }
  }

  try {
    const stored = localStorage.getItem(LOCATION_PERMISSION_KEY)
    if (stored) {
      const state = JSON.parse(stored) as LocationPermissionState
      // Check if cache is still valid (2 weeks)
      if (Date.now() - state.lastChecked < PERMISSION_CACHE_DURATION) {
        return state
      }
    }
  } catch (error) {
    console.error('Error reading location permission state:', error)
  }

  return { status: 'unknown', lastChecked: 0 }
}

// Save location permission state
export function saveLocationPermissionState(state: LocationPermissionState): void {
  if (typeof window === 'undefined') return

  try {
    localStorage.setItem(LOCATION_PERMISSION_KEY, JSON.stringify({
      ...state,
      lastChecked: Date.now()
    }))
  } catch (error) {
    console.error('Error saving location permission state:', error)
  }
}

// Get cached location data
export function getCachedLocation(): LocationData | null {
  if (typeof window === 'undefined') return null

  try {
    const stored = localStorage.getItem(CACHED_LOCATION_KEY)
    if (stored) {
      const cached = JSON.parse(stored)
      // Check if cache is still valid (2 weeks)
      if (Date.now() - cached.timestamp < PERMISSION_CACHE_DURATION) {
        return cached.location
      }
    }
  } catch (error) {
    console.error('Error reading cached location:', error)
  }

  return null
}

// Check if cached location is fresh enough to return without calling the browser API
export function isCachedLocationFresh(): boolean {
  if (typeof window === 'undefined') return false

  try {
    const stored = localStorage.getItem(CACHED_LOCATION_KEY)
    if (stored) {
      const cached = JSON.parse(stored)
      return Date.now() - cached.timestamp < LOCATION_FRESH_DURATION
    }
  } catch (error) {
    // Silently fail
  }

  return false
}

// Save location data to cache
export function saveCachedLocation(location: LocationData): void {
  if (typeof window === 'undefined') return

  try {
    localStorage.setItem(CACHED_LOCATION_KEY, JSON.stringify({
      location,
      timestamp: Date.now()
    }))
  } catch (error) {
    console.error('Error saving cached location:', error)
  }
}

// Clear location permission and cached data (for settings/reset)
export function clearLocationData(): void {
  if (typeof window === 'undefined') return

  try {
    localStorage.removeItem(LOCATION_PERMISSION_KEY)
    localStorage.removeItem(CACHED_LOCATION_KEY)
    console.log('Location permission and cached data cleared')
  } catch (error) {
    console.error('Error clearing location data:', error)
  }
}

export async function reverseGeocode(latitude: number, longitude: number): Promise<string> {
  const cacheKey = `${latitude.toFixed(6)},${longitude.toFixed(6)}`
  
  // Check memory cache first
  const cached = geocodingCache.get(cacheKey)
  if (cached && Date.now() - cached.timestamp < GEOCODING_CACHE_DURATION) {
    console.log('Returning cached geocoding result for:', cacheKey)
    return cached.result
  }
  
  // Check if there's already a pending request for this location
  const pendingPromise = geocodingPromises.get(cacheKey)
  if (pendingPromise) {
    console.log('Returning pending geocoding promise for:', cacheKey)
    return pendingPromise
  }
  
  // Create new promise for this request
  const promise = (async () => {
    try {
      const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
      if (!apiKey) {
        throw new Error("Google Maps API key not found")
      }

      // Use centralized config for URL resolution (supports mock mode)
      const url =
        typeof window === 'undefined' && (await import('./env')).serverEnv?.googleMaps.useMock
          ? (await import('./env')).serverEnv!.googleMaps.getGeocodingUrl(latitude, longitude)
          : `https://maps.googleapis.com/maps/api/geocode/json?latlng=${latitude},${longitude}&key=${apiKey}`

      const response = await fetch(url)

      if (!response.ok) {
        throw new Error("Geocoding request failed")
      }

      const data = await response.json()

      let result = `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`

      if (data.status === "OK" && data.results && data.results.length > 0) {
        const firstResult = data.results[0]

        // Extract city and state from address_components
        let city = ""
        let state = ""

        for (const component of firstResult.address_components) {
          if (component.types.includes("locality")) {
            city = component.long_name
          } else if (component.types.includes("administrative_area_level_1")) {
            state = component.short_name
          }
        }

        if (city && state) {
          result = `${city}, ${state}`
        } else if (city) {
          result = city
        } else if (state) {
          result = state
        } else if (firstResult.formatted_address) {
          // Fallback to formatted_address if available
          const parts = firstResult.formatted_address.split(",")
          if (parts.length >= 2) {
            result = parts.slice(0, 2).join(",").trim()
          } else {
            result = firstResult.formatted_address
          }
        }
      }

      // Cache the result
      geocodingCache.set(cacheKey, { result, timestamp: Date.now() })
      return result
    } catch (error) {
      console.error("Reverse geocoding failed:", error)
      // Fallback to coordinates on error
      const fallback = `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`
      // Cache error fallback too (shorter duration implicitly via timestamp)
      geocodingCache.set(cacheKey, { result: fallback, timestamp: Date.now() })
      return fallback
    } finally {
      // Remove from pending promises
      geocodingPromises.delete(cacheKey)
    }
  })()
  
  // Store the pending promise
  geocodingPromises.set(cacheKey, promise)
  
  return promise
}

export async function getStandardizedLocation(
  latitude: number,
  longitude: number,
): Promise<StandardizedLocation | null> {
  try {
    const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
    if (!apiKey) {
      throw new Error("Google Maps API key not found")
    }

    // Use centralized config for URL resolution (supports mock mode)
    const url =
      typeof window === 'undefined' && (await import('./env')).serverEnv?.googleMaps.useMock
        ? (await import('./env')).serverEnv!.googleMaps.getGeocodingUrl(latitude, longitude)
        : `https://maps.googleapis.com/maps/api/geocode/json?latlng=${latitude},${longitude}&key=${apiKey}`

    const response = await fetch(url)

    if (!response.ok) {
      throw new Error("Geocoding request failed")
    }

    const data = await response.json()

    if (data.status === "OK" && data.results && data.results.length > 0) {
      const result = data.results[0]
      const location: StandardizedLocation = {}

      // Extract standardized components
      for (const component of result.address_components) {
        if (component.types.includes("locality")) {
          location.locality = component.long_name
        } else if (component.types.includes("administrative_area_level_1")) {
          location.admin_area_1 = component.long_name
        } else if (component.types.includes("administrative_area_level_2")) {
          location.admin_area_2 = component.long_name
        } else if (component.types.includes("country")) {
          location.country = component.long_name
          location.country_code = component.short_name
        }
      }

      return location
    }

    return null
  } catch (error) {
    console.error("Standardized geocoding failed:", error)
    return null
  }
}

/**
 * What the browser itself says about location access, without prompting.
 * 'unknown' where the Permissions API isn't available.
 */
export async function queryBrowserLocationPermission(): Promise<'granted' | 'prompt' | 'denied' | 'unknown'> {
  try {
    if (typeof navigator === 'undefined' || !navigator.permissions?.query) return 'unknown'
    const status = await navigator.permissions.query({ name: 'geolocation' as PermissionName })
    return status.state
  } catch {
    return 'unknown'
  }
}

export async function getCurrentLocationWithName(options?: { 
  forceRefresh?: boolean 
  useCache?: boolean 
  preferCached?: boolean // When true, returns cached location without calling browser API if cache is fresh (< 4 hours)
  /**
   * Never show the browser's permission prompt: use the live position only
   * if the browser already grants it, otherwise the saved location (kept up to ~6 months;
   * older is too stale for travel times)
   * or null. For background extras like travel times on job cards. iOS
   * home-screen apps don't reliably keep the permission between launches, so
   * asking from the feed meant a prompt on most launches.
   */
  noPrompt?: boolean
}): Promise<LocationData | null> {
  const { forceRefresh = false, useCache = true, preferCached = false, noPrompt = false } = options || {}

  if (noPrompt && !forceRefresh) {
    const browserState = await queryBrowserLocationPermission()
    if (browserState !== 'granted') {
      return getCachedLocation()
    }
  }

  // Check permission state first
  const permissionState = getLocationPermissionState()
  
  // If user previously denied permission, don't ask again
  if (permissionState.status === 'denied' && !forceRefresh) {
    // If denied but we have cached location, return it as fallback
    if (useCache) {
      const cachedLocation = getCachedLocation()
      if (cachedLocation) {
        console.log('📍 Permission denied, using cached location data')
        return cachedLocation
      }
    }
    const error: GeolocationPositionError = {
      code: 1, // PERMISSION_DENIED
      message: "Location permission was previously denied.",
      PERMISSION_DENIED: 1,
      POSITION_UNAVAILABLE: 2,
      TIMEOUT: 3,
    }
    throw error
  }

  // When preferCached is true, return cached location if it's fresh enough (< 1 hour old).
  // This avoids calling getCurrentPosition entirely, preventing the browser permission prompt.
  // Used by non-critical flows like PostCard travel times, dashboard map, donate page.
  // The post flow should NOT use this — it needs real-time location precision.
  if (preferCached && !forceRefresh && permissionState.status === 'granted') {
    const cachedLocation = getCachedLocation()
    if (cachedLocation && isCachedLocationFresh()) {
      console.log('📍 Returning fresh cached location (< 1 hour old), skipping browser API call')
      return cachedLocation
    }
  }

  // Deduplication: if there's already a pending location request, share it
  // This prevents multiple components (e.g. PostCard) from triggering simultaneous prompts
  if (pendingLocationPromise && !forceRefresh) {
    console.log('📍 Sharing existing pending location request')
    return pendingLocationPromise
  }

  // Get cached location for fallback (if permission granted and fresh fetch fails)
  const cachedLocationForFallback = useCache ? getCachedLocation() : null

  const locationPromise = new Promise<LocationData | null>((resolve, reject) => {
    if (!navigator.geolocation) {
      const error: GeolocationPositionError = {
        code: 0, // Custom code for "not supported"
        message: "Geolocation is not supported by your browser.",
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
      }
      // Save denied state
      saveLocationPermissionState({ status: 'denied', lastChecked: Date.now() })
      reject(error)
      return
    }

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const { latitude, longitude } = position.coords
        try {
          const name = await reverseGeocode(latitude, longitude)
          const standardized = await getStandardizedLocation(latitude, longitude)

          const locationData: LocationData = {
            name,
            latitude,
            longitude,
            ...standardized,
          }

          // Save successful permission state and cache location
          saveLocationPermissionState({ status: 'granted', lastChecked: Date.now() })
          saveCachedLocation(locationData)

          resolve(locationData)
        } catch (error) {
          console.error("Error getting location name:", error)
          // Resolve with coordinates if reverse geocoding fails
          const locationData: LocationData = {
            name: `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`,
            latitude,
            longitude,
          }
          
          // Still save permission state and cache even with geocoding failure
          saveLocationPermissionState({ status: 'granted', lastChecked: Date.now() })
          saveCachedLocation(locationData)
          
          resolve(locationData)
        }
      },
      (error) => {
        console.error("Geolocation error in getCurrentLocationWithName:", error.code, error.message)
        
        // Save permission state based on error type
        if (error.code === 1) { // PERMISSION_DENIED
          saveLocationPermissionState({ status: 'denied', lastChecked: Date.now() })
        } else {
          // For other errors (timeout, unavailable, etc.), try cached location as fallback
          // if permission was previously granted
          if (permissionState.status === 'granted' && cachedLocationForFallback) {
            console.log('📍 Fresh location failed, using cached location as fallback')
            resolve(cachedLocationForFallback)
            return
          }
          // For other errors, don't change permission state
          console.log('📍 Geolocation failed but not due to permission denial')
        }
        
        reject(error)
      },
      {
        enableHighAccuracy: true,
        timeout: forceRefresh ? 15000 : 10000,
        maximumAge: forceRefresh ? 0 : 300000,
      },
    )
  })

  // Store the pending promise for deduplication, clear it when done
  // Use .then(onResolve, onReject) instead of .finally() to avoid creating
  // an unhandled rejection when the location promise rejects
  if (!forceRefresh) {
    pendingLocationPromise = locationPromise
    locationPromise.then(
      () => { pendingLocationPromise = null },
      () => { pendingLocationPromise = null }
    )
  }

  return locationPromise
}

export async function getTravelTimes(
  originLat: number,
  originLng: number,
  destinationLat: number,
  destinationLng: number
): Promise<TravelTimes> {
  try {
    // Call the Next.js API route instead of Google directly
    const origin = `${originLat},${originLng}`
    const destination = `${destinationLat},${destinationLng}`
    const res = await fetch(`/api/travel-times?origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}`)
    if (!res.ok) throw new Error("Failed to fetch travel times from API route")
    const data = await res.json()
    return { walking: data.walking, driving: data.driving }
  } catch (error) {
    console.error("Error getting travel times:", error)
    return { walking: null, driving: null }
  }
}

/* ------------------------------------------------------------------ */
/* Place-level labels (new post flow)                                 */
/* ------------------------------------------------------------------ */

// Place types that make a poor "where is this issue" label on their own.
const NON_PLACE_TYPES = new Set([
  "locality",
  "political",
  "sublocality",
  "sublocality_level_1",
  "neighborhood",
  "administrative_area_level_1",
  "administrative_area_level_2",
  "country",
  "postal_code",
  "route",
  "plus_code",
])

const PLACE_RADIUS_METERS = 75

function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number) {
  const R = 6371000
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}

/** Nearest named place (park, business, landmark...) within PLACE_RADIUS_METERS, via Maps JS Places. */
async function nearestNamedPlace(latitude: number, longitude: number): Promise<string | null> {
  if (typeof window === "undefined") return null
  try {
    const { loadGoogleMaps } = await import("./google-maps-loader")
    await loadGoogleMaps()
    const places = window.google?.maps?.places
    if (!places) return null

    const service = new places.PlacesService(document.createElement("div"))
    const results: google.maps.places.PlaceResult[] = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve([]), 4000)
      service.nearbySearch(
        { location: { lat: latitude, lng: longitude }, radius: PLACE_RADIUS_METERS },
        (res: google.maps.places.PlaceResult[] | null, status: google.maps.places.PlacesServiceStatus) => {
          clearTimeout(timer)
          resolve(status === places.PlacesServiceStatus.OK && res ? res : [])
        }
      )
    })

    let best: { name: string; d: number } | null = null
    for (const r of results) {
      const loc = r.geometry?.location
      if (!r.name || !loc) continue
      const types = r.types ?? []
      if (types.length > 0 && types.every((t) => NON_PLACE_TYPES.has(t))) continue
      const d = distanceMeters(latitude, longitude, loc.lat(), loc.lng())
      if (d <= PLACE_RADIUS_METERS && (!best || d < best.d)) best = { name: r.name, d }
    }
    return best?.name ?? null
  } catch (error) {
    console.warn("Nearby place lookup failed:", error)
    return null
  }
}

/** Street-level label ("123 Main St") from the Geocoding API, or null. */
async function streetLabel(latitude: number, longitude: number): Promise<string | null> {
  try {
    const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
    if (!apiKey) return null
    const res = await fetch(
      `https://maps.googleapis.com/maps/api/geocode/json?latlng=${latitude},${longitude}&result_type=street_address|premise|route&key=${apiKey}`
    )
    if (!res.ok) return null
    const data = await res.json()
    const result = data.status === "OK" ? data.results?.[0] : null
    if (!result) return null
    let number = ""
    let route = ""
    for (const c of result.address_components ?? []) {
      if (c.types.includes("street_number")) number = c.short_name
      else if (c.types.includes("route")) route = c.short_name
    }
    if (!route) return null
    return number ? `${number} ${route}` : route
  } catch {
    return null
  }
}

/**
 * Precise, human-readable label for where an issue is, e.g.
 * "Dolores Park, San Francisco, CA" or "123 Main St, Austin, TX".
 * Falls back to the city-level reverseGeocode() label.
 *
 * The leading segment is the most specific part (post cards show only that),
 * followed by the city for context.
 */
export async function getPlaceLabel(latitude: number, longitude: number): Promise<string> {
  const [place, cityLabel] = await Promise.all([
    nearestNamedPlace(latitude, longitude),
    reverseGeocode(latitude, longitude),
  ])
  const specific = place ?? (await streetLabel(latitude, longitude))
  if (!specific) return cityLabel
  // Don't append a coordinate fallback or repeat the city.
  const isCoords = /^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(cityLabel)
  if (isCoords || cityLabel.startsWith(specific)) return specific
  return `${specific}, ${cityLabel}`
}
