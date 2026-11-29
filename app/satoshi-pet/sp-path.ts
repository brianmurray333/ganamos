"use client"

import { useEffect, useState } from "react"

/**
 * Links between Satoshi Pet pages. On satoshipet.com the middleware serves
 * /satoshi-pet/* at the root ("/", "/leaderboard"); on any other host (the
 * Ganamos domain, Vercel previews) the pages live under /satoshi-pet.
 * Renders the satoshipet.com form first, then corrects itself on other hosts.
 */
export function useSpPath(path: "/" | "/leaderboard"): string {
  const [prefixed, setPrefixed] = useState(false)
  useEffect(() => {
    setPrefixed(window.location.pathname.startsWith("/satoshi-pet"))
  }, [])
  if (!prefixed) return path
  return path === "/" ? "/satoshi-pet" : `/satoshi-pet${path}`
}
