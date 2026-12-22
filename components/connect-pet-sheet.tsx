"use client"

/**
 * Connect Pet as a bottom sheet, in three states:
 *  - online: "Get <pet> online" (plug in, join its SatoshiPet-Setup-XXXX, pick home
 *    Wi-Fi) while it watches for the pet,
 *  - code: the pet is online (or the person says it shows a code): enter it,
 *  - help: still nothing after a while: what each pet screen means.
 * Over the code step, a confirm replaces it when the account already has a
 * different pet (register answered 409 HAS_PET): each account has one pet.
 * It names whose pet it is. If that pet hasn't checked in for a while it's
 * most likely this same pet, wiped, so it offers to set it up again as it was.
 *
 * "Online" comes from /api/device/nearby, which says whether an unpaired pet
 * called in from this phone's own network (lib/pet-sightings.ts). It's only a
 * hint for which screen to show: pairing still needs the code from the pet.
 */
import { useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { Check, Wifi } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { BottomSheet, BottomSheetContent, BottomSheetDescription, BottomSheetTitle } from "@/components/ui/bottom-sheet"

export const PAIRING_CODE_LENGTH = 6
export const cleanPairingCode = (raw: string) =>
  raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, PAIRING_CODE_LENGTH)

const POLL_MS = 3000
const HELP_AFTER_MS = 60_000

type Stage = "online" | "code" | "help"

/** One of the pet's screens, drawn small */
function PetScreen({ lines, big }: { lines: string[]; big?: string }) {
  return (
    <div aria-hidden="true" className="flex h-[54px] w-[104px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-md border-4 border-slate-200 bg-black font-mono text-sky-300">
      {lines.map((l) => (
        <span key={l} className="text-[8px] leading-tight">{l}</span>
      ))}
      {big && <span className="text-[13px] tracking-[2px]">{big}</span>}
    </div>
  )
}

export function ConnectPetSheet({
  open,
  onOpenChange,
  petName,
  petIcon,
  code,
  onCodeChange,
  onConnect,
  isConnecting,
  codeError,
  replacePetName,
  replaceWhose,
  replaceQuietSince,
  onConfirmReplace,
  onSetUpAgain,
  onCancelReplace,
  startOnCode = false,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  petName: string
  /** The pet's icon, sized for the big circle */
  petIcon: React.ReactNode
  code: string
  onCodeChange: (code: string) => void
  onConnect: () => void
  isConnecting: boolean
  /** Why the last code was refused (e.g. no pet is showing it), shown under the field */
  codeError?: string | null
  /** Set when the account already has this other pet: ask before replacing it */
  replacePetName?: string | null
  /** Whose that pet is (a kid's first name), or null for the signed-in account */
  replaceWhose?: string | null
  /** When that pet last checked in (e.g. "Dec 3"), if it's been quiet a while */
  replaceQuietSince?: string | null
  onConfirmReplace?: () => void
  /** Pair this pet as the quiet one again (its old name and animal) */
  onSetUpAgain?: () => void
  onCancelReplace?: () => void
  /** The opener already saw the pet online: open straight on the code step */
  startOnCode?: boolean
}) {
  const [stage, setStage] = useState<Stage>("online")
  const [online, setOnline] = useState(false)
  const openedAt = useRef(0)
  // The code field: focused as the sheet opens on the code step, so the
  // keyboard is already up (iOS keeps it up when focus moves from the field
  // the opener focused during the tap; see PetSetupSheet)
  const codeInputRef = useRef<HTMLInputElement>(null)
  // Chose "Not seeing a code?": stay on help even if the pet is seen online
  const askedForHelp = useRef(false)
  const name = petName.trim() || "your pet"

  // Fresh start each time the sheet opens
  useEffect(() => {
    if (!open) return
    setStage(startOnCode ? "code" : "online")
    setOnline(startOnCode)
    askedForHelp.current = false
    openedAt.current = Date.now()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once, as it opens
  }, [open])

  // Watch for the pet while the sheet is open and not yet on the code step
  useEffect(() => {
    if (!open || stage === "code") return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    const check = async () => {
      try {
        const res = await fetch("/api/device/nearby", { cache: "no-store" })
        const data = res.ok ? await res.json() : null
        if (cancelled) return
        if (data?.waiting) {
          setOnline(true)
          if (!askedForHelp.current) {
            setStage("code")
            return
          }
        }
      } catch {
        // Offline for a moment (e.g. the phone is on SatoshiPet-Setup): keep watching
      }
      if (cancelled) return
      if (Date.now() - openedAt.current > HELP_AFTER_MS) setStage((s) => (s === "online" ? "help" : s))
      timer = setTimeout(check, POLL_MS)
    }
    check()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, stage])

  const complete = code.length === PAIRING_CODE_LENGTH
  const confirming = stage === "code" && !!replacePetName
  const newName = petName.trim() || "your new pet"
  // The quiet pet is probably this one, wiped: offer to set it up again
  const again = confirming && !!replaceQuietSince && !!onSetUpAgain
  // Already named the same: setting it up again is the only choice needed
  const sameName = !!replacePetName && newName.toLowerCase() === replacePetName.toLowerCase()
  const spinner = (label: string) => (
    <span className="flex items-center gap-2">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
      {label}
    </span>
  )

  return (
    <BottomSheet open={open} onOpenChange={(o) => !isConnecting && onOpenChange(o)}>
      <BottomSheetContent
        onDismiss={() => onOpenChange(false)}
        dismissible={!isConnecting}
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          if (startOnCode) {
            // Straight to the code: move focus to its field as soon as it's
            // there. Focus is still on the field "Pair my pet" focused during
            // the tap, so iOS keeps the keyboard up as focus moves across.
            let tries = 0
            const focusCode = () => {
              if (codeInputRef.current) codeInputRef.current.focus()
              else if (tries++ < 20) requestAnimationFrame(focusCode)
            }
            focusCode()
            return
          }
          // The other steps don't need the keyboard
          ;(e.currentTarget as HTMLElement | null)?.focus()
        }}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-phi-4 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-2">
          {/* Pet */}
          <div className="flex flex-col items-center gap-phi-3 text-center">
            <div className="relative flex h-[89px] w-[89px] items-center justify-center rounded-full bg-gradient-to-br from-purple-400 to-blue-500">
              {petIcon}
              {stage === "code" && online && !confirming && (
                <span className="absolute bottom-0 right-0 flex h-[26px] w-[26px] items-center justify-center rounded-full border-[3px] border-background bg-green-600">
                  <Check className="h-3.5 w-3.5 text-white" strokeWidth={3} />
                </span>
              )}
            </div>
            <div>
              <BottomSheetTitle className="text-xl font-bold">
                {again
                  ? `Setting ${replacePetName} up again?`
                  : confirming
                    ? `${replaceWhose || "You"} already ${replaceWhose ? "has" : "have"} ${replacePetName}`
                    : stage === "code" ? (online ? `${petName || "Your pet"} is online` : `Connect ${petName || "your pet"}`) : stage === "help" ? `Still waiting for ${name}` : `Get ${name} online`}
              </BottomSheetTitle>
              <BottomSheetDescription className="mt-1 text-phi-sm text-muted-foreground">
                {again
                  ? `${replaceWhose ? `${replaceWhose}'s pet ` : ""}${replacePetName} hasn't checked in since ${replaceQuietSince}.`
                  : confirming
                  ? `Replace it with ${newName}? ${replacePetName} will go back to its setup screen.`
                  : stage === "code"
                  ? `Enter the code on ${name}'s screen.`
                  : stage === "help"
                    ? `What does ${name}'s screen say?`
                    : `${petName || "Your pet"} needs your home Wi‑Fi before it can pair.`}
              </BottomSheetDescription>
            </div>
          </div>

          {stage === "online" && (
            <>
              <ol className="space-y-phi-2">
                {[
                  ["Plug it in", "Wait for its “Wi‑Fi setup” screen."],
                  ["Join its “SatoshiPet‑Setup” network", "The one named on its screen, in Settings › Wi‑Fi. A page pops up."],
                  ["Pick your home Wi‑Fi", "Enter its password, then come back here."],
                ].map(([title, body], i) => (
                  <li key={title} className="flex items-start gap-3 rounded-[13px] border p-3">
                    <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-green-600 text-[13px] font-bold text-white">{i + 1}</span>
                    <div className="min-w-0">
                      <p className="text-[15px] font-semibold">{title}</p>
                      <p className="text-phi-sm text-muted-foreground">{body}</p>
                    </div>
                  </li>
                ))}
              </ol>
              <div className="flex flex-col items-center gap-phi-1 text-center" aria-live="polite">
                <div className="flex items-center gap-2.5">
                  <span aria-hidden="true" className="h-[18px] w-[18px] animate-spin rounded-full border-2 border-muted-foreground/25 border-t-green-500" />
                  <p className="text-[15px] font-semibold">Waiting for {name} to come online…</p>
                </div>
                <p className="text-phi-sm text-muted-foreground">This moves on by itself as soon as it connects.</p>
              </div>
            </>
          )}

          {stage === "help" && (
            <>
              <div className="space-y-phi-2">
                <div className="flex items-center gap-3 rounded-[13px] border p-3">
                  <PetScreen lines={["On your phone, join", "SatoshiPet-Setup-7F3A"]} />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">“On your phone, join…”</p>
                    <p className="text-phi-sm text-muted-foreground">Not on Wi‑Fi yet. Join the network it names in Settings › Wi‑Fi.</p>
                  </div>
                </div>
                <div className="flex items-center gap-3 rounded-[13px] border p-3">
                  <PetScreen lines={["Not connected. Rejoin", "SatoshiPet-Setup-7F3A"]} />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">“Not connected. Rejoin…”</p>
                    <p className="text-phi-sm text-muted-foreground">Rejoin and try again. Check the password; pets need 2.4 GHz Wi‑Fi.</p>
                  </div>
                </div>
                <div className="flex items-center gap-3 rounded-[13px] border p-3">
                  <PetScreen lines={["Pairing code"]} big="ABC123" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">A 6‑character code</p>
                    <p className="text-phi-sm text-muted-foreground">It's online. Your phone may be on mobile data instead of your Wi‑Fi.</p>
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-center gap-2.5" aria-live="polite">
                <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-muted-foreground/25 border-t-green-500" />
                <p className="text-sm text-muted-foreground">Still watching for {name}</p>
              </div>
            </>
          )}

          {again ? (
            <div className="space-y-phi-2">
              <Button size="xl" onClick={onSetUpAgain} disabled={isConnecting} className="w-full text-white">
                {isConnecting ? spinner("Connecting...") : `Set up ${replacePetName} again`}
              </Button>
              {!sameName && (
                <Button size="xl" variant="outline" onClick={onConfirmReplace} disabled={isConnecting} className="w-full">
                  {`Replace with ${newName}`}
                </Button>
              )}
              <Button variant="ghost" onClick={onCancelReplace} disabled={isConnecting} className="mx-auto flex text-muted-foreground">
                Cancel
              </Button>
            </div>
          ) : confirming ? (
            <div className="space-y-phi-2">
              <Button size="xl" onClick={onConfirmReplace} disabled={isConnecting} className="w-full text-white">
                {isConnecting ? spinner("Replacing...") : `Replace with ${newName}`}
              </Button>
              <Button size="xl" variant="outline" onClick={onCancelReplace} disabled={isConnecting} className="w-full">
                Cancel
              </Button>
            </div>
          ) : stage === "code" ? (
            <div className="space-y-phi-3">
              <Input
                ref={codeInputRef}
                id="deviceCode"
                value={code}
                onChange={(e) => onCodeChange(cleanPairingCode(e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && complete && !isConnecting) onConnect()
                }}
                placeholder="Pairing code"
                aria-label={`Pairing code from ${name}'s screen`}
                aria-invalid={!!codeError}
                aria-describedby={codeError ? "deviceCodeHint" : undefined}
                maxLength={PAIRING_CODE_LENGTH}
                className={`h-12 text-center font-mono text-lg uppercase tracking-[0.3em] ${
                  codeError ? "border-red-500 focus-visible:ring-red-500 dark:border-red-400 dark:focus-visible:ring-red-400" : ""
                }`}
                autoFocus
                autoCapitalize="characters"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="go"
              />
              {codeError && (
                <p id="deviceCodeHint" role="alert" className="text-center text-phi-sm text-red-600 dark:text-red-400">
                  {codeError}
                </p>
              )}
              <Button onClick={onConnect} disabled={isConnecting || !complete} className="h-12 w-full text-lg text-white">
                {isConnecting ? (
                  <span className="flex items-center gap-2">
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                    Connecting {petName}...
                  </span>
                ) : (
                  <span className="flex items-center gap-2">
                    <Wifi className="h-5 w-5" />
                    Connect {petName}
                  </span>
                )}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  askedForHelp.current = true
                  setStage("help")
                }}
                disabled={isConnecting}
                className="mx-auto flex text-muted-foreground"
              >
                Not seeing a code?
              </Button>
            </div>
          ) : (
            <Button variant="ghost" onClick={() => {
                // Show the field now, inside the tap, so focusing it opens the keyboard on iOS
                flushSync(() => setStage("code"))
                codeInputRef.current?.focus()
              }} className="mx-auto text-green-600 dark:text-green-400">
              {petName || "My pet"} already shows a code
            </Button>
          )}
        </div>
      </BottomSheetContent>
    </BottomSheet>
  )
}
