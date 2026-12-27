"use client"

import { openSendSats } from "@/components/send-sats-sheet"
import { useState, useEffect, useRef } from "react"
import { useRouter } from "next/navigation"
import Image from "next/image"
import { Plus, User } from "lucide-react"
import { FavoritePersonSheet, type FavoritePerson } from "@/components/favorite-person-sheet"
import { useAnimatedList } from "@/lib/use-animated-list"
import { useAuth } from "@/components/auth-provider"
import { formatSatsValue } from "@/lib/utils"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { createBrowserSupabaseClient } from "@/lib/supabase"
import { toast } from "@/components/ui/toast"
import type { Profile } from "@/lib/database.types"
import { fetchMyProfiles, PUBLIC_PROFILE_COLUMNS } from "@/lib/my-profiles"

type AddedMember = { id: string; username: string; name: string; avatar_url: string | null }


/** While the card is on screen, how often it looks for changes made on another phone */
export const FAMILY_REFRESH_MS = 60_000

interface FamilySectionProps {
  onAddAccount: () => void
  cachedFamilyCount?: number
  addedMember?: AddedMember | null
  embedded?: boolean // When true, removes border/container styling for embedding in profile card
}

export function FamilySection({ 
  onAddAccount, 
  cachedFamilyCount: propCachedFamilyCount = 0, 
  addedMember,
  embedded = false,
}: FamilySectionProps) {
  const { connectedAccounts, fetchConnectedAccounts, user, isConnectedAccount, activeUserId } = useAuth()
  // Viewing as a kid: show the kid's family the way the kid sees it, siblings
  // with their balances and parents without, not the signed-in parent's list
  const viewingAsKid = isConnectedAccount && !!activeUserId
  const [kidFamily, setKidFamily] = useState<Profile[] | null>(null)
  const router = useRouter()
  const [hasLoadedAccounts, setHasLoadedAccounts] = useState(false)
  const [familyMembers, setFamilyMembers] = useState<Profile[]>([])
  // The tile tapped: its mini profile sheet is open
  const [selected, setSelected] = useState<FavoritePerson | null>(null)
  const supabase = createBrowserSupabaseClient()

  // The other parent may add, rename or remove a kid on their own phone: look
  // again on coming back to the app and every minute the card is showing
  const [refreshKey, setRefreshKey] = useState(0)
  useEffect(() => {
    let last = Date.now()
    const refresh = () => {
      // Coming back fires both events: once is enough
      if (document.visibilityState === "hidden" || Date.now() - last < 2_000) return
      last = Date.now()
      setRefreshKey((k) => k + 1)
    }
    const timer = setInterval(refresh, FAMILY_REFRESH_MS)
    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [])
  const fetchAccountsRef = useRef(fetchConnectedAccounts)
  fetchAccountsRef.current = fetchConnectedAccounts
  
  // Load cached family count directly from localStorage
  const [cachedFamilyCount, setCachedFamilyCount] = useState(() => {
    if (typeof window === 'undefined') return 0;
    try {
      const userId = localStorage.getItem('ganamos_active_user_id');
      if (!userId) return 0;
      const cached = localStorage.getItem(`ganamos_family_count_${userId}`);
      if (cached) {
        const { count, timestamp } = JSON.parse(cached);
        if (Date.now() - timestamp < 60 * 60 * 1000) return count;
      }
    } catch (e) {}
    return 0;
  });


  // Fetch family_members (quick contacts added via Find by Username or QR scan)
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
      
      // Extract the profile data from the joined query. Someone you added
      // isn't one of your accounts: no balance on their tile (-1 shows none)
      const members = data
        ?.map((row: any) => (row.profiles ? { ...row.profiles, balance: -1 } : null))
        .filter((profile: Profile | null) => profile !== null) as Profile[]
      
      setFamilyMembers(members || [])
    }
    
    fetchFamilyMembers()
  }, [user, supabase, refreshKey])

  // Another account: never show the last one's family while this one loads
  useEffect(() => {
    setKidFamily(null)
  }, [viewingAsKid, activeUserId])

  useEffect(() => {
    if (!viewingAsKid || !activeUserId) return
    let cancelled = false
    fetch(`/api/family?as=${encodeURIComponent(activeUserId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled) return
        // Failed: keep what's showing
        if (!json) return setKidFamily((f) => f ?? [])
        const members = (json.family?.members || []) as any[]
        setKidFamily(
          members
            .filter((m) => !m.isYou)
            .map(
              (m) =>
                ({
                  id: m.id,
                  username: m.username,
                  name: m.name,
                  avatar_url: m.avatarUrl ?? null,
                  // The API only gives a balance the kid may see; none shows nothing
                  balance: typeof m.balance === "number" ? m.balance : -1,
                  isParent: m.role === "parent",
                }) as Profile & { isParent?: boolean },
            ),
        )
      })
      .catch(() => {
        if (!cancelled) setKidFamily((f) => f ?? [])
      })
    return () => {
      cancelled = true
    }
  }, [viewingAsKid, activeUserId, refreshKey])

  // Your view: who in your family is a parent (a co-parent can be linked
  // too), so they go after your kids. Asking also links you to kids the other
  // parent added (ganamos_ensure_family), so your accounts load again after it.
  // The other parents get a tile of their own, with their balance: co-parents
  // see each other's (get_my_profiles returns a co-parent's full row).
  const [familyParentIds, setFamilyParentIds] = useState<Set<string>>(new Set())
  const [coParents, setCoParents] = useState<Profile[]>([])
  // The other parents' rows: full ones (with balance) from get_my_profiles;
  // a parent it doesn't return (not an approved admin) shows public fields
  // only, no balance. Never read private columns from the table: refused.
  // null: couldn't load, keep what's showing.
  const loadCoParents = async (ids: string[]): Promise<Profile[] | null> => {
    if (ids.length === 0) return []
    const { data: full, error } = await fetchMyProfiles(supabase, ids)
    if (error) return null
    const byId = new Map<string, Profile>()
    for (const p of full || []) {
      if (ids.includes(p.id)) byId.set(p.id, { ...p, balance: typeof p.balance === "number" ? p.balance : -1 })
    }
    const missing = ids.filter((id) => !byId.has(id))
    if (missing.length > 0) {
      const { data: rows } = await supabase.from("profiles").select(PUBLIC_PROFILE_COLUMNS).in("id", missing)
      for (const r of (rows || []) as any[]) byId.set(r.id, { ...r, balance: -1 } as Profile)
    }
    return ids.map((id) => byId.get(id)).filter((p): p is Profile => !!p)
  }

  useEffect(() => {
    if (viewingAsKid || !user) return
    let cancelled = false
    fetch("/api/family?only=roles", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled || !json) return
        const members = (json.family?.members || []) as Array<{ id: string; role: string }>
        const parentIds = members.filter((m) => m.role === "parent" && m.id !== user.id).map((m) => m.id)
        setFamilyParentIds(new Set(parentIds))
        return loadCoParents(parentIds).then((rows) => {
          if (!cancelled && rows) setCoParents(rows)
        })
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) void fetchAccountsRef.current?.()
      })
    return () => {
      cancelled = true
    }
  }, [viewingAsKid, user, refreshKey])

  // Immediately add new member when addedMember changes
  useEffect(() => {
    if (addedMember && !familyMembers.some(m => m.id === addedMember.id)) {
      // Convert AddedMember to Profile shape (with defaults for missing fields)
      // Use -1 as sentinel value to indicate "balance not yet loaded"
      const newMember: Profile = {
        id: addedMember.id,
        username: addedMember.username,
        name: addedMember.name,
        avatar_url: addedMember.avatar_url,
        lightning_address: null,
        balance: -1,
        email: "",
        pet_coins: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        fixed_issues_count: 0,
      }
      setFamilyMembers(prev => [...prev, newMember])
    }
  }, [addedMember])
  
  // Track when accounts have been loaded at least once
  // Set to true when we have accounts OR after 800ms (to handle no-accounts case)
  useEffect(() => {
    const totalCount = (connectedAccounts?.length || 0) + familyMembers.length + coParents.length
    if (totalCount > 0) {
      setHasLoadedAccounts(true)
      // Update cached count when real accounts load
      if (cachedFamilyCount === 0) {
        setCachedFamilyCount(totalCount);
      }
    } else if (connectedAccounts) {
      // If connectedAccounts exists but is empty, wait before showing Add button
      const timer = setTimeout(() => {
        setHasLoadedAccounts(true)
      }, 800);
      return () => clearTimeout(timer);
    }
  }, [connectedAccounts, familyMembers, coParents, cachedFamilyCount])

  // Tap: the person's mini profile (send sats, switch to a child's account,
  // remove from favorites). No long-press: a scroll that started on a tile
  // used to slip into an edit mode.
  const handleTileTap = (account: Profile) => {
    setSelected({
      id: account.id,
      name: account.name,
      username: account.username,
      avatar_url: account.avatar_url,
      balance: typeof account.balance === "number" ? account.balance : -1,
    })
  }
  const connectedIds = new Set((connectedAccounts || []).filter(Boolean).map((a) => a.id))
  const favoriteIds = new Set(familyMembers.map((m) => m.id))

  // Take someone you added off your favorites (family_members). Your own kids
  // aren't removed here: they're on the card because they're your kids.
  const removeFavorite = async (person: FavoritePerson): Promise<boolean> => {
    if (!user) return false
    const { error } = await supabase.from('family_members').delete().eq('user_id', user.id).eq('member_id', person.id)
    if (error) {
      console.error('Error removing favorite:', error)
      toast.error('Failed to remove from favorites')
      return false
    }
    setFamilyMembers((prev) => prev.filter((m) => m.id !== person.id))
    toast.success(`${person.name?.split(' ')[0] || 'They'} removed from favorites`)
    return true
  }

  // Format balance with k for thousands
  const formatBalance = (balance: number): string => {
    if (balance >= 1000) {
      return `${Math.floor(balance / 1000)}k`
    }
    return balance.toLocaleString()
  }

  // Combine connected accounts (child accounts), the other parents and family
  // members (quick contacts). Deduplicate by ID in case someone appears in
  // more than one list: a kid's row wins, then the co-parent's (it has their
  // balance; a quick contact's doesn't)
  const getAccountsToShow = () => {
    if (viewingAsKid) return kidFamily || []
    const connected = (connectedAccounts || []).filter(account => account !== null)
    const members = familyMembers.filter(member => member !== null)
    
    // Use a Map to deduplicate by ID
    const accountMap = new Map<string, Profile>()
    connected.forEach(account => accountMap.set(account.id, account))
    coParents.forEach(parent => {
      if (familyParentIds.has(parent.id) && !accountMap.has(parent.id)) accountMap.set(parent.id, parent)
    })
    members.forEach(member => {
      if (!accountMap.has(member.id)) {
        accountMap.set(member.id, member)
      }
    })
    
    return Array.from(accountMap.values())
  }

  // Viewing as a kid: parents first (a kid sees mum and dad before their
  // siblings), A-Z; then everyone else by balance, high to low.
  // Your own view: your kids first, then the other parents, then anyone
  // you've added, each A-Z, so a big balance never pushes a kid back.
  const isParentTile = (p: Profile) => !!(p as Profile & { isParent?: boolean }).isParent
  const byName = (a: Profile, b: Profile) => (a.name || a.username || "").localeCompare(b.name || b.username || "")
  const rank = (p: Profile) =>
    familyParentIds.has(p.id) ? 1 : (connectedAccounts || []).some((c) => c?.id === p.id) ? 0 : 2
  const sortedAccounts = getAccountsToShow().sort((a, b) =>
    viewingAsKid
      ? Number(isParentTile(b)) - Number(isParentTile(a)) ||
        (isParentTile(a) && isParentTile(b) ? byName(a, b) : (b.balance || 0) - (a.balance || 0))
      : rank(a) - rank(b) || byName(a, b),
  )
  // A tile that goes away (a kid removed) fades out instead of vanishing;
  // new tiles already fade in as they mount
  const tiles = useAnimatedList(sortedAccounts, (a) => a.id, 500)

  // Only show Add button after accounts have loaded (and not in edit mode)
  const showAddButton = hasLoadedAccounts && !viewingAsKid;

  // Empty state: show centered "Add family members" tile
  const isEmpty = sortedAccounts.length === 0;

  return (    
    <div
      className={
        embedded
          ? 'mt-4' // Minimal styling when embedded in profile card
          : 'mt-4 mb-4 p-4 border rounded-lg dark:border-gray-800' // Full standalone styling
      }
    >
      <div className="grid grid-cols-4 gap-y-4">
        {tiles.map(({ item: account, state }) => (
          <button
            key={account.id}
            onClick={() => handleTileTap(account)}
            aria-hidden={state === "leave" || undefined}
            tabIndex={state === "leave" ? -1 : undefined}
            // Hover only where there is a real pointer: on a phone, a tap or a scroll
            // that starts on a tile left iOS's sticky hover lit until the next tap.
            // A touch gets a quick press flash that fades out instead.
            className={`relative flex flex-col items-center space-y-2 p-2 rounded-lg transition-[opacity,transform,background-color] focus:outline-none animate-in fade-in duration-500 touch-manipulation select-none active:bg-gray-100 dark:active:bg-gray-800 active:duration-0 [@media(hover:hover)]:hover:bg-gray-50 dark:[@media(hover:hover)]:hover:bg-gray-800 ${
              state === "leave" ? "pointer-events-none scale-90 opacity-0" : ""
            }`}
          >
            {/* Avatar */}
            <Avatar className="w-12 h-12">
              <AvatarImage 
                src={account.avatar_url ?? undefined} 
                alt={account.name || "Family member"}
                className="object-cover transition-opacity duration-300"
              />
              <AvatarFallback>
                <User className="h-5 w-5" />
              </AvatarFallback>
            </Avatar>
            
            {/* Name */}
            <div className="text-sm font-medium text-center truncate w-full">
              {account.name?.split(' ')[0] || 'Child'}
            </div>
            
            {/* Balance - only show when loaded (not -1 sentinel value) */}
            {account.balance >= 0 && (
              <div className="flex items-center space-x-1 text-xs text-gray-600 dark:text-gray-400">
                <div className="w-3 h-3 relative">
                  <Image
                    src="/images/bitcoin-logo.png"
                    alt="Bitcoin"
                    fill
                    className="object-contain"
                  />
                </div>
                <span>{formatBalance(account.balance)}</span>
              </div>
            )}
            {account.balance < 0 && <div className="h-4"></div>}
          </button>
        ))}
        
        {/* Add Family Member Button - hide during initial load if we expect family members, also hide in edit mode */}
        {showAddButton && (
          <button
            onClick={onAddAccount}
            className="flex flex-col items-center space-y-2 p-2 rounded-lg transition-colors active:bg-gray-100 dark:active:bg-gray-800 active:duration-0 duration-300 [@media(hover:hover)]:hover:bg-gray-50 dark:[@media(hover:hover)]:hover:bg-gray-800 focus:outline-none"
          >
            {/* Dotted Circle with Plus */}
            <div className="relative w-12 h-12 rounded-full border-2 border-dashed border-gray-300 dark:border-gray-700 flex items-center justify-center">
              <Plus className="h-5 w-5 text-gray-400 dark:text-gray-600" />
            </div>
            
            {/* Add text */}
            <div className="text-sm font-medium text-center text-gray-500 dark:text-gray-500">
              Add
            </div>
            
            {/* Empty space for balance alignment */}
            <div className="h-4"></div>
          </button>
        )}

      </div>
      <FavoritePersonSheet
        person={selected}
        onOpenChange={(o) => !o && setSelected(null)}
        // A kid's own accounts; and viewing as a kid, the parent's own tile
        // switches back to them. A co-parent is never a kid here: send sats
        // only, even if they're linked or a favorite too (they'd stay on the
        // card anyway, as the other parent)
        canSwitch={
          !!selected &&
          ((!viewingAsKid && connectedIds.has(selected.id) && !familyParentIds.has(selected.id)) ||
            (viewingAsKid && (connectedIds.has(selected.id) || selected.id === user?.id)))
        }
        isSwitchBack={viewingAsKid && !!selected && selected.id === user?.id}
        canRemove={
          !viewingAsKid &&
          !!selected &&
          favoriteIds.has(selected.id) &&
          !connectedIds.has(selected.id) &&
          !familyParentIds.has(selected.id)
        }
        onRemove={removeFavorite}
      />
    </div>
  )
}
