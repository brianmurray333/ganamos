"use client"

import { useEffect, useState } from "react"
import { useRouter, usePathname } from "next/navigation"
import { createBrowserSupabaseClient } from "@/lib/supabase"
import Link from "next/link"
import { 
  LayoutDashboard, 
  Package, 
  Server, 
  Users, 
  FileText, 
  CreditCard,
  Activity,
  GitPullRequest,
  LogOut,
  Menu,
  ArrowLeft,
  X,
  Wallet,
  UserPlus,
  Loader2,
  Gift
} from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { getSystemSettings, toggleWithdrawals, toggleSignups } from "@/app/actions/admin-actions"
import { toast } from "@/components/ui/toast"
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || process.env.NEXT_PUBLIC_ADMIN_EMAIL

const navItems = [
  { href: "/admin", label: "Dashboard", icon: LayoutDashboard },
  { href: "/admin/orders", label: "Pet Orders", icon: Package },
  { href: "/admin/referrals", label: "Referrals", icon: Gift },
  { href: "/admin/node", label: "Node Health", icon: Server },
  { href: "/admin/audit", label: "Balance Audit", icon: Activity },
  { href: "/admin/users", label: "Users", icon: Users },
  { href: "/admin/posts", label: "Posts", icon: FileText },
  { href: "/admin/transactions", label: "Transactions", icon: CreditCard },
  { href: "/admin/services", label: "Services", icon: Activity },
  { href: "/admin/prs", label: "PR Log", icon: GitPullRequest },
]

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const [isAuthenticated, setIsAuthenticated] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [userEmail, setUserEmail] = useState<string | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  
  // Kill switch states
  // null until loaded, so a switch never shows a state it isn't in
  const [withdrawalsEnabled, setWithdrawalsEnabled] = useState<boolean | null>(null)
  const [signupsEnabled, setSignupsEnabled] = useState<boolean | null>(null)
  const [settingsLoadFailed, setSettingsLoadFailed] = useState(false)
  const [isTogglingWithdrawals, setIsTogglingWithdrawals] = useState(false)
  const [isTogglingSignups, setIsTogglingSignups] = useState(false)
  const router = useRouter()
  const pathname = usePathname()
  const supabase = createBrowserSupabaseClient()

  useEffect(() => {
    let isMounted = true
    let authCheckCompleted = false
    
    // Add timeout to prevent infinite loading
    const authTimeout = setTimeout(() => {
      if (isMounted && !authCheckCompleted) {
        console.log("[Admin] Auth check timeout, redirecting to login")
        setIsLoading(false)
        if (pathname !== "/admin/login") {
          router.push("/admin/login")
        }
      }
    }, 5000) // 5 second timeout
    
    const checkAuth = async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession()
        
        if (!isMounted) return
        authCheckCompleted = true
        
        if (!session) {
          if (pathname !== "/admin/login") {
            router.push("/admin/login")
          }
          setIsLoading(false)
          return
        }

        const email = session.user.email
        setUserEmail(email || null)

        if (email !== ADMIN_EMAIL) {
          // Not authorized
          await supabase.auth.signOut()
          router.push("/admin/login?error=unauthorized")
          setIsLoading(false)
          return
        }

        setIsAuthenticated(true)
        setIsLoading(false)
      } catch (error) {
        console.error("[Admin] Auth check error:", error)
        authCheckCompleted = true
        if (isMounted) {
          setIsLoading(false)
          if (pathname !== "/admin/login") {
            router.push("/admin/login")
          }
        }
      }
    }

    checkAuth()

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (!isMounted) return
      
      if (event === "SIGNED_OUT") {
        setIsAuthenticated(false)
        router.push("/admin/login")
      } else if (event === "SIGNED_IN" && session) {
        const email = session.user.email
        if (email === ADMIN_EMAIL) {
          setIsAuthenticated(true)
          setUserEmail(email)
          setIsLoading(false)
          if (pathname === "/admin/login") {
            router.push("/admin")
          }
        } else {
          await supabase.auth.signOut()
          router.push("/admin/login?error=unauthorized")
        }
      }
    })

    return () => {
      isMounted = false
      clearTimeout(authTimeout)
      subscription.unsubscribe()
    }
  }, [supabase, router, pathname])

  // Fetch system settings
  useEffect(() => {
    const fetchSettings = async () => {
      if (!isAuthenticated) return
      try {
        const result = await getSystemSettings()
        if (result.success && result.settings) {
          setWithdrawalsEnabled(result.settings.withdrawalsEnabled)
          setSignupsEnabled(result.settings.signupsEnabled)
        } else {
          setSettingsLoadFailed(true)
        }
      } catch (error) {
        console.error("Error fetching system settings:", error)
        setSettingsLoadFailed(true)
      }
    }
    fetchSettings()
  }, [isAuthenticated])

  const handleToggleWithdrawals = async () => {
    if (withdrawalsEnabled === null) return
    const newValue = !withdrawalsEnabled
    if (!newValue && !confirm("Are you sure you want to DISABLE withdrawals?")) return
    
    setIsTogglingWithdrawals(true)
    try {
      const result = await toggleWithdrawals(newValue)
      if (result.success) {
        setWithdrawalsEnabled(newValue)
        toast.success(`Withdrawals ${newValue ? 'enabled' : 'disabled'}`)
      } else {
        toast.error(result.error || "Failed to toggle")
      }
    } catch {
      toast.error("Failed to toggle withdrawals")
    } finally {
      setIsTogglingWithdrawals(false)
    }
  }

  const handleToggleSignups = async () => {
    if (signupsEnabled === null) return
    const newValue = !signupsEnabled
    setIsTogglingSignups(true)
    try {
      const result = await toggleSignups(newValue)
      if (result.success) {
        setSignupsEnabled(newValue)
        toast.success(`Signups ${newValue ? 'enabled' : 'disabled'}`)
      } else {
        toast.error(result.error || "Failed to toggle")
      }
    } catch {
      toast.error("Failed to toggle signups")
    } finally {
      setIsTogglingSignups(false)
    }
  }

  const handleSignOut = async () => {
    await supabase.auth.signOut()
    router.push("/admin/login")
  }

  // Show login page without layout
  if (pathname === "/admin/login") {
    return <>{children}</>
  }

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gray-950 flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-emerald-500" />
      </div>
    )
  }

  if (!isAuthenticated) {
    return null
  }

  return (
    <>
      {/* Global style to hide bottom navigation in admin */}
      <style jsx global>{`
        .admin-layout ~ nav,
        .admin-layout ~ div[class*="bottom-nav"],
        nav[class*="bottom"],
        div[class*="fixed bottom"],
        .bottom-navigation,
        [data-bottom-nav] {
          display: none !important;
        }
      `}</style>
      
      <div className="admin-layout min-h-screen bg-gray-950 text-white">
        {/* Mobile header: back to the app, centred title, section menu */}
        <div className="lg:hidden fixed top-0 left-0 right-0 bg-gray-900 border-b border-gray-800 z-50 pt-[env(safe-area-inset-top)]">
          <div className="grid h-16 grid-cols-[3rem_minmax(0,1fr)_3rem] items-center px-2">
            <button
              type="button"
              onClick={() => {
                // Back to the app; a deep-linked admin page has no history
                if (window.history.length > 1) router.back()
                else router.push("/profile")
              }}
              aria-label="Back"
              className="flex h-11 w-11 items-center justify-center rounded-full text-gray-300 hover:bg-gray-800 hover:text-white"
            >
              <ArrowLeft size={22} />
            </button>
            <h1 className="truncate text-center text-lg font-semibold text-white">
              {pathname === "/admin" ? "Admin" : navItems.find((n) => pathname?.startsWith(n.href) && n.href !== "/admin")?.label ?? "Admin"}
            </h1>
            <button
              type="button"
              onClick={() => setSidebarOpen(!sidebarOpen)}
              aria-label={sidebarOpen ? "Close admin menu" : "Open admin menu"}
              className="flex h-11 w-11 items-center justify-center justify-self-end rounded-full text-gray-300 hover:bg-gray-800 hover:text-white"
            >
              {sidebarOpen ? <X size={22} /> : <Menu size={22} />}
            </button>
          </div>
        </div>

        {/* Sidebar */}
        <aside className={cn(
          "fixed top-0 left-0 h-full w-64 bg-gray-900 border-r border-gray-800 z-40 transition-transform lg:translate-x-0",
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        )}>
          {/* Spacer to account for main header */}
          <div className="h-[calc(4rem+env(safe-area-inset-top))] lg:h-20" />

          <nav className="p-4 space-y-1">
            {navItems.map((item) => {
              const isActive = pathname === item.href || 
                (item.href !== "/admin" && pathname.startsWith(item.href))
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setSidebarOpen(false)}
                  className={cn(
                    "flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors",
                    isActive 
                      ? "bg-emerald-600/20 text-emerald-400" 
                      : "text-gray-400 hover:text-white hover:bg-gray-800"
                  )}
                >
                  <item.icon size={18} />
                  {item.label}
                </Link>
              )
            })}
          </nav>

          {/* Kill Switches */}
          <div className="absolute bottom-20 left-0 right-0 px-4 space-y-3">
            <div className="text-xs font-medium text-gray-500 uppercase tracking-wider px-3 mb-2">
              Kill Switches
            </div>
            
            {withdrawalsEnabled === null || signupsEnabled === null ? (
              settingsLoadFailed ? (
                <div className="px-3 py-2.5 text-xs text-red-300">Couldn&apos;t load the switches. Refresh to try again.</div>
              ) : (
                <div aria-busy="true" aria-label="Loading kill switches" className="space-y-3">
                  <div className="h-[42px] rounded-lg bg-gray-800/50 animate-pulse" />
                  <div className="h-[42px] rounded-lg bg-gray-800/50 animate-pulse" />
                </div>
              )
            ) : (
            <div className="space-y-3 animate-in fade-in duration-300">
            {/* Withdrawals Toggle */}
            <div tabIndex={0} aria-describedby="kill-switch-withdrawals-info" className={cn(
              "group relative flex items-center justify-between px-3 py-2.5 rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-500",
              withdrawalsEnabled ? "bg-gray-800/50" : "bg-red-900/30 border border-red-800"
            )}>
              <div className="flex items-center gap-2">
                <Wallet size={16} className={withdrawalsEnabled ? "text-gray-400" : "text-red-400"} />
                <span className={cn("text-sm", withdrawalsEnabled ? "text-gray-300" : "text-red-300")}>
                  Withdrawals
                </span>
              </div>
              <KillSwitchInfo
                id="kill-switch-withdrawals-info"
                on={withdrawalsEnabled}
                title="Withdrawals"
                onText="ON: users can withdraw sats from their wallets."
                offText="OFF: all withdrawals are blocked. Users see an error, and you get an alert for each attempt."
                hint={withdrawalsEnabled
                  ? "Turn off to stop all withdrawals right away, e.g. during an attack. It can also switch off automatically when a security limit is hit."
                  : "Turn on to let users withdraw again."}
              />
              {isTogglingWithdrawals ? (
                <Loader2 size={16} className="animate-spin text-gray-400" />
              ) : (
                <Switch
                  checked={withdrawalsEnabled}
                  onCheckedChange={handleToggleWithdrawals}
                  className="data-[state=checked]:bg-emerald-600 data-[state=unchecked]:bg-red-600"
                />
              )}
            </div>

            {/* Signups Toggle */}
            <div tabIndex={0} aria-describedby="kill-switch-signups-info" className={cn(
              "group relative flex items-center justify-between px-3 py-2.5 rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-500",
              signupsEnabled ? "bg-gray-800/50" : "bg-yellow-900/30 border border-yellow-800"
            )}>
              <div className="flex items-center gap-2">
                <UserPlus size={16} className={signupsEnabled ? "text-gray-400" : "text-yellow-400"} />
                <span className={cn("text-sm", signupsEnabled ? "text-gray-300" : "text-yellow-300")}>
                  Signups
                </span>
              </div>
              <KillSwitchInfo
                id="kill-switch-signups-info"
                on={signupsEnabled}
                title="Signups"
                onText="ON: new people can create Ganamos accounts."
                offText="OFF: the sign-up page is closed. Existing users can still log in."
                hint={signupsEnabled
                  ? "Turn off to stop new accounts, e.g. during a wave of fake sign-ups."
                  : "Turn on to let new people sign up again."}
              />
              {isTogglingSignups ? (
                <Loader2 size={16} className="animate-spin text-gray-400" />
              ) : (
                <Switch
                  checked={signupsEnabled}
                  onCheckedChange={handleToggleSignups}
                  className="data-[state=checked]:bg-emerald-600 data-[state=unchecked]:bg-yellow-600"
                />
              )}
            </div>
            </div>
            )}
          </div>

          <div className="absolute bottom-0 left-0 right-0 p-4 border-t border-gray-800">
            <button
              onClick={handleSignOut}
              className="flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-gray-400 hover:text-white hover:bg-gray-800 w-full transition-colors"
            >
              <LogOut size={18} />
              Sign Out
            </button>
          </div>
        </aside>

        {/* Overlay for mobile */}
        {sidebarOpen && (
          <div 
            className="fixed inset-0 bg-black/50 z-30 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        {/* Main content */}
        <main className="lg:ml-64 pt-[calc(4rem+env(safe-area-inset-top))] lg:pt-0 min-h-screen">
          <div className="p-6">
            {children}
          </div>
        </main>
      </div>
    </>
  )
}

/** Hover/focus card explaining a kill switch and its current state */
function KillSwitchInfo({ id, on, title, onText, offText, hint }: {
  id: string
  on: boolean
  title: string
  onText: string
  offText: string
  hint: string
}) {
  return (
    <div
      id={id}
      role="tooltip"
      className="pointer-events-none invisible absolute bottom-full left-0 right-0 z-50 mb-2 rounded-lg border border-gray-700 bg-gray-900 p-3 text-xs text-gray-300 opacity-0 shadow-xl transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
    >
      <div className="mb-1 flex items-center justify-between">
        <span className="font-medium text-white">{title}</span>
        <span className={cn(
          "rounded-full px-2 py-0.5 text-[10px] font-semibold",
          on ? "bg-emerald-900/60 text-emerald-300" : "bg-red-900/60 text-red-300"
        )}>
          {on ? "Currently ON" : "Currently OFF"}
        </span>
      </div>
      <p className="text-gray-200">{on ? onText : offText}</p>
      <p className="mt-1.5 text-gray-400">{hint}</p>
      <p className="mt-1.5 text-gray-500">Green switch = on. Any other color = off.</p>
    </div>
  )
}
