"use client"

/**
 * Setting up a Satoshi Pet, as one sheet over the profile that steps forward:
 * intro, choose the pet, name it, then pair it. Pairing (get the pet online,
 * enter its code) opens ConnectPetSheet on top. The back arrow steps back;
 * the X closes the whole thing.
 *
 * Opened with fromPet (the pet's own Wi-Fi page sent the phone here), the
 * pet is already online: it skips the intro and opens pairing as soon as the
 * pet has a name.
 */

import { useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { Check, ChevronLeft, Gamepad2, HandCoins, Loader2, Package, User, UserPlus, Wifi } from "lucide-react"
import { BottomSheet, BottomSheetContent } from "@/components/ui/bottom-sheet"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import { PetIcon } from "@/components/icons/pet-icon"
import { useAuth } from "@/components/auth-provider"
import { ConnectPetSheet, PAIRING_CODE_LENGTH, cleanPairingCode } from "@/components/connect-pet-sheet"
import { PET_TYPES, isPetType, type PetType } from "@/lib/pet-types"
import { SATOSHI_PET_STORE_URL } from "@/lib/pet-order-constants"
import { cn } from "@/lib/utils"
import { FirstJobStep } from "@/components/first-job-step"
import { SheetCornerButton, SheetHeader } from "./profile-sheets/sheet-header"
import { usePetScanHeartbeat } from "@/lib/pet-scan-heartbeat"

type Step = "intro" | "who" | "choose" | "name" | "pair" | "done" | "job"

const TITLES: Record<Step, string> = {
  intro: "Satoshi Pet",
  who: "Who's this pet for?",
  choose: "Choose your pet",
  name: "Name your pet",
  pair: "Connect your pet",
  done: "All set!",
  job: "Their first job",
}

/** Whose pet it becomes: the signed-in account, a kid already linked, a new
 * kid, or nobody picked yet (no obvious default: they must tap someone) */
type Owner = { kind: "me" } | { kind: "kid"; id: string; name: string } | { kind: "new" } | { kind: "none" }

/** A kid's current pet, as shown under their name ("Has Skippy") */
type KidPet = { name: string }

/** The pet an account already has, from register's 409 HAS_PET */
type ReplaceAsk = { petName: string; petType: string | null; lastSeenAt: string | null; whose: string | null }

// A pet that hasn't checked in for this long is probably off, or this same
// pet wiped and being set up again
const QUIET_PET_MS = 60 * 60 * 1000
// After this long hatching, the parent can move on (the pet hatches when it's back)
const HATCH_MOVE_ON_SECS = 60

/** "Dec 3", or the time if it was today */
function lastSeenLabel(iso: string) {
  const d = new Date(iso)
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

// A new kid's picture, from the same gallery as Family > Add kid, matched to
// the pet where there's one that fits
const KID_AVATAR: Partial<Record<PetType, string>> = {
  fox: "/images/avatars/ghibli-1.png",
  rabbit: "/images/avatars/ghibli-2.png",
  owl: "/images/avatars/ghibli-3.png",
  cat: "/images/avatars/ghibli-4.png",
  bear: "/images/avatars/ghibli-6.png",
}
const DEFAULT_KID_AVATAR = "/images/avatars/ghibli-5.png"

const firstName = (name: string | null | undefined) => (name || "").trim().split(/\s+/)[0] || ""

/** Last known parents in this user's family: "Who's this pet for?" shows at
 * once on the next setup while the family reloads behind it */
const parentsCacheKey = (userId: string) => `ganamos_family_parents_${userId}`
function readCachedParents(userId: string | undefined): string[] | null {
  if (!userId) return null
  try {
    const ids = JSON.parse(localStorage.getItem(parentsCacheKey(userId)) || "null")
    return Array.isArray(ids) && ids.every((i) => typeof i === "string") ? ids : null
  } catch {
    return null
  }
}
function cacheParents(userId: string | undefined, ids: string[]) {
  if (!userId) return
  try {
    localStorage.setItem(parentsCacheKey(userId), JSON.stringify(ids))
  } catch {
    // private mode: no cache, just the usual wait
  }
}

/**
 * The egg while the pet hatches on the device, then the pet coming out.
 * Waiting: the egg rocks now and then (more often as it goes on) and a crack
 * creeps out from the middle, around the egg, with smaller cracks branching
 * off it. Hatched: the egg splits along the crack, the halves fly apart and
 * fade with a few bits of shell, and the pet pops out of it.
 */
const EGG = "M60 8 C92 8 110 60 110 88 C110 116 88 132 60 132 C32 132 10 116 10 88 C10 60 28 8 60 8 Z"
// The split, a zigzag around the middle: from the centre out each way
const CRACK_RIGHT = "M60 72 L73 84 L86 72 L99 84 L112 72"
const CRACK_LEFT = "M60 72 L47 84 L34 72 L21 84 L8 72"
const ZIG = "8,72 21,84 34,72 47,84 60,72 73,84 86,72 99,84 112,72"
// Smaller cracks off the split, each starting once the crack is that far along
const BRANCHES: Array<{ d: string; from: number }> = [
  { d: "M47 84 L43 95 L49 104", from: 0.3 },
  { d: "M86 72 L90 61 L84 52", from: 0.45 },
  { d: "M73 84 L79 97", from: 0.6 },
  { d: "M34 72 L29 60 L34 50", from: 0.72 },
  { d: "M99 84 L96 96 L101 106", from: 0.85 },
]
// Bits of shell thrown out when it breaks: where they start, and where they go
const SHARDS = [
  { x: 30, y: 74, dx: -46, dy: -30, r: -120 },
  { x: 52, y: 70, dx: -18, dy: -56, r: 80 },
  { x: 70, y: 70, dx: 20, dy: -60, r: -60 },
  { x: 92, y: 74, dx: 48, dy: -26, r: 140 },
  { x: 40, y: 84, dx: -40, dy: 26, r: 60 },
  { x: 82, y: 84, dx: 42, dy: 30, r: -90 },
]

function HatchScene({ hatched, progress, petType }: { hatched: boolean; progress: number; petType: string }) {
  // Ease in: slow at first, then the crack hurries along
  const p = Math.min(1, Math.max(0, progress))
  const grown = (from: number) => Math.min(1, Math.max(0, (p - from) / 0.2))
  const crackLine = (d: string, amount: number, key: string) =>
    amount > 0 && (
      <g key={key}>
        <path
          d={d}
          pathLength={1}
          fill="none"
          stroke="#2e1065"
          strokeOpacity="0.85"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray="1"
          strokeDashoffset={1 - amount}
          style={{ transition: "stroke-dashoffset 1.2s ease-out" }}
        />
        {/* A light edge under the crack, so it reads as cut into the shell */}
        <path
          d={d}
          transform="translate(0.8 1.2)"
          pathLength={1}
          fill="none"
          stroke="white"
          strokeOpacity="0.35"
          strokeWidth="1"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray="1"
          strokeDashoffset={1 - amount}
          style={{ transition: "stroke-dashoffset 1.2s ease-out" }}
        />
      </g>
    )
  const shell = (
    <>
      <path d={EGG} fill="url(#hatch-egg-fill)" />
      <ellipse cx="44" cy="40" rx="12" ry="20" fill="white" opacity="0.22" transform="rotate(-20 44 40)" />
    </>
  )
  // Rocks more often as the crack grows
  const rockSecs = (2.6 - 1.4 * p).toFixed(2)
  return (
    <div className="relative mx-auto h-40 w-36" aria-hidden="true">
      <svg viewBox="0 0 120 140" className="absolute inset-0 h-full w-full overflow-visible">
        <defs>
          <linearGradient id="hatch-egg-fill" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#ddd6fe" />
            <stop offset="55%" stopColor="#a78bfa" />
            <stop offset="100%" stopColor="#60a5fa" />
          </linearGradient>
          <clipPath id="hatch-top">
            <polygon points={`0,0 120,0 ${ZIG.split(" ").reverse().join(" ")}`} />
          </clipPath>
          <clipPath id="hatch-bottom">
            <polygon points={`${ZIG} 120,140 0,140`} />
          </clipPath>
        </defs>
        {!hatched ? (
          <g
            className="motion-safe:animate-[egg-wiggle_var(--rock)_ease-in-out_infinite]"
            style={{ transformOrigin: "60px 132px", ["--rock" as string]: `${rockSecs}s` }}
          >
            {shell}
            {crackLine(CRACK_RIGHT, p, "r")}
            {crackLine(CRACK_LEFT, p, "l")}
            {BRANCHES.map((b, i) => crackLine(b.d, grown(b.from), `b${i}`))}
          </g>
        ) : (
          <>
            <g clipPath="url(#hatch-top)" className="animate-[shell-top-off_700ms_ease-out_forwards]" style={{ transformOrigin: "60px 72px" }}>
              {shell}
            </g>
            <g clipPath="url(#hatch-bottom)" className="animate-[shell-bottom-off_700ms_ease-in_forwards]" style={{ transformOrigin: "60px 90px" }}>
              {shell}
            </g>
            {SHARDS.map((s, i) => (
              <polygon
                key={i}
                points={`${s.x},${s.y - 4} ${s.x + 5},${s.y + 3} ${s.x - 4},${s.y + 4}`}
                fill="#c4b5fd"
                className="animate-[shard-fly_650ms_ease-out_forwards]"
                style={{
                  transformOrigin: `${s.x}px ${s.y}px`,
                  ["--dx" as string]: `${s.dx}px`,
                  ["--dy" as string]: `${s.dy}px`,
                  ["--rot" as string]: `${s.r}deg`,
                }}
              />
            ))}
          </>
        )}
      </svg>
      {hatched && (
        <div className="absolute inset-0 flex items-center justify-center opacity-0 animate-[pet-emerge_600ms_ease-out_300ms_forwards]">
          <StarBurst />
          <PetCircle type={petType} sway />
        </div>
      )}
    </div>
  )
}

// "..." with the dots coming on one after another: something is happening
function WaitingDots() {
  return (
    <span className="inline-block">
      {[0, 1, 2].map((i) => (
        <span key={i} className="motion-safe:animate-[dot-wait_1.4s_ease-in-out_infinite]" style={{ animationDelay: `${i * 0.2}s` }}>
          .
        </span>
      ))}
    </span>
  )
}

// Stars and hearts that fly out from the pet's circle and fade, over and over
const STAR_PATH = "M12 0 L14.5 9.5 L24 12 L14.5 14.5 L12 24 L9.5 14.5 L0 12 L9.5 9.5 Z"
const HEART_PATH = "M12 21s-7.5-4.6-10-9.3C.4 8.5 2.3 4 6.4 4c2.3 0 3.9 1.3 5.6 3.4C13.7 5.3 15.3 4 17.6 4c4.1 0 6 4.5 4.4 7.7C19.5 16.4 12 21 12 21z"
const STARS = Array.from({ length: 14 }, (_, i) => {
  const a = (i / 14) * Math.PI * 2 + (i % 2 ? 0.22 : 0)
  const far = i % 2 ? 100 : 118
  const heart = i % 3 === 1
  return {
    sx: Math.cos(a) * 50,
    sy: Math.sin(a) * 50,
    dx: Math.cos(a) * far,
    dy: Math.sin(a) * far,
    heart,
    size: heart ? 18 : i % 3 === 0 ? 20 : 14,
    color: heart ? ["#f472b6", "#fb7185"][i % 2] : ["#fde68a", "#c4b5fd", "#ffffff", "#93c5fd"][i % 4],
    rot: heart ? (i % 2 ? "-18deg" : "18deg") : "90deg",
    delay: (i * 0.29) % 2.4,
  }
})

function StarBurst() {
  return (
    <div className="pointer-events-none absolute left-1/2 top-1/2 motion-reduce:hidden" aria-hidden="true">
      {STARS.map((st, i) => (
        <svg
          key={i}
          viewBox="0 0 24 24"
          width={st.size}
          height={st.size}
          className="absolute opacity-0 animate-[star-burst_2.4s_ease-out_infinite]"
          style={{
            left: -st.size / 2,
            top: -st.size / 2,
            animationDelay: `${0.6 + st.delay}s`,
            ["--sx" as string]: `${st.sx}px`,
            ["--sy" as string]: `${st.sy}px`,
            ["--dx" as string]: `${st.dx}px`,
            ["--dy" as string]: `${st.dy}px`,
            ["--rot" as string]: st.rot,
          }}
        >
          <path d={st.heart ? HEART_PATH : STAR_PATH} fill={st.color} />
        </svg>
      ))}
    </div>
  )
}

function PetCircle({ type, children, sway }: { type: string; children?: React.ReactNode; sway?: boolean }) {
  return (
    <div className="relative mx-auto h-32 w-32">
      {children}
      <div className="relative z-10 flex h-32 w-32 items-center justify-center rounded-full bg-gradient-to-br from-purple-400 to-blue-500">
        <span className={sway ? "motion-safe:animate-[pet-sway_4s_ease-in-out_infinite]" : undefined}>
          <PetIcon type={type} size={80} color="white" strokeWidth={1.5} />
        </span>
      </div>
    </div>
  )
}

export function PetSetupSheet({
  open,
  onOpenChange,
  fromPet = false,
  pairCode,
  forUserId,
  onPaired,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Sent here from the pet's Wi-Fi page: it's online already */
  fromPet?: boolean
  /** The pet's code from its QR code (/pet/CODE): pairs without typing it */
  pairCode?: string
  /** Pick this kid first on "Who's this pet for?" (the one being viewed) */
  forUserId?: string
  /** A pet was paired: reload it on the profile */
  onPaired: () => void
}) {
  const { activeUserId, user, profile, accountResolved, connectedAccounts, connectedAccountsLoaded, fetchConnectedAccounts } = useAuth()
  // Acting as themselves, a parent says who the pet is for; viewing as a kid,
  // it's that kid's
  const asksWho = !activeUserId
  const [owner, setOwner] = useState<Owner>({ kind: "me" })
  const [kidName, setKidName] = useState("")
  // A new kid made on an earlier try (a retry mustn't make a second one)
  const createdKid = useRef<{ name: string; id: string } | null>(null)
  const [pairedFor, setPairedFor] = useState<string | null>(null)
  const [pairedKidId, setPairedKidId] = useState<string | null>(null)
  // After pairing a kid's pet: it hatches on the device at its next check-in.
  // The egg here rocks until then; hatched once the device has checked in.
  const [pairedDevice, setPairedDevice] = useState<{ id: string; at: string } | null>(null)
  const [hatched, setHatched] = useState(false)
  const [hatchSecs, setHatchSecs] = useState(0)
  // "Create another job" after the first one: the title stops saying "first"
  const [moreJobs, setMoreJobs] = useState(false)
  // Linked accounts, kids first: a co-parent can be linked too, and goes at
  // the bottom with "Me". Who's a parent comes from the family (null until
  // it has loaded; [] if it couldn't).
  const [parentIds, setParentIds] = useState<string[] | null>(null)
  // The list needs the linked accounts too (older callers don't say: loaded)
  const accountsReady = connectedAccountsLoaded !== false
  const listReady = parentIds !== null && accountsReady
  const linked = (connectedAccounts || []).filter((a) => a && a.id !== user?.id)
  const kids = linked.filter((a) => !parentIds?.includes(a.id))
  const otherParents = linked.filter((a) => parentIds?.includes(a.id))
  // Set once they tap someone: from then on the default never changes it
  const pickedFor = useRef(false)
  const [step, setStep] = useState<Step>("intro")
  const [petType, setPetType] = useState<PetType>("cat")
  const [petName, setPetName] = useState("")
  const [code, setCode] = useState("")
  const [showPair, setShowPair] = useState(false)
  const [isConnecting, setIsConnecting] = useState(false)
  const [codeError, setCodeError] = useState<string | null>(null)
  const [replaceAsk, setReplaceAsk] = useState<ReplaceAsk | null>(null)
  // Each kid's pet, so the list can say who has one (and not default to them).
  // Only from /api/device/list, which checks the kid is this parent's.
  const [kidPets, setKidPets] = useState<Record<string, KidPet | null>>({})
  const [petsChecked, setPetsChecked] = useState(false)
  const autoOpenedPair = useRef(false)
  // "Pair my pet" looks for the pet for a moment first (button spinning), so
  // a pet that's already online opens straight on the code instead of
  // flashing the Wi-Fi steps; otherwise the Wi-Fi steps show and keep
  // watching for it as before.
  const [checkingPet, setCheckingPet] = useState(false)
  const [petSeen, setPetSeen] = useState(false)
  const checkRun = useRef(0)
  // iOS only opens the keyboard for a focus made during a tap. "Pair my pet"
  // focuses this hidden field as it's tapped; when the pairing sheet then
  // opens on the code step it moves focus to the code field and the keyboard
  // stays up (no extra tap). On the Wi-Fi steps focus leaves it and it closes.
  const keyboardKeeperRef = useRef<HTMLInputElement>(null)

  // Start over each time it opens
  useEffect(() => {
    if (!open) return
    setStep(fromPet || pairCode ? (asksWho ? "who" : "choose") : "intro")
    setPetType("cat")
    setPetName("")
    setCode(pairCode ? cleanPairingCode(pairCode) : "")
    setOwner(asksWho ? { kind: "none" } : { kind: "me" })
    setKidName("")
    setPairedFor(null)
    setCodeError(null)
    setReplaceAsk(null)
    setMoreJobs(false)
    autoOpenedPair.current = false
    pickedFor.current = false
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, fromPet, pairCode])

  useEffect(() => {
    if (!open || !asksWho) return
    let live = true
    // Last time's answer shows the list at once; the fresh one replaces it
    const cached = readCachedParents(user?.id)
    setParentIds(cached)
    // A slow answer doesn't hold the list up for long
    const giveUp = setTimeout(() => live && setParentIds((p) => p ?? []), 4000)
    // Only who's a parent: much lighter than the whole family page
    fetch("/api/family?only=roles", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!live) return
        if (!json) {
          setParentIds((p) => p ?? [])
          return
        }
        const members = (json?.family?.members || []) as Array<{ id: string; role: string }>
        const ids = members.filter((m) => m.role === "parent").map((m) => m.id)
        cacheParents(user?.id, ids)
        setParentIds(ids)
      })
      .catch(() => live && setParentIds((p) => p ?? []))
    return () => {
      live = false
      clearTimeout(giveUp)
    }
  }, [open, asksWho, user?.id])

  // Dev only: how long until the parent can pick who it's for
  useEffect(() => {
    if (process.env.NODE_ENV === "production" || !open || !asksWho || !listReady || typeof performance === "undefined") return
    console.debug(`[pet-setup] "Who's this pet for?" ready ${Math.round(performance.now())} ms after navigation start`)
  }, [open, asksWho, listReady])

  // Each kid's pet, once the kids are known
  const kidIdsKey = !listReady ? null : kids.map((k) => k.id).join(",")
  useEffect(() => {
    if (!open || !asksWho || kidIdsKey === null) return
    const ids = kidIdsKey ? kidIdsKey.split(",") : []
    let live = true
    setPetsChecked(false)
    if (!ids.length) {
      setPetsChecked(true)
      return
    }
    // A slow answer doesn't hold the default up for long
    const giveUp = setTimeout(() => live && setPetsChecked(true), 4000)
    Promise.all(
      ids.map(async (id): Promise<[string, KidPet | null]> => {
        try {
          const res = await fetch(`/api/device/list?activeUserId=${encodeURIComponent(id)}`, { cache: "no-store" })
          const json = res.ok ? await res.json() : null
          const pet = ((json?.devices || []) as Array<{ pet_name?: string | null }>).find((d) => d?.pet_name)
          return [id, pet?.pet_name ? { name: pet.pet_name } : null]
        } catch {
          return [id, null]
        }
      }),
    ).then((entries) => {
      if (!live) return
      setKidPets(Object.fromEntries(entries))
      setPetsChecked(true)
    })
    return () => {
      live = false
      clearTimeout(giveUp)
    }
  }, [open, asksWho, kidIdsKey])

  // Never a parent by default: the kid being viewed; else the one kid
  // without a pet; with no kids, a new kid; otherwise nobody, so they tap
  // who it's for. Follows the list as it loads, until they tap someone.
  const viewedKid = kids.find((k) => k.id === forUserId)
  const petless = kids.filter((k) => !kidPets[k.id])
  const defaultKid = viewedKid || (petsChecked && petless.length === 1 ? petless[0] : undefined)
  const defaultKey = defaultKid ? defaultKid.id : kids.length ? "none" : "new"
  useEffect(() => {
    // Only on this step: once they've moved on, who it's for is settled
    if (!open || !asksWho || step !== "who" || pickedFor.current || !listReady) return
    const kid = kids.find((k) => k.id === defaultKey)
    setOwner(kid ? { kind: "kid", id: kid.id, name: kid.name || kid.username || "" } : defaultKey === "new" ? { kind: "new" } : { kind: "none" })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, asksWho, defaultKey, listReady, step])

  // The kid's name field: kept in view above the docked Continue while the
  // keyboard is up (the sheet rests on the keyboard; this scrolls inside it)
  const scrollRef = useRef<HTMLDivElement>(null)
  const kidFieldRef = useRef<HTMLDivElement>(null)
  const kidNameRef = useRef<HTMLInputElement>(null)
  const revealKidField = () => {
    const reveal = () => {
      const box = scrollRef.current
      const field = kidFieldRef.current
      if (!box || !field || document.activeElement !== kidNameRef.current) return
      const b = box.getBoundingClientRect()
      const f = field.getBoundingClientRect()
      const pad = 12
      if (f.bottom > b.bottom - pad) box.scrollTop += f.bottom - b.bottom + pad
      else if (f.top < b.top + pad) box.scrollTop -= b.top + pad - f.top
    }
    // Now, and again as the keyboard finishes opening and the sheet settles
    reveal()
    for (const ms of [100, 300, 600]) setTimeout(reveal, ms)
    const vv = window.visualViewport
    if (vv) {
      const onResize = () => reveal()
      vv.addEventListener("resize", onResize)
      kidNameRef.current?.addEventListener("blur", () => vv.removeEventListener("resize", onResize), { once: true })
    }
  }

  // The pet shows its egg while this setup is open for its code, and goes
  // back to its QR code when it closes (lib/pet-scan-heartbeat.ts). Done
  // once paired: the pet has moved on from its code by then.
  const scanCode = pairCode ? cleanPairingCode(pairCode) : null
  usePetScanHeartbeat(scanCode, open && step !== "job" && !(step === "done" && pairedKidId !== null))

  const PET_CHECK_MS = 1500
  const openPair = async () => {
    const run = ++checkRun.current
    setCheckingPet(true)
    const started = Date.now()
    let seen = false
    while (Date.now() - started < PET_CHECK_MS) {
      try {
        const res = await fetch("/api/device/nearby", { cache: "no-store" })
        const data = res.ok ? await res.json() : null
        if (data?.waiting) {
          seen = true
          break
        }
      } catch {
        // offline for a moment: the Wi-Fi steps will keep looking
      }
      if (run !== checkRun.current) return
      await new Promise((r) => setTimeout(r, 400))
    }
    if (run !== checkRun.current) return
    setCheckingPet(false)
    setPetSeen(seen)
    setShowPair(true)
  }

  // Closing the setup sheet drops a check that's still going
  useEffect(() => {
    if (!open) {
      checkRun.current++
      setCheckingPet(false)
    }
  }, [open])

  // From the pet: it's online, so go straight to the code once it has a name
  useEffect(() => {
    if (open && fromPet && !pairCode && step === "pair" && !autoOpenedPair.current) {
      autoOpenedPair.current = true
      void openPair()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, fromPet, step])

  // Watch the pet's check-ins after pairing. The first one starts the hatch
  // on its screen; the pet checks in again as soon as the hatch has played
  // (firmware 0.1.13), and that second check-in means it hatched. A pet on
  // older firmware only checks in again at its next poll, so 90 s after the
  // first one counts as hatched too.
  const HATCH_FALLBACK_MS = 90000
  useEffect(() => {
    if (!open || step !== "done" || hatched || !pairedDevice || !pairedKidId) return
    let stopped = false
    const startedAt = Date.now()
    let firstSeen: { at: number; when: number } | null = null
    const tick = setInterval(() => setHatchSecs(Math.floor((Date.now() - startedAt) / 1000)), 1000)
    const poll = async () => {
      while (!stopped) {
        await new Promise((r) => setTimeout(r, 3000))
        if (stopped) return
        try {
          const res = await fetch(`/api/device/list?activeUserId=${encodeURIComponent(pairedKidId)}`, { cache: "no-store" })
          const data = res.ok ? await res.json() : null
          const device = (data?.devices || []).find((d: { id: string }) => d.id === pairedDevice.id)
          const seen = device?.last_seen_at ? Date.parse(device.last_seen_at) : 0
          if (!firstSeen && seen > Date.parse(pairedDevice.at)) {
            firstSeen = { at: seen, when: Date.now() }
          } else if (firstSeen && (seen > firstSeen.at || Date.now() - firstSeen.when > HATCH_FALLBACK_MS)) {
            if (!stopped) setHatched(true)
            return
          }
        } catch {
          // offline for a moment: keep looking
        }
      }
    }
    void poll()
    return () => {
      stopped = true
      clearInterval(tick)
    }
  }, [open, step, hatched, pairedDevice, pairedKidId])

  /** The account the pet goes to (making the new kid first if need be), or null */
  const resolveOwner = async (): Promise<{ id: string; name: string | null } | null> => {
    if (!asksWho) return { id: activeUserId || user?.id || "", name: null }
    if (owner.kind === "none") return null
    if (owner.kind === "me") return { id: user?.id || "", name: null }
    if (owner.kind === "kid") return { id: owner.id, name: owner.name }
    const name = kidName.trim()
    if (createdKid.current && createdKid.current.name === name) return { id: createdKid.current.id, name }
    const res = await fetch("/api/child-account", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: name, avatarUrl: KID_AVATAR[petType] || DEFAULT_KID_AVATAR }),
    })
    const result = await res.json().catch(() => ({}))
    const id = result?.profile?.id as string | undefined
    if (!res.ok || !id) {
      toast.error("Couldn't add your kid", { description: result?.error || "Please try again." })
      return null
    }
    createdKid.current = { name, id }
    void fetchConnectedAccounts?.()
    return { id, name }
  }

  /** Pair the pet; `as` pairs it under another name and animal (setting a quiet pet up again) */
  const connect = async (replace = false, as?: { name: string; type: PetType }) => {
    const name = (as?.name ?? petName).trim()
    const type = as?.type ?? petType
    if (code.length !== PAIRING_CODE_LENGTH || !name) return
    // Whose pet this becomes isn't known until a restored "viewing as"
    // account is verified
    if (user && !accountResolved) {
      toast.error("One moment", { description: "Still loading your account. Please try again." })
      return
    }
    setIsConnecting(true)
    setCodeError(null)
    // Hatching a kid's pet from its QR code: go straight to the egg while the
    // pairing is sent, rather than leave the button spinning. If it fails,
    // it's back to the name step with the reason. Not for a kid who already
    // has a pet: that asks about replacing it first, so the egg would only
    // flash and go.
    const hatchFor =
      pairCode && !showPair && asksWho
        ? owner.kind === "kid" ? (kidPets[owner.id] ? null : owner.name) : owner.kind === "new" ? kidName.trim() : null
        : null
    const early = !!hatchFor
    if (early) {
      setPairedFor(firstName(hatchFor))
      setPairedKidId(null)
      setPairedDevice(null)
      setHatched(false)
      setHatchSecs(0)
      setStep("done")
    }
    let paired = false
    let target: { id: string; name?: string | null } | null | undefined
    const startedAt = Date.now()
    const onRegistered = (result: { deviceId?: string; pairedAt?: string; message?: string }) => {
      if (!target) return
      paired = true
      setReplaceAsk(null)
      setShowPair(false)
      setCodeError(null)
      onPaired()
      if (target.name) {
        // For a kid: say so, and offer their first job
        setPairedFor(firstName(target.name))
        setPairedKidId(target.id)
        setPairedDevice(result.deviceId && result.pairedAt ? { id: result.deviceId, at: result.pairedAt } : null)
        setHatched(!result.deviceId || !result.pairedAt)
        setHatchSecs(0)
        setStep("done")
      } else {
        toast.success("Pet connected!", { description: result.message || `${name} has been connected successfully!` })
        onOpenChange(false)
      }
    }
    // The pairing can be saved and the reply still lost (the phone's network
    // changes as the pet leaves its setup Wi-Fi, a dropped connection). The
    // code is used up by then, so look for the pet itself before saying it failed.
    const pairedAnyway = async (): Promise<boolean> => {
      if (!target?.id) return false
      try {
        const res = await fetch(`/api/device/list?activeUserId=${encodeURIComponent(target.id)}`, { cache: "no-store" })
        if (!res.ok) return false
        const json = await res.json()
        const devices = (json?.devices || []) as Array<{
          id: string
          pet_name?: string
          status?: string
          created_at?: string
          pairing_code?: string
        }>
        // This pet: still holding this code, or holding it as the pet stores
        // it once linked (LINK-<sha256(id:code)>). Once the pet has used the
        // code up (USED-<random>) only a pet made by this very tap counts.
        const submitted = code.toUpperCase()
        const linkOf = async (id: string) => {
          const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${id}:${submitted}`)))
          return `LINK-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`
        }
        const madeNow = (t?: string) => !!t && new Date(t).getTime() > startedAt - 30 * 1000
        let dev: (typeof devices)[number] | undefined
        for (const d of devices) {
          if (d.pet_name !== name || d.status !== "paired") continue
          const stored = d.pairing_code || ""
          if (
            stored === submitted ||
            (stored.startsWith("LINK-") && stored === (await linkOf(d.id))) ||
            (stored.startsWith("USED-") && madeNow(d.created_at))
          ) {
            dev = d
            break
          }
        }
        if (!dev) return false
        onRegistered({ deviceId: dev.id, pairedAt: dev.created_at })
        return true
      } catch {
        return false
      }
    }
    try {
      target = await resolveOwner()
      if (!target?.id) return
      let response: Response
      let result: any
      try {
        response = await fetch("/api/device/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            deviceCode: code.toUpperCase(),
            petName: name,
            petType: type,
            targetUserId: target.id,
            replace,
          }),
        })
        result = await response.json()
      } catch {
        if (!(await pairedAnyway())) toast.error("Couldn't connect", { description: "Please try again." })
        return
      }
      if (result.success) {
        onRegistered(result)
      } else if (response.status === 409 && result.code === "HAS_PET") {
        // Each account has one pet: confirm before replacing it, saying whose
        const whose = target.name
          ? firstName(target.name)
          : !asksWho
            ? firstName(linked.find((a) => a.id === target?.id)?.name) || null
            : null
        setReplaceAsk({
          petName: result.existingPetName || "your current pet",
          petType: typeof result.existingPetType === "string" ? result.existingPetType : null,
          lastSeenAt: typeof result.existingLastSeenAt === "string" ? result.existingLastSeenAt : null,
          whose,
        })
        if (pairCode) {
          setPetSeen(true)
          setShowPair(true)
        }
      } else if (response.status === 400 || response.status === 409) {
        // Wrong code, or a pet that's someone else's: say so under the field
        setReplaceAsk(null)
        setCodeError(
          pairCode && result.code === "CODE_NOT_SEEN"
            ? "Your pet may have fallen asleep. Press its button to wake it, then tap Connect."
            : result.error || "That code didn't work. Check the pet's screen and try again.",
        )
        if (pairCode) {
          setPetSeen(true)
          setShowPair(true)
        }
      } else if (!(await pairedAnyway())) {
        setReplaceAsk(null)
        toast.error("Couldn't connect", { description: result.error })
      }
    } catch {
      toast.error("Couldn't connect", { description: "Please try again." })
    } finally {
      if (early && !paired) setStep("name")
      setIsConnecting(false)
    }
  }

  const firstStep: Step = fromPet || pairCode ? (asksWho ? "who" : "choose") : "intro"
  const back: Step | undefined =
    step === firstStep || step === "done" || step === "job"
      ? undefined
      : step === "who"
        ? "intro"
        : step === "choose"
          ? asksWho ? "who" : "intro"
          : step === "name"
            ? "choose"
            : step === "pair"
              ? "name"
              : undefined
  // Not while the list is still loading: nobody has been shown to pick
  const whoReady = listReady && owner.kind !== "none" && (owner.kind !== "new" || kidName.trim().length > 0)
  const next = () => {
    if (step === "intro") setStep(asksWho ? "who" : "choose")
    else if (step === "who") setStep("choose")
    else if (step === "choose") setStep("name")
    else if (pairCode) void connect()  // the code came from the pet's QR code: pair now
    else setStep("pair")
  }
  const forName = owner.kind === "kid" ? firstName(owner.name) : owner.kind === "new" ? firstName(kidName) : ""
  // Paired, but the pet hasn't hatched in a minute (off, or out of Wi-Fi):
  // the parent can move on
  const hatchSlow = step === "done" && !hatched && !!pairedDevice && !!pairedKidId && hatchSecs >= HATCH_MOVE_ON_SECS
  const replaceQuietSince =
    replaceAsk?.lastSeenAt && Date.now() - Date.parse(replaceAsk.lastSeenAt) > QUIET_PET_MS ? lastSeenLabel(replaceAsk.lastSeenAt) : null

  return (
    <>
      <BottomSheet open={open} onOpenChange={onOpenChange}>
        <BottomSheetContent
          onDismiss={() => onOpenChange(false)}
          className="h-[calc(var(--sheet-vh,100dvh)*0.92)]"
          header={
            <SheetHeader
              wide={step === "job"}
              title={
                step === "done"
                  ? hatched ? "Hatched!" : <>Hatching<WaitingDots /></>
                  : step === "job" && pairedFor
                    ? moreJobs ? `Another job for ${pairedFor}` : `Create ${pairedFor}'s first job`
                    : TITLES[step]
              }
            />
          }
        >
          <input
            ref={keyboardKeeperRef}
            aria-hidden="true"
            tabIndex={-1}
            autoComplete="off"
            autoCapitalize="characters"
            className="pointer-events-none fixed left-0 top-0 h-px w-px opacity-0"
            style={{ fontSize: 16 }}
          />
          {back && (
            <SheetCornerButton side="left" label="Back" onClick={() => setStep(back)}>
              <ChevronLeft className="h-6 w-6" />
            </SheetCornerButton>
          )}

          <div ref={scrollRef} className="flex min-h-0 flex-1 flex-col gap-phi-5 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-3">
            {step === "intro" && (
              <>
                <div className="space-y-phi-3 text-center">
                  {/* The pet looks around while rings pulse out, as on the pairing step */}
                  <div className="pt-phi-4">
                    <PetCircle type="cat" sway>
                      <span className="absolute inset-0 rounded-full border-2 border-purple-400/40 motion-safe:animate-[pet-ring_3s_ease-out_infinite]" />
                      <span className="absolute inset-0 rounded-full border-2 border-blue-400/30 motion-safe:animate-[pet-ring_3s_ease-out_1.5s_infinite]" />
                    </PetCircle>
                  </div>
                  <p className="text-xl font-semibold">Make Bitcoin physical and fun</p>
                </div>
                <div className="space-y-phi-3">
                  {[
                    // The app's colour trio (BioGeometry's green, gold and violet), each a
                    // solid circle with a white mark like the official bitcoin logo:
                    // Ganamos green acts/earns, bitcoin gold is money, pet violet is the pet
                    { icon: <HandCoins className="h-6 w-6 text-white" />, bg: "bg-[#16a34a]", text: "Earn sats by doing jobs" },
                    {
                      icon: <img src="/images/bitcoin-logo.png" alt="" width={48} height={48} className="h-12 w-12" />,
                      bg: "",
                      text: "Bitcoin you can hold",
                    },
                    { icon: <Gamepad2 className="h-6 w-6 text-white" />, bg: "bg-[#8b5cf6]", text: "Feed your pet, play games" },
                  ].map((f) => (
                    <div key={f.text} className="flex items-center gap-4">
                      <span className={cn("flex h-12 w-12 shrink-0 items-center justify-center rounded-full", f.bg)}>{f.icon}</span>
                      <p className="text-lg">{f.text}</p>
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* Until the family has loaded nobody is known to be a kid or a
                parent: the list waits rather than reshuffling under a tap */}
            {step === "who" && !listReady && (
              <div className="flex justify-center py-phi-5" aria-busy="true">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            )}
            {/* No kids here yet: they may be on the other parent's account.
                Joining that family brings them in, instead of a second copy. */}
            {step === "who" && listReady && !kids.length && (
              <p className="-mb-phi-3 text-phi-sm text-muted-foreground">
                Kid already on Ganamos? Ask the other parent for a family invite.
              </p>
            )}
            {step === "who" && listReady && (
              <div role="radiogroup" aria-label="Who's this pet for?" className="space-y-phi-2">
                {[
                  ...kids.map((k) => ({
                    key: k.id,
                    label: firstName(k.name) || k.username || "Kid",
                    pet: kidPets[k.id]?.name ?? null,
                    avatar: k.avatar_url ?? null,
                    pick: { kind: "kid", id: k.id, name: k.name || k.username || "" } as Owner,
                  })),
                  { key: "new", label: kids.length ? "Another kid" : "My kid", pet: null, avatar: null, pick: { kind: "new" } as Owner },
                  { key: "me", label: "Me", pet: null, avatar: profile?.avatar_url ?? null, pick: { kind: "me" } as Owner },
                  ...otherParents.map((k) => ({
                    key: k.id,
                    label: firstName(k.name) || k.username || "Parent",
                    pet: null,
                    avatar: k.avatar_url ?? null,
                    pick: { kind: "kid", id: k.id, name: k.name || k.username || "" } as Owner,
                  })),
                ].map((o) => {
                  const on =
                    owner.kind === o.pick.kind && (owner.kind !== "kid" || (o.pick.kind === "kid" && owner.id === o.pick.id))
                  return (
                    <div key={o.key} className="space-y-phi-2">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => {
                        pickedFor.current = true  // their pick stands
                        if (o.pick.kind === "new") {
                          // Render the name field now and focus it within the
                          // tap (iOS only opens the keyboard for that)
                          flushSync(() => setOwner(o.pick))
                          kidNameRef.current?.focus()
                        } else {
                          setOwner(o.pick)
                        }
                      }}
                      className={cn(
                        "flex w-full items-center justify-between rounded-[13px] border-2 px-4 py-3 text-left text-lg transition-colors",
                        on ? "border-purple-500 bg-purple-50 dark:bg-purple-950" : "border-border",
                      )}
                    >
                      <span className="flex items-center gap-3">
                        {o.key === "new" ? (
                          <span className="flex h-9 w-9 items-center justify-center" aria-hidden="true">
                            <UserPlus className="h-5 w-5 text-muted-foreground" />
                          </span>
                        ) : (
                          <Avatar className="h-9 w-9" aria-hidden="true">
                            <AvatarImage src={o.avatar ?? undefined} alt="" className="object-cover" />
                            <AvatarFallback>
                              <User className="h-4 w-4" />
                            </AvatarFallback>
                          </Avatar>
                        )}
                        <span className="flex flex-col">
                          {o.label}
                          {o.pet && <span className="text-phi-sm text-muted-foreground">Has {o.pet}</span>}
                        </span>
                      </span>
                      {on && <Check className="h-5 w-5 text-purple-600 dark:text-purple-300" aria-hidden="true" />}
                    </button>
                    {/* Right under "My kid", so it's in view when typed in.
                        Not focused on its own: the keyboard would cover the
                        list before they've read it. */}
                    {o.key === "new" && on && (
                      <div ref={kidFieldRef} className="space-y-1">
                        <Input
                          ref={kidNameRef}
                          value={kidName}
                          onChange={(e) => setKidName(e.target.value)}
                          onFocus={revealKidField}
                          placeholder="Your kid's first name"
                          aria-label="Your kid's first name"
                          // Not "name": iOS offers the parent's own contact card
                          id="pet-kid-first"
                          name="pet-kid-first"
                          className="h-12 text-lg"
                          maxLength={30}
                          autoComplete="off"
                          autoCorrect="off"
                          data-1p-ignore=""
                          data-lpignore="true"
                          enterKeyHint="done"
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && whoReady) next()
                          }}
                        />
                        <p className="text-phi-sm text-muted-foreground">
                          We&apos;ll add them to your family. They don&apos;t need an email.
                        </p>
                      </div>
                    )}
                    </div>
                  )
                })}
              </div>
            )}

            {step === "done" && (
              <div className="my-auto space-y-phi-3 py-phi-3 text-center" aria-live="polite">
                {/* The crack is most of the way round after a minute; the rest waits for the pet */}
                <HatchScene hatched={hatched} progress={0.08 + 0.84 * (1 - Math.exp(-hatchSecs / 25))} petType={petType} />
                {hatched ? (
                  <div>
                    <p className="text-xl font-semibold">{petName} hatched!</p>
                    <p className="mt-1 text-phi-sm text-muted-foreground">
                      Give {pairedFor} a job so they can earn their first sats.
                    </p>
                  </div>
                ) : (
                  <div>
                    <p className="text-xl font-semibold">{petName} is hatching on {pairedFor}&apos;s pet<WaitingDots /></p>
                    <p className="mt-1 text-phi-sm text-muted-foreground">
                      {hatchSlow
                        ? `${petName} will hatch when the pet is back online.`
                        : "This can take a minute or two."}
                    </p>
                  </div>
                )}
              </div>
            )}

            {step === "job" && pairedKidId && (
              <FirstJobStep
                kidId={pairedKidId}
                kidName={pairedFor || "your kid"}
                petName={petName}
                onDone={() => onOpenChange(false)}
                onLater={() => onOpenChange(false)}
                onAnother={() => setMoreJobs(true)}
              />
            )}

            {step === "choose" && (
              <>
                <PetCircle type={petType} />
                <div role="radiogroup" aria-label="Pet" className="grid grid-cols-3 gap-3">
                  {PET_TYPES.map((pet) => (
                    <button
                      key={pet}
                      type="button"
                      role="radio"
                      aria-checked={petType === pet}
                      aria-label={pet}
                      onClick={() => setPetType(pet)}
                      className={cn(
                        "flex items-center justify-center rounded-[13px] border-2 p-4 transition-colors",
                        petType === pet
                          ? "border-purple-500 bg-purple-50 text-purple-600 dark:bg-purple-950 dark:text-purple-300"
                          : "border-border text-gray-600 hover:border-muted-foreground/40 dark:text-gray-300",
                      )}
                    >
                      <PetIcon type={pet} size={36} color="currentColor" strokeWidth={1.5} />
                    </button>
                  ))}
                </div>
              </>
            )}

            {step === "name" && (
              <>
                <PetCircle type={petType} />
                <form
                  className="space-y-phi-3"
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (petName.trim()) next()
                  }}
                >
                  <Input
                    value={petName}
                    onChange={(e) => setPetName(e.target.value)}
                    placeholder={forName ? `${forName}'s pet's name` : "Your pet's name"}
                    aria-label="Pet name"
                    className="h-12 text-lg"
                    maxLength={30}
                    autoFocus
                    autoComplete="off"
                    autoCorrect="off"
                    enterKeyHint="next"
                  />
                  {/* Right under the field, so the keyboard never covers it */}
                  <Button type="submit" size="xl" className="w-full text-white" disabled={!petName.trim() || isConnecting}>
                    {pairCode ? (
                      isConnecting ? (
                        <>
                          <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                          Hatching...
                        </>
                      ) : (
                        `Hatch ${petName.trim() || "my pet"}`
                      )
                    ) : (
                      "Continue"
                    )}
                  </Button>
                </form>
              </>
            )}

            {step === "pair" && (
              <div className="my-auto space-y-phi-3 py-phi-3 text-center">{/* centred in the space above the buttons */}
                <PetCircle type={petType}>
                  <span className="absolute inset-0 animate-ping rounded-full border-2 border-purple-400/30" style={{ animationDuration: "2s" }} />
                  <span className="absolute inset-0 animate-ping rounded-full border-2 border-blue-400/20" style={{ animationDuration: "3s", animationDelay: "1s" }} />
                </PetCircle>
                <div>
                  <p className="text-lg font-medium">{petName}</p>
                  <p className="text-phi-sm text-muted-foreground">Ready to connect</p>
                </div>
              </div>
            )}
          </div>

          {/* Docked: the step's main action, always in reach */}
          {/* While the egg is still hatching there's nothing to do yet but wait */}
          {step !== "name" && step !== "job" && !(step === "done" && !hatched && !hatchSlow) && (
            <div
              className={cn(
                "shrink-0 space-y-phi-3 bg-background px-5 pb-phi-5 pt-phi-3",
                // Hatched: the button comes in once the pet is out, one thing at a time
                step === "done" && "motion-safe:opacity-0 motion-safe:animate-[late-in_700ms_ease-out_1800ms_forwards]"
              )}
            >
              {step === "done" ? (
                <>
                  {/* The app's secondary (outlined) button: the eye stays on the pet */}
                  <Button size="xl" variant="outline" className="spark-border relative w-full" onClick={() => setStep("job")}>
                    Give {pairedFor} a job
                  </Button>
                  {/* Still waiting on the pet: they needn't stay to watch */}
                  {!hatched && (
                    <Button size="xl" variant="outline" className="w-full" onClick={() => onOpenChange(false)}>
                      Done
                    </Button>
                  )}
                </>
              ) : step === "pair" ? (
                <>
                  <Button size="xl" className="w-full text-white" onClick={() => {
                      keyboardKeeperRef.current?.focus()
                      void openPair()
                    }} disabled={checkingPet}>
                    {checkingPet ? (
                      <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                    ) : (
                      <Wifi className="mr-2 h-5 w-5" />
                    )}
                    {checkingPet ? "Looking for your pet..." : "Pair my pet"}
                  </Button>
                  <Button size="xl" variant="outline" className="w-full" onClick={() => window.open(SATOSHI_PET_STORE_URL, "_blank", "noopener,noreferrer")}>
                    <Package className="mr-2 h-5 w-5" />
                    Order a pet
                  </Button>
                </>
              ) : (
                <Button size="xl" className="w-full text-white" onClick={next} disabled={step === "who" && !whoReady}>
                  {step === "intro" ? "Get started" : "Continue"}
                </Button>
              )}
            </div>
          )}
        </BottomSheetContent>
      </BottomSheet>

      <ConnectPetSheet
        open={showPair}
        onOpenChange={(o) => {
          setShowPair(o)
          if (!o) {
            setReplaceAsk(null)
            setCodeError(null)
          }
        }}
        petName={petName}
        petIcon={<PetIcon type={petType} size={55} color="white" strokeWidth={1.5} />}
        code={code}
        onCodeChange={(c) => {
          setCode(c)
          setCodeError(null)
        }}
        onConnect={() => connect()}
        isConnecting={isConnecting}
        codeError={codeError}
        replacePetName={replaceAsk?.petName ?? null}
        replaceWhose={replaceAsk?.whose ?? null}
        replaceQuietSince={replaceQuietSince}
        onConfirmReplace={() => connect(true)}
        onSetUpAgain={() => {
          if (!replaceAsk) return
          // Same pet, wiped: keep its name and animal
          const again = { name: replaceAsk.petName, type: isPetType(replaceAsk.petType) ? replaceAsk.petType : petType }
          setPetName(again.name)
          setPetType(again.type)
          void connect(true, again)
        }}
        onCancelReplace={() => {
          // Not replacing: back to choosing who it's for
          setReplaceAsk(null)
          setCodeError(null)
          setShowPair(false)
          if (asksWho) setStep("who")
        }}
        startOnCode={petSeen}
      />
    </>
  )
}
