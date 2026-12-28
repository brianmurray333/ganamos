"use client";

import { usePendingReviews } from "@/components/pending-reviews"
import { PetSettingsSheet, type PetDevice } from "@/components/pet-settings-sheet"
import { AccountSettingsSheet } from "@/components/profile-sheets/account-settings-sheet"
import { ActivitySheet } from "@/components/profile-sheets/activity-sheet"
import { GroupsSheet } from "@/components/profile-sheets/groups-sheet"
import { FindGroupSheet } from "@/components/profile-sheets/find-group-sheet"
import { FamilySheet } from "@/components/profile-sheets/family-sheet"
import { GroupSheet } from "@/components/profile-sheets/group-sheet"
import { useJoinRequestOpens } from "@/lib/join-request-link"
import { PetSetupSheet } from "@/components/pet-setup-sheet"
import { useState, useEffect, useRef, useMemo } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { useAuth } from "@/components/auth-provider";
import { useAccountSwitchMenu, AccountSwitchRowStatus } from "@/components/account-switch-menu";
import { createBrowserSupabaseClient } from "@/lib/supabase";
import { toast } from "@/components/ui/toast";
import { AvatarSelector } from "@/components/avatar-selector";
import { FamilySection } from "@/components/family-section";
import { UserQRModal } from "@/components/user-qr-modal";
import type { Group } from "@/lib/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AddConnectedAccountDialog } from "@/components/add-connected-account-dialog";
import { CreateGroupDialog } from "@/components/create-group-dialog";
import { 
  Settings, 
  Users, 
  Activity, 
  Camera, 
  ChevronRight, 
  Cat, 
  Home,
  X,
  Shield,
  LogOut,
  ClipboardCheck,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { PetIcon } from "@/components/icons/pet-icon";
import { LoadingSpinner } from "@/components/loading-spinner";
import { Skeleton } from "@/components/ui/skeleton";
import QRCode from "@/components/qr-code";
import { kidRemovalBlocker, kidRemovalLines, kidRemovedToast, type KidRemovalPreviewView } from "@/lib/remove-kid-text";
import { PROFILE_SHEETS, useProfileSheetRequests, type ProfileSheet } from "@/lib/profile-sheet-link";

// Whose per-user profile caches to read on mount: the connected account being
// viewed, else the signed-in main account (activeUserId is unset for it, so
// its id is remembered separately and cleared on sign-out).
const MAIN_USER_CACHE_KEY = "ganamos_main_user_id"
function getProfileCacheUserId(): string | null {
  return localStorage.getItem("ganamos_active_user_id") || localStorage.getItem(MAIN_USER_CACHE_KEY)
}


const PROFILE_CARD_CLASS =
  "mb-4 shadow-[0_1px_2px_rgba(0,0,0,0.08),0_4px_12px_rgba(0,0,0,0.05)] dark:shadow-[0_4px_12px_rgba(255,255,255,0.03),0_1px_3px_rgba(255,255,255,0.06)] rounded-2xl border border-gray-100 dark:border-gray-700/50 bg-white dark:bg-card";

type ProfileMenuRowProps = {
  icon: LucideIcon;
  label: string;
  destructive?: boolean;
  /** Short status shown before the chevron */
  detail?: React.ReactNode;
} & ({ href: string; onClick?: never } | { href?: never; onClick: () => void });

/**
 * One row of the profile menu: 56px tall (well above the 44px touch target),
 * icon in a fixed 36px tile, 16px medium label, muted chevron, inset divider
 * that starts at the label (iOS grouped-list style) and a pressed state.
 */
function ProfileMenuRow({ icon: Icon, label, destructive, detail, ...action }: ProfileMenuRowProps) {
  const content = (
    <>
      <span
        className={cn(
          "flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]",
          destructive
            ? "bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400"
            : "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-200",
        )}
      >
        <Icon className="h-5 w-5" strokeWidth={2} aria-hidden="true" />
      </span>
      <span className="flex min-h-[56px] flex-1 items-center justify-between gap-3 self-stretch border-b border-gray-100 pr-4 group-last:border-b-0 dark:border-gray-800">
        <span
          className={cn(
            "text-base font-medium leading-tight",
            destructive ? "text-red-600 dark:text-red-400" : "text-gray-900 dark:text-white",
          )}
        >
          {label}
        </span>
        {!destructive && (
          <span className="flex min-w-0 items-center gap-1.5">
            {detail && <span className="truncate text-sm text-gray-500 dark:text-gray-400">{detail}</span>}
            <ChevronRight className="h-5 w-5 shrink-0 text-gray-300 dark:text-gray-600" aria-hidden="true" />
          </span>
        )}
      </span>
    </>
  );
  const rowClass =
    "group flex w-full items-center gap-3.5 pl-4 text-left transition-colors duration-100 active:bg-gray-100 dark:active:bg-white/[0.06] focus-visible:outline-none focus-visible:bg-gray-50 dark:focus-visible:bg-white/[0.04] [-webkit-tap-highlight-color:transparent]";

  if ("href" in action && action.href) {
    return (
      <Link href={action.href} className={rowClass}>
        {content}
      </Link>
    );
  }
  return (
    <button type="button" onClick={action.onClick} className={rowClass}>
      {content}
    </button>
  );
}

/** "1 to review · 2 waiting": the part that needs the viewer is highlighted. */
function reviewsSummary(toReview: number, waiting: number) {
  return (
    <>
      {toReview > 0 && <span className="font-medium text-red-600 dark:text-red-400">{toReview} to review</span>}
      {toReview > 0 && waiting > 0 && " · "}
      {waiting > 0 && `${waiting} waiting`}
    </>
  );
}

/** The pet's code in a ?sheet=pet-setup&code= link, if it's a whole one */
function petLinkCode(params: URLSearchParams): string | null {
  const code = (params.get("code") || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return code.length === 6 ? code : null;
}

export default function ProfilePage() {
  const { count: reviewCount, waiting: waitingReviews, openList: openReviews } = usePendingReviews();
  const {
    user,
    profile,
    mainAccountProfile,
    loading,
    session,
    sessionLoaded,
    signOut,
    isConnectedAccount,
    resetToMainAccount,
    connectedAccounts,
    fetchConnectedAccounts,
    activeUserId,
    updateProfile,
  } = useAuth();
  const switchMenu = useAccountSwitchMenu((open) => {
    if (!open) setIsRemoveMode(false);
  });
  
  const router = useRouter();
  const [showQrDialog, setShowQrDialog] = useState(false);
  const [showAvatarSelector, setShowAvatarSelector] = useState(false);
  // Post count isn't on the profile row (fixes are), so it's fetched; keep the
  // last value per user so it shows instantly like Fixes instead of 0 → N.
  const [postedIssuesCount, setPostedIssuesCount] = useState<number | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const userId = getProfileCacheUserId();
      const cached = userId ? localStorage.getItem(`ganamos_post_count_${userId}`) : null;
      return cached !== null && !Number.isNaN(Number(cached)) ? Number(cached) : null;
    } catch {
      return null;
    }
  });
  const [fixedIssuesCount, setFixedIssuesCount] = useState<number>(0);
  const [isLoading, setIsLoading] = useState(false);
  const [bitcoinPrice, setBitcoinPrice] = useState<number | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const cached = localStorage.getItem(CACHE_KEYS.BITCOIN_PRICE);
      if (cached) {
        const { price, timestamp } = JSON.parse(cached);
        if (Date.now() - timestamp < 5 * 60 * 1000) return price;
      }
    } catch (e) {}
    return null;
  });
  const supabase = useMemo(() => createBrowserSupabaseClient(), []);
  const [showAddAccountDialog, setShowAddAccountDialog] = useState(false);
  const [addedFamilyMember, setAddedFamilyMember] = useState<{ id: string; username: string; name: string; avatar_url: string | null } | null>(null);
  const [showCreateGroupDialog, setShowCreateGroupDialog] = useState(false);
  const [accountToManage, setAccountToManage] = useState<any>(null);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [deletePreview, setDeletePreview] = useState<KidRemovalPreviewView | null>(null);
  const [showDisconnectDialog, setShowDisconnectDialog] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [connectedDevices, setConnectedDevices] = useState<any[]>([]);
  // Pet settings sheet; ?pet=settings (old /pet-settings links, desktop menu) opens it
  const [showPetSettings, setShowPetSettings] = useState(false);
  // Account settings, Groups, Activity and Find a group are sheets over the
  // profile; ?sheet=<name> (their old page links redirect here) opens one
  const [profileSheet, setProfileSheet] = useState<ProfileSheet | null>(null);
  // A link to a sheet from a sheet already open here (e.g. an invite in Activity)
  useProfileSheetRequests(setProfileSheet);
  // The add-account dialog opened from Family > Kids > Add goes straight to a child account
  const [addKidMode, setAddKidMode] = useState(false);
  // The group open in the group sheet (?group=<id> deep links open it too)
  const [openGroup, setOpenGroup] = useState<{ id: string; name?: string } | null>(null);
  // A group and Find a group open over the Groups sheet; closing them goes back to it
  const [groupSheetOpen, setGroupSheetOpen] = useState(false);
  // Review on a join-request toast while the profile is showing
  useJoinRequestOpens((t) => {
    if (t.family) {
      setGroupSheetOpen(false);
      setProfileSheet("family");
    } else {
      setOpenGroup({ id: t.groupId });
      setProfileSheet("groups");
      setGroupSheetOpen(true);
    }
  });
  const [findGroupOpen, setFindGroupOpen] = useState(false);
  // Bumped when a group changes, so the list under the group sheet reloads
  const [groupsKey, setGroupsKey] = useState(0);
  // Setting up a pet (?sheet=pet-setup, e.g. from /connect-pet); from=pet
  // means the pet's own Wi-Fi page sent the phone, so it's online already
  const [petSetupOpen, setPetSetupOpen] = useState(false);
  const [petSetupFromPet, setPetSetupFromPet] = useState(false);
  // The kid a parent was viewing as when they scanned the pet (/pet/CODE): picked first
  const [petSetupFor, setPetSetupFor] = useState<string | undefined>(undefined);
  // Bumped after pairing, so the pet shows straight away
  const [devicesKey, setDevicesKey] = useState(0);
  // Create group opened from the Groups sheet goes back there if cancelled
  const createFromGroupsRef = useRef(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sheet = params.get("sheet");
    if (params.get("pet") === "settings") {
      setShowPetSettings(true);
    } else if (sheet === "pet-setup" && petLinkCode(params)) {
      // An older link with the pet's own code: setup for a code runs on
      // /pet/CODE now (it switches back from "viewing as" itself)
      router.replace(`/pet/${petLinkCode(params)}`);
    } else if (sheet === "pet-setup") {
      setPetSetupFromPet(params.get("from") === "pet");
      const forId = params.get("for") || "";
      setPetSetupFor(/^[0-9a-f-]{36}$/i.test(forId) ? forId : undefined);
      setPetSetupOpen(true);
    } else if (sheet === "find-group") {
      setProfileSheet("groups");
      setFindGroupOpen(true);
    } else if (sheet && (PROFILE_SHEETS as readonly string[]).includes(sheet)) {
      setProfileSheet(sheet as ProfileSheet);
    }
    const groupParam = params.get("group");
    if (groupParam && /^[0-9a-f-]{36}$/i.test(groupParam)) {
      setOpenGroup({ id: groupParam });
      setProfileSheet("groups");
      setGroupSheetOpen(true);
    }
    if (params.has("pet") || params.has("sheet") || params.has("group") || params.has("from") || params.has("for")) {
      window.history.replaceState(null, "", window.location.pathname);
    }
    // The desktop menu opens it in place when the profile is already showing
    const open = () => setShowPetSettings(true);
    window.addEventListener("ganamos:open-pet-settings", open);
    return () => window.removeEventListener("ganamos:open-pet-settings", open);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [isDevicesLoading, setIsDevicesLoading] = useState(true);
  const [isRemoveMode, setIsRemoveMode] = useState(false);

  // Cache keys for localStorage
  const CACHE_KEYS = {
    BITCOIN_PRICE: 'ganamos_bitcoin_price',
    BALANCE: 'ganamos_balance',
    AVATAR: 'ganamos_avatar',
    PET: 'ganamos_pet',
    CONNECTED_ACCOUNTS: 'ganamos_connected_accounts',
    FAMILY_COUNT: 'ganamos_family_count',
  };

  // Helper function to get pet icon
  const getPetIcon = (petType: string, size: number = 24) => <PetIcon type={petType} size={size} color="white" />;

  // Helper function to format balance with k notation
  const formatBalanceWithK = (balance: number) => {
    if (balance >= 100000) {
      return Math.floor(balance / 1000) + 'k';
    } else if (balance > 999) {
      return (balance / 1000).toFixed(1) + 'k';
    }
    return balance.toString();
  };

  // Cached data for instant display
  const [cachedBalance, setCachedBalance] = useState<number | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const userId = getProfileCacheUserId();
      if (!userId) return null;
      const cached = localStorage.getItem(`${CACHE_KEYS.BALANCE}_${userId}`);
      if (cached) {
        const { balance, timestamp } = JSON.parse(cached);
        if (Date.now() - timestamp < 60 * 60 * 1000) return balance;
      }
    } catch (e) {}
    return null;
  });
  
  const [cachedAvatar, setCachedAvatar] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const userId = getProfileCacheUserId();
      if (!userId) return null;
      return localStorage.getItem(`${CACHE_KEYS.AVATAR}_${userId}`);
    } catch (e) {}
    return null;
  });
  
  // Whether we've seen this account's pet status before (pet or no pet)
  const [petStatusKnown] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      const userId = getProfileCacheUserId();
      return !!userId && localStorage.getItem(`ganamos_pet_${userId}`) !== null;
    } catch {
      return false;
    }
  });
  const [cachedPet, setCachedPet] = useState<any>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const userId = getProfileCacheUserId();
      if (!userId) return null;
      const cached = localStorage.getItem(`${CACHE_KEYS.PET}_${userId}`);
      if (cached) {
        const { pet } = JSON.parse(cached);
        if (pet) return pet;
      }
    } catch (e) {}
    return null;
  });
  
  const [cachedHasConnectedAccounts, setCachedHasConnectedAccounts] = useState(() => {
    if (typeof window === 'undefined') return false;
    try {
      const userId = getProfileCacheUserId();
      if (!userId) return false;
      return localStorage.getItem(`${CACHE_KEYS.CONNECTED_ACCOUNTS}_${userId}`) === 'true';
    } catch (e) {}
    return false;
  });

  const [cachedFamilyCount, setCachedFamilyCount] = useState(() => {
    if (typeof window === 'undefined') return 0;
    try {
      const userId = getProfileCacheUserId();
      if (!userId) return 0;
      const cached = localStorage.getItem(`${CACHE_KEYS.FAMILY_COUNT}_${userId}`);
      if (cached) {
        const { count, timestamp } = JSON.parse(cached);
        if (Date.now() - timestamp < 60 * 60 * 1000) return count;
      }
    } catch (e) {}
    return 0;
  });

  // Calculate USD value
  const calculateUsdValue = (sats: number): string | null => {
    if (!bitcoinPrice || sats === 0) return null;
    const usdValue = (sats / 100000000) * bitcoinPrice;
    // Round to nearest dollar (no decimals)
    return Math.round(usdValue).toString();
  };

  // Fetch Bitcoin price
  useEffect(() => {
    const fetchBitcoinPrice = async () => {
      try {
        const response = await fetch("/api/bitcoin-price");
        const data = await response.json();
        if (data.price) {
          setBitcoinPrice(data.price);
          localStorage.setItem(
            CACHE_KEYS.BITCOIN_PRICE,
            JSON.stringify({ price: data.price, timestamp: Date.now() })
          );
      }
    } catch (error) {
        console.error("Failed to fetch bitcoin price:", error);
      }
    };
    
    if (!bitcoinPrice) {
      fetchBitcoinPrice();
    }
  }, [bitcoinPrice, CACHE_KEYS.BITCOIN_PRICE]);

  // Fetch connected devices (pets)
  // Use profile?.id because activeUserId is null for the main account
  const targetUserId = activeUserId || profile?.id;
  
  useEffect(() => {
    const fetchDevices = async () => {
      if (!targetUserId) return;
      
      setIsDevicesLoading(true);
      try {
        const response = await fetch(`/api/device/list?activeUserId=${targetUserId}`);
        const data = await response.json();
        if (data.devices) {
          setConnectedDevices(data.devices);
          // Cache pet info
          if (data.devices.length > 0) {
            const petData = { 
              pet_type: data.devices[0].pet_type, 
              pet_name: data.devices[0].pet_name 
            };
            localStorage.setItem(
              `${CACHE_KEYS.PET}_${targetUserId}`,
              JSON.stringify({ pet: petData, timestamp: Date.now() })
            );
            setCachedPet(petData);
          } else {
            // Clear cache when no devices are connected
            localStorage.setItem(
              `${CACHE_KEYS.PET}_${targetUserId}`,
              JSON.stringify({ pet: null, timestamp: Date.now() })
            );
            setCachedPet(null);
          }
      }
    } catch (error) {
        console.error("Failed to fetch devices:", error);
    } finally {
        setIsDevicesLoading(false);
      }
    };
    
    fetchDevices();
  }, [targetUserId, CACHE_KEYS.PET, devicesKey]);

  // Fetch posts count - use profile.id directly since profile is already loaded
  useEffect(() => {
    const fetchPostsCount = async () => {
      if (!profile?.id) return;
      const countKey = `ganamos_post_count_${profile.id}`;
      // Switching accounts: show this account's last known count right away
      try {
        const cached = localStorage.getItem(countKey);
        setPostedIssuesCount(cached !== null && !Number.isNaN(Number(cached)) ? Number(cached) : null);
      } catch {}
      
      try {
        // Count posts created / fixed by the user (counts only, no rows)
        const [{ count: postedCount, error: postedError }, { count: fixedCount, error: fixedError }] = await Promise.all([
          supabase.from("posts").select("id", { count: "exact", head: true }).eq("user_id", profile.id).is("deleted_at", null),
          supabase.from("posts").select("id", { count: "exact", head: true }).eq("fixed_by", profile.id).is("deleted_at", null),
        ]);
        
        if (!postedError && typeof postedCount === "number") {
          setPostedIssuesCount(postedCount);
          try { localStorage.setItem(countKey, String(postedCount)); } catch {}
        }
        if (!fixedError && typeof fixedCount === "number") {
          setFixedIssuesCount(fixedCount);
        }
      } catch (error) {
        console.error("Failed to fetch posts count:", error);
      }
    };
    
    fetchPostsCount();
  }, [profile?.id, supabase]);

  // Remember the main account's id so the caches below can be read on mount
  useEffect(() => {
    if (user?.id) {
      try { localStorage.setItem(MAIN_USER_CACHE_KEY, user.id); } catch {}
    }
  }, [user?.id]);

  // Cache balance and avatar when profile changes
  useEffect(() => {
    const cacheUserId = activeUserId || profile?.id;
    if (profile && cacheUserId) {
      // Cache balance
      localStorage.setItem(
        `${CACHE_KEYS.BALANCE}_${cacheUserId}`,
        JSON.stringify({ balance: profile.balance, timestamp: Date.now() })
      );
      setCachedBalance(profile.balance);
      
      // Cache avatar
      if (profile.avatar_url) {
        localStorage.setItem(`${CACHE_KEYS.AVATAR}_${cacheUserId}`, profile.avatar_url);
        setCachedAvatar(profile.avatar_url);
      }
    }
  }, [profile, activeUserId, CACHE_KEYS.BALANCE, CACHE_KEYS.AVATAR]);

  // Cache connected accounts state
  useEffect(() => {
    const cacheUserId = activeUserId || profile?.id;
    if (cacheUserId) {
      const hasConnected = connectedAccounts.length > 0;
      localStorage.setItem(`${CACHE_KEYS.CONNECTED_ACCOUNTS}_${cacheUserId}`, hasConnected.toString());
      setCachedHasConnectedAccounts(hasConnected);
    }
  }, [connectedAccounts, activeUserId, profile?.id, CACHE_KEYS.CONNECTED_ACCOUNTS]);

  // Redirect if not authenticated
  useEffect(() => {
    if (sessionLoaded && !session) {
      router.push("/auth/login");
    }
  }, [sessionLoaded, session, router]);

  // Handle account actions
  const handleAccountAction = (account: any) => {
    setAccountToManage(account);
    if (account.email?.endsWith("@ganamos.app")) {
      // What deleting them would do (their sats go to you), for the dialog
      setDeletePreview(null);
      fetch(`/api/family/remove-kid?kidId=${encodeURIComponent(account.id)}`, { cache: "no-store" })
        .then((r) => r.json())
        .then((d) => d?.success && setDeletePreview(d.preview))
        .catch(() => {});
      setShowDeleteDialog(true);
    } else {
      setShowDisconnectDialog(true);
    }
  };

  // Handle disconnect account
  const handleDisconnectAccount = async () => {
    if (!accountToManage || !user) return;

    setIsProcessing(true);

    try {
      const response = await fetch("/api/disconnect-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectedAccountId: accountToManage.id }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || "Failed to disconnect account");
      }

      fetchConnectedAccounts();
      toast.success("Account disconnected", {
        description: `${accountToManage.name} has been removed from your connected accounts.`,
      });
      setShowDisconnectDialog(false);
    } catch (error: any) {
      toast.error("Error", {
        description: error.message || "Failed to disconnect account. Please try again.",
      });
    } finally {
      setIsProcessing(false);
    }
  };

  // Handle delete child account
  const handleDeleteChildAccount = async () => {
    if (!accountToManage || !user) return;

    setIsProcessing(true);

    try {
      const response = await fetch("/api/delete-child-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ childAccountId: accountToManage.id }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || data.message || "Failed to delete child account");
      }

      const wasCurrentlyViewingDeletedAccount = isConnectedAccount && profile?.id === accountToManage.id;
      
      if (wasCurrentlyViewingDeletedAccount) {
        await resetToMainAccount();
      }

      fetchConnectedAccounts();
      const done = kidRemovedToast(accountToManage.name?.split(" ")[0] || "Their", data.moved || 0);
      toast.success(done.title, done.description ? { description: done.description } : undefined);
      setShowDeleteDialog(false);
    } catch (error: any) {
      toast.error("Error", {
        description: error.message || "Failed to delete child account. Please try again.",
      });
    } finally {
      setIsProcessing(false);
    }
  };

  // (Every hook goes above the early returns below: a hook after them ran
  // only once the profile had loaded, and React threw error #310, "Rendered
  // more hooks than during the previous render", on a fresh load.)
  // Pet settings asked for (old link, desktop menu) but no pet is paired: pair one
  useEffect(() => {
    if (showPetSettings && !isDevicesLoading && petStatusKnown && connectedDevices.length === 0 && !cachedPet) {
      setShowPetSettings(false);
      setPetSetupFromPet(false);
      setPetSetupOpen(true);
    }
  }, [showPetSettings, isDevicesLoading, petStatusKnown, connectedDevices.length, cachedPet, router]);

  // Session guard with early return
  if (sessionLoaded && !session) {
    return null;
  }

  if (loading || !user || !profile) {
    return (
      <div className="container px-4 pt-6 mx-auto max-w-md">
        <div className="flex items-center justify-center" style={{ minHeight: "60vh" }}>
          <LoadingSpinner />
        </div>
      </div>
    );
  }

  const hasPet = connectedDevices.length > 0 || cachedPet;

  return (
    <div className="classic-corners min-h-screen bg-white dark:bg-background">
      <div className="container px-4 pt-6 mx-auto max-w-md pb-[calc(82px+env(safe-area-inset-bottom)+1.5rem)] lg:pb-8">
        
        {/* Profile Card - Airbnb Style */}
        <Card className={cn(PROFILE_CARD_CLASS, "overflow-hidden")}>
          <CardContent className="px-5 py-6">
            <div className="flex items-center gap-3">
              {/* Left side: Avatar + Name */}
              <div className="flex-[0.85] flex flex-col items-center">
                {/* Avatar with QR Badge - Larger like Airbnb */}
                <div className="relative">
                  <div
                    className="w-28 h-28 rounded-full overflow-hidden cursor-pointer border-[3px] border-gray-200 dark:border-gray-600 shadow-lg"
                onClick={() => setShowAvatarSelector(true)}
              >
                {/* Plain <img> on the photo URL (like the family avatars) so the
                    browser's cached copy shows instantly when switching tabs;
                    next/image re-requested an optimized copy each visit. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={profile.avatar_url || cachedAvatar || "/placeholder.svg?height=112&width=112"}
                  alt={profile.name || "User"}
                  width={112}
                  height={112}
                  loading="eager"
                  decoding="async"
                  className="object-cover w-full h-full"
                />
                  </div>
                  {/* QR Code Badge - Green background with white QR */}
                  <button
                    onClick={() => setShowQrDialog(true)}
                    className="absolute bottom-0 right-0 w-9 h-9 bg-emerald-500 rounded-full flex items-center justify-center shadow-lg border-[3px] border-white dark:border-gray-800 hover:bg-emerald-600 transition-colors"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5">
                      <rect x="3" y="3" width="7" height="7" rx="1" />
                      <rect x="14" y="3" width="7" height="7" rx="1" />
                      <rect x="3" y="14" width="7" height="7" rx="1" />
                      <rect x="14" y="14" width="3" height="3" />
                      <rect x="18" y="14" width="3" height="3" />
                      <rect x="14" y="18" width="3" height="3" />
                      <rect x="18" y="18" width="3" height="3" />
                  </svg>
                  </button>
                </div>
                
                {/* Name + Username below avatar */}
                <div className="mt-4 text-center">
                  <div className="flex items-center gap-1 justify-center">
                    {/* Account Switcher */}
                {(connectedAccounts.length > 0 || cachedHasConnectedAccounts) ? (
                      <DropdownMenu open={switchMenu.open} onOpenChange={switchMenu.onOpenChange}>
                    <DropdownMenuTrigger asChild>
                          <button className="flex items-center gap-1 focus:outline-none">
                            <span className="text-2xl font-bold text-gray-900 dark:text-white">
                              {profile.name?.split(' ')[0] || profile.name}
                            </span>
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-gray-400 mt-1">
                          <path d="m6 9 6 6 6-6" />
                        </svg>
                      </button>
                    </DropdownMenuTrigger>
                        <DropdownMenuContent align="center" className="w-64 p-2">
                      {/* Primary Account */}
                      <DropdownMenuItem
                            disabled={switchMenu.locked}
                            onSelect={(e) => isConnectedAccount ? switchMenu.choose(e, null) : undefined}
                            className={`p-3 ${!isConnectedAccount ? "bg-muted" : "cursor-pointer"} ${switchMenu.rowClassName(user?.id)}`}
                      >
                        <div className="flex items-center justify-between w-full">
                          <div className="flex items-center">
                            <div className="w-6 h-6 mr-2 overflow-hidden rounded-full">
                              <Image
                                    src={mainAccountProfile?.avatar_url || "/placeholder.svg?height=24&width=24"}
                                    alt={mainAccountProfile?.name || "Main Account"}
                                width={24}
                                height={24}
                                className="object-cover"
                              />
                            </div>
                                <span>{mainAccountProfile?.name?.split(' ')[0] || "Main Account"} (You)</span>
                          </div>
                          <AccountSwitchRowStatus accountId={user?.id} selected={!isConnectedAccount} checkClassName="text-current" />
                        </div>
                      </DropdownMenuItem>

                      {/* Connected Accounts */}
                          {connectedAccounts.filter(a => a !== null).map((account) => (
                        <DropdownMenuItem
                          key={account.id}
                              disabled={switchMenu.locked}
                              onSelect={(e) => isConnectedAccount && profile?.id === account.id ? undefined : switchMenu.choose(e, account.id)}
                              className={`p-3 ${isConnectedAccount && profile?.id === account.id ? "bg-muted" : "cursor-pointer"} ${switchMenu.rowClassName(account.id)}`}
                        >
                          <div className="flex items-center justify-between w-full">
                            <div className="flex items-center">
                              <div className="w-6 h-6 mr-2 overflow-hidden rounded-full">
                                <Image
                                      src={account.avatar_url || "/placeholder.svg?height=24&width=24"}
                                  alt={account.name || "Account"}
                                  width={24}
                                  height={24}
                                  className="object-cover"
                                />
                              </div>
                              <span>{account.name}</span>
                            </div>
                            <div className="flex items-center">
                                  <AccountSwitchRowStatus accountId={account.id} selected={isConnectedAccount && profile?.id === account.id} checkClassName="text-current" />
                              {isRemoveMode && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-6 w-6 p-0 text-muted-foreground hover:text-destructive"
                                      onClick={(e) => { e.stopPropagation(); handleAccountAction(account); }}
                                >
                                  <X className="h-4 w-4" />
                                </Button>
                              )}
                            </div>
                          </div>
                        </DropdownMenuItem>
                      ))}

                      <DropdownMenuSeparator />

                          <DropdownMenuItem onClick={() => setShowAddAccountDialog(true)} className="p-3">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="mr-2">
                          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                          <circle cx="9" cy="7" r="4" />
                          <line x1="19" y1="8" x2="19" y2="14" />
                          <line x1="22" y1="11" x2="16" y2="11" />
                        </svg>
                        Add Account
                      </DropdownMenuItem>

                      {connectedAccounts.length > 0 && (
                        <DropdownMenuItem
                              onSelect={(e) => { e.preventDefault(); setIsRemoveMode(!isRemoveMode); }}
                              className="p-3 cursor-pointer"
                            >
                              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="mr-2 text-muted-foreground">
                            <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                            <circle cx="9" cy="7" r="4" />
                            <line x1="22" y1="11" x2="16" y2="11" />
                          </svg>
                              <span className={`text-muted-foreground ${isRemoveMode ? "font-bold" : ""}`}>
                            Remove Account
                          </span>
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : (
                      <span className="text-2xl font-bold text-gray-900 dark:text-white">
                        {profile.name?.split(' ')[0] || profile.name}
                      </span>
                          )}
                        </div>
                  <p className="text-sm text-gray-400 dark:text-gray-500 mt-0.5">
                    @{profile.username || "username"}
                  </p>
                        </div>
                        </div>
              
              {/* Right side: Stats - Airbnb style */}
              <div className="flex flex-col justify-center" style={{ width: '130px' }}>
                {/* Balance - Clickable to open wallet */}
                <div 
                  className="pb-3 border-b border-gray-100 dark:border-gray-800 cursor-pointer hover:opacity-80 transition-opacity"
                  onClick={() => router.push("/wallet")}
                >
                  <div className="flex items-baseline gap-1">
                    <div className="w-4 h-4 relative flex-shrink-0">
                        <Image
                          src="/images/bitcoin-logo.png"
                          alt="Bitcoin"
                          width={16}
                          height={16}
                          className="object-contain"
                        />
                      </div>
                    <span className="text-[22px] font-bold text-gray-900 dark:text-white leading-none">
                        {formatBalanceWithK(profile?.balance ?? cachedBalance ?? 0)}
                    </span>
                    <span className="text-sm text-gray-400 dark:text-gray-500 font-normal">
                      ${(() => {
                        const sats = profile?.balance ?? cachedBalance ?? 0;
                        const price = bitcoinPrice || 100000;
                        const usd = (sats / 100000000) * price;
                        return Math.round(usd);
                      })()}
                    </span>
                    </div>
                  <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">Balance</p>
                </div>
                
                {/* Fixes & Posts Row */}
                <div className="py-3 border-b border-gray-100 dark:border-gray-800 flex items-center gap-6">
                  <div>
                    <p className="text-[22px] font-bold text-gray-900 dark:text-white leading-none">
                      {profile?.fixed_issues_count || fixedIssuesCount || 0}
                    </p>
                    <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">Fixes</p>
                  </div>
                  <div>
                    <p className="text-[22px] font-bold text-gray-900 dark:text-white leading-none">
                      {postedIssuesCount === null ? (
                        <span className="inline-block h-[22px] w-6 rounded-md bg-muted animate-pulse align-top" aria-label="Loading" />
                      ) : (
                        postedIssuesCount
                      )}
                    </p>
                    <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">Posts</p>
                  </div>
                </div>
                
                {/* Connect Pet Row */}
                <div 
                  className="pt-3 cursor-pointer hover:opacity-80 transition-opacity"
                  onClick={() => {
                    if (hasPet) return setShowPetSettings(true);
                    setPetSetupFromPet(false);
                    setPetSetupOpen(true);
                  }}
                >
                  {!hasPet && isDevicesLoading && !petStatusKnown ? (
                    <div className="w-7 h-7 rounded-full bg-muted animate-pulse" aria-label="Loading" />
                  ) : hasPet ? (
                    <div className="w-7 h-7 bg-gradient-to-br from-purple-400 to-blue-500 rounded-full flex items-center justify-center">
                      {getPetIcon((connectedDevices[0]?.pet_type || cachedPet?.pet_type), 16)}
                    </div>
                  ) : (
                    <div className="w-7 h-7 bg-gray-300 dark:bg-gray-600 rounded-full flex items-center justify-center">
                      <Cat size={16} className="text-gray-500 dark:text-gray-400" />
                    </div>
                  )}
                  <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                    {hasPet ? (connectedDevices[0]?.pet_name || cachedPet?.pet_name || "Pet") : isDevicesLoading && !petStatusKnown ? "\u00a0" : "Connect Pet"}
                  </p>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Family Section Card */}
        <Card className={PROFILE_CARD_CLASS}>
          <CardContent className="p-4">
          <FamilySection 
            onAddAccount={() => setShowAddAccountDialog(true)} 
            cachedFamilyCount={cachedFamilyCount}
            addedMember={addedFamilyMember}
            embedded={true}
          />
        </CardContent>
      </Card>

        {/* Fixes to review and my fixes awaiting review: one row that opens the same sheet as Home */}
        {(reviewCount > 0 || waitingReviews.length > 0) && (
          <div className={cn(PROFILE_CARD_CLASS, "overflow-hidden animate-in fade-in duration-300")}>
            <ProfileMenuRow
              onClick={openReviews}
              icon={ClipboardCheck}
              label="Reviews"
              detail={reviewsSummary(reviewCount, waitingReviews.length)}
            />
          </div>
        )}

        {/* Menu - iOS-style grouped list, same width and surface as the cards above */}
        <nav aria-label="Account" className={cn(PROFILE_CARD_CLASS, "overflow-hidden")}>
          {/* Kids see their family too, read-only */}
          <ProfileMenuRow onClick={() => setProfileSheet("family")} icon={Home} label="Family" />
          <ProfileMenuRow onClick={() => setProfileSheet("groups")} icon={Users} label="Groups" />
          <ProfileMenuRow onClick={() => setProfileSheet("activity")} icon={Activity} label="Activity" />
          <ProfileMenuRow onClick={() => setProfileSheet("settings")} icon={Settings} label="Account" />
          {/* Admin (only for admin user), always last */}
          {user?.email === process.env.NEXT_PUBLIC_ADMIN_EMAIL && (
            <ProfileMenuRow href="/admin" icon={Shield} label="Admin" />
          )}
        </nav>

        {/* Log out - separate group, like iOS Settings' destructive actions */}
        <div className={cn(PROFILE_CARD_CLASS, "mb-0 overflow-hidden")}>
          <ProfileMenuRow onClick={() => signOut()} icon={LogOut} label="Log out" destructive />
        </div>

        {/* Dialogs */}
      <FamilySheet
        open={profileSheet === "family"}
        onOpenChange={(o) => setProfileSheet(o ? "family" : null)}
        onAddKid={() => {
          setAddKidMode(true);
          setShowAddAccountDialog(true);
        }}
      />
      <AccountSettingsSheet
        open={profileSheet === "settings"}
        onOpenChange={(o) => setProfileSheet(o ? "settings" : null)}
      />
      <ActivitySheet
        open={profileSheet === "activity"}
        onOpenChange={(o) => setProfileSheet(o ? "activity" : null)}
        userId={targetUserId || null}
      />
      <GroupsSheet
        open={profileSheet === "groups"}
        onOpenChange={(o) => setProfileSheet(o ? "groups" : null)}
        userId={targetUserId || null}
        // Kids don't create groups: no button while viewing as one
        onCreate={isConnectedAccount ? undefined : () => {
          createFromGroupsRef.current = true;
          setProfileSheet(null);
          setShowCreateGroupDialog(true);
        }}
        onFind={() => setFindGroupOpen(true)}
        onSelect={(g) => {
          setOpenGroup({ id: g.id, name: g.name });
          setGroupSheetOpen(true);
        }}
        refreshKey={groupsKey}
        showInvites={!isConnectedAccount}
        onJoined={() => setGroupsKey((k) => k + 1)}
      />
      <GroupSheet
        open={groupSheetOpen}
        onOpenChange={(o) => {
          setGroupSheetOpen(o);
          // Back to the list: its counts should match what was just showing
          if (!o) setGroupsKey((k) => k + 1);
        }}
        groupId={openGroup?.id ?? null}
        initialName={openGroup?.name}
        onChanged={() => setGroupsKey((k) => k + 1)}
        onFamily={() => {
          setGroupSheetOpen(false);
          setProfileSheet("family");
        }}
      />
      <PetSetupSheet
        open={petSetupOpen}
        onOpenChange={(o) => {
          setPetSetupOpen(o);
          if (!o) {
            setPetSetupFor(undefined);
          }
        }}
        fromPet={petSetupFromPet}
        forUserId={petSetupFor}
        onPaired={() => {
          setDevicesKey((k) => k + 1);
          // The pairing code keyboard can leave the page scrolled down (iOS);
          // land back at the top once the sheet and keyboard are gone.
          (document.activeElement as HTMLElement | null)?.blur?.();
          const toTop = () => window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
          toTop();
          setTimeout(toTop, 350);
        }}
      />
      <FindGroupSheet
        open={findGroupOpen}
        onOpenChange={setFindGroupOpen}
        onRequested={() => setGroupsKey((k) => k + 1)}
      />
      <PetSettingsSheet
        open={showPetSettings}
        onOpenChange={setShowPetSettings}
        device={(connectedDevices[0] as PetDevice) ?? null}
        balance={profile?.balance ?? cachedBalance ?? null}
        btcPrice={bitcoinPrice}
        onSaved={(updated) => {
          setConnectedDevices((devices) => devices.map((d, i) => (i === 0 ? { ...d, ...updated } : d)));
          const petData = { pet_type: updated.pet_type, pet_name: updated.pet_name };
          setCachedPet(petData);
          try {
            if (targetUserId) localStorage.setItem(`${CACHE_KEYS.PET}_${targetUserId}`, JSON.stringify({ pet: petData, timestamp: Date.now() }));
          } catch {}
        }}
        onUnpaired={() => {
          setConnectedDevices([]);
          setCachedPet(null);
          try {
            if (targetUserId) localStorage.setItem(`${CACHE_KEYS.PET}_${targetUserId}`, JSON.stringify({ pet: null, timestamp: Date.now() }));
          } catch {}
        }}
      />
      <AvatarSelector
        isOpen={showAvatarSelector}
        onOpenChange={setShowAvatarSelector}
      />
        
      <AddConnectedAccountDialog
        startWithChildForm={addKidMode}
        open={showAddAccountDialog}
        onOpenChange={(o) => {
          setShowAddAccountDialog(o);
          if (!o && addKidMode) {
            // Back to the Family sheet, where the new kid now shows
            setAddKidMode(false);
            setProfileSheet("family");
          }
        }}
        onAccountAdded={(addedProfile) => {
          fetchConnectedAccounts();
          if (addedProfile) {
            setAddedFamilyMember(addedProfile);
          }
        }}
      />
        
      <CreateGroupDialog
        open={showCreateGroupDialog}
        onOpenChange={(o) => {
          setShowCreateGroupDialog(o);
          // Cancelled after "+" on the Groups sheet: back to the list
          if (!o && createFromGroupsRef.current) setProfileSheet("groups");
          if (!o) createFromGroupsRef.current = false;
        }}
        userId={activeUserId || user.id}
        onSuccess={(newGroup) => {
          createFromGroupsRef.current = false;
          setShowCreateGroupDialog(false);
          toast.success("Group Created", {
            description: "Your new group has been created successfully.",
          });
          // Open it over the Groups sheet, which now lists it
          setGroupsKey((k) => k + 1);
          setProfileSheet("groups");
          setOpenGroup({ id: newGroup.id, name: newGroup.name });
          setGroupSheetOpen(true);
        }}
      />

      {/* Delete Child Account Dialog */}
      <Dialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
          <DialogContent className="rounded-2xl">
          <DialogHeader>
              <DialogTitle className="text-destructive">Delete Child Account</DialogTitle>
            <DialogDescription asChild>
                <div className="space-y-1">
                  {deletePreview ? (
                    <>
                      {kidRemovalLines(deletePreview).map((line) => (
                        <p key={line}>{line}</p>
                      ))}
                      {kidRemovalBlocker(deletePreview) && <p className="font-medium text-destructive">{kidRemovalBlocker(deletePreview)}</p>}
                    </>
                  ) : (
                    <p>This deletes {accountToManage?.name}&apos;s account. Their sats go to you.</p>
                  )}
                </div>
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end space-x-2">
              <Button variant="outline" onClick={() => setShowDeleteDialog(false)} disabled={isProcessing}>
              Cancel
            </Button>
              <Button variant="destructive" onClick={handleDeleteChildAccount} disabled={isProcessing || (!!deletePreview && !!kidRemovalBlocker(deletePreview))}>
                {isProcessing ? "Deleting..." : "Delete Account"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Disconnect Account Dialog */}
        <Dialog open={showDisconnectDialog} onOpenChange={setShowDisconnectDialog}>
          <DialogContent className="rounded-2xl">
          <DialogHeader>
            <DialogTitle>Disconnect Account</DialogTitle>
            <DialogDescription>
                This will remove {accountToManage?.name} from your connected accounts. They will still have their own account.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end space-x-2">
              <Button variant="outline" onClick={() => setShowDisconnectDialog(false)} disabled={isProcessing}>
              Cancel
            </Button>
            <Button onClick={handleDisconnectAccount} disabled={isProcessing}>
                {isProcessing ? "Disconnecting..." : "Disconnect Account"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* User QR Code Modal */}
        <UserQRModal open={showQrDialog} onOpenChange={setShowQrDialog} />
    </div>
                  </div>
  );
}
