import { type ClassValue, clsx } from "clsx"
import { twMerge } from "tailwind-merge"
import { formatDistanceToNow } from "date-fns"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatSatsValue(sats: number): string {
  if (sats >= 1000000) {
    const millions = sats / 1000000
    return millions % 1 === 0 ? `${millions}M sats` : `${millions.toFixed(1)}M sats`
  } else if (sats >= 100000) {
    // For 100k and above, round down to nearest thousand (no decimal)
    const thousands = Math.floor(sats / 1000)
    return `${thousands}k sats`
  } else if (sats >= 1000) {
    const thousands = sats / 1000
    return thousands % 1 === 0 ? `${thousands}k sats` : `${thousands.toFixed(1)}k sats`
  } else {
    return `${sats} sats`
  }
}

export function formatTimeAgo(date: Date): string {
  const now = new Date()
  const diffSeconds = Math.floor((now.getTime() - date.getTime()) / 1000)
  if (diffSeconds < 60) {
    return "1 min ago"
  }
  const formatted = formatDistanceToNow(date, { addSuffix: true })
  return formatted
    .replace(/about /g, "") // Remove "about"
    .replace(/ hours?/g, " hrs") // Replace "hour" or "hours" with "hrs"
    .replace(/ minutes?/g, " mins") // Replace "minute" or "minutes" with "mins"
}

/** Compact time ago for lists: "now", "5m ago", "3h ago", "2d ago", "3w ago", "4mo ago", "1y ago" */
export function formatShortAgo(date: Date, now: Date = new Date()): string {
  const s = Math.floor((now.getTime() - date.getTime()) / 1000)
  if (!Number.isFinite(s) || s < 60) return "now"
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`
  if (s < 30 * 86400) return `${Math.floor(s / (7 * 86400))}w ago`
  if (s < 365 * 86400) return `${Math.floor(s / (30 * 86400))}mo ago`
  return `${Math.floor(s / (365 * 86400))}y ago`
}

/**
 * Convert satoshis to USD string value
 * @param sats - Amount in satoshis
 * @param bitcoinPrice - Current Bitcoin price in USD (or null if unavailable)
 * @returns USD value formatted to 2 decimal places, or null if price unavailable or invalid inputs
 */
export function convertSatsToUSD(sats: number, bitcoinPrice: number | null): string | null {
  // Validate inputs
  if (bitcoinPrice === null || bitcoinPrice === undefined) {
    return null
  }
  
  if (!Number.isFinite(sats) || !Number.isFinite(bitcoinPrice)) {
    return null
  }
  
  if (sats < 0 || bitcoinPrice < 0) {
    return null
  }
  
  // Convert satoshis to BTC (1 BTC = 100,000,000 sats)
  const btcAmount = sats / 100000000
  
  // Calculate USD value
  const usdValue = btcAmount * bitcoinPrice
  
  // Return formatted to 2 decimal places
  return usdValue.toFixed(2)
}
