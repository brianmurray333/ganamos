"use client"

import { usePathname } from "next/navigation"
import { cn } from "@/lib/utils"

const HEADERLESS_ROUTES = ["/auth", "/post/new", "/wallet/withdraw", "/wallet/deposit", "/pet-settings", "/satoshi-pet"]

export function isHeaderHidden(pathname: string) {
  return HEADERLESS_ROUTES.some(
    (route) => pathname === route || pathname.startsWith(route + "/")
  )
}

export function MainContent({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const showHeaderPadding = !isHeaderHidden(pathname)

  return (
    <main
      data-app-main=""
      className={cn(
        // Clear the iOS safe area, or the "Viewing as" banner when it's shown
        // (its height already includes the safe area: don't add both)
        "min-h-[calc(100vh-4rem)] mx-auto bg-background pt-[var(--app-top-inset)]",
        showHeaderPadding && "lg:pt-[calc(4rem+var(--viewing-as-h))]"
      )}
    >
      {children}
    </main>
  )
}
