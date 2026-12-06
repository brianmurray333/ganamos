"use client"

import { useEffect } from "react"
import { usePathname } from "next/navigation"
import { Loader2, User } from "lucide-react"
import { useAuth } from "@/components/auth-provider"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { isHeaderHidden } from "@/components/main-content"
import { cn } from "@/lib/utils"

/**
 * "Viewing as Annie · Switch back": shown on every page while a parent is
 * switched into a connected child's account, so it's always clear whose
 * account (and money) actions apply to.
 *
 * Layout: fixed to the top (below the desktop header on lg). While shown it
 * sets `data-viewing-as` on <html>, which turns on --viewing-as-h (its full
 * height, iOS safe area included; see globals.css). MainContent pads by it
 * instead of the safe area, and full-bleed pages offset their top chrome
 * by it.
 */
export function ViewingAsBanner() {
  const pathname = usePathname() || ""
  const { isConnectedAccount, profile, switchingAccount, switchingToUserId, user, resetToMainAccount } = useAuth()

  const visible = isConnectedAccount && !!profile && !pathname.startsWith("/auth")

  useEffect(() => {
    const root = document.documentElement
    if (visible) root.setAttribute("data-viewing-as", "")
    else root.removeAttribute("data-viewing-as")
    return () => root.removeAttribute("data-viewing-as")
  }, [visible])

  if (!visible || !profile) return null

  const name = profile.name || profile.username || "this account"
  const switchingBack = switchingAccount && switchingToUserId === user?.id

  return (
    <div
      role="region"
      aria-label={`Viewing as ${name}`}
      className={cn(
        "fixed inset-x-0 top-0 z-[45] pt-[env(safe-area-inset-top)]",
        "border-b border-purple-200 bg-purple-50/95 text-purple-950 backdrop-blur-md",
        "dark:border-purple-800/50 dark:bg-purple-950/60 dark:text-purple-50",
        // Below the fixed desktop header where it's shown
        !isHeaderHidden(pathname) && "lg:top-16"
      )}
    >
      <div className="mx-auto flex h-[calc(2.25rem-1px)] max-w-md items-center gap-phi-2 px-4 lg:max-w-[1800px] lg:px-6">
        <Avatar className="h-6 w-6 ring-1 ring-purple-300/70 dark:ring-purple-400/40">
          <AvatarImage src={profile.avatar_url ?? undefined} alt="" />
          <AvatarFallback className="bg-gradient-to-br from-purple-400 to-blue-500 text-white">
            <User className="h-3.5 w-3.5" />
          </AvatarFallback>
        </Avatar>
        <p className="min-w-0 flex-1 truncate text-phi-sm">
          <span className="text-purple-700/80 dark:text-purple-200/75">Viewing as </span>
          <span className="font-semibold">{name}</span>
        </p>
        <button
          type="button"
          onClick={() => resetToMainAccount()}
          disabled={switchingAccount}
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors",
            "bg-purple-600 text-white hover:bg-purple-700 active:opacity-80",
            "dark:bg-purple-500/25 dark:text-purple-50 dark:hover:bg-purple-500/35",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 focus-visible:ring-offset-0",
            "disabled:pointer-events-none disabled:opacity-60"
          )}
        >
          {switchingBack && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
          Switch back
        </button>
      </div>
    </div>
  )
}
