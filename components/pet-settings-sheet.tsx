"use client"

/**
 * The pet sheet over the profile: the pet's own screen and button
 * (components/pet-device.tsx), its status, and Settings folded under them:
 * rename the pet, pick its type, set "Button on the right" for a right-handed
 * case (the preview flips with it, as the pet's screen does), or unpair it (confirmed in a second sheet).
 * Settings save themselves, as in iOS Settings: the switch and the pet type at
 * once (shown at once, put back if the save fails), the name when the field
 * is left (blur, Enter, or closing the sheet). Saves go one at a time, each
 * with the full current settings, so an older answer never undoes a newer
 * change. A small status by the Settings header says Saving, Saved, or
 * Couldn't save with a retry.
 * The profile passes the device it already loaded and gets the result back
 * through the callbacks; the screen's extras (hat, scores, latest job,
 * firmware) come read-only from GET /api/device/sheet.
 */

import { useEffect, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Trash2, Check, Settings, ChevronRight, ChevronDown, AlertCircle } from "lucide-react"
import { useAuth } from "@/components/auth-provider"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { PetIcon as AnyPetIcon } from "@/components/icons/pet-icon"
import { PET_TYPES, isPetType, type PetType } from "@/lib/pet-types"
import { petStatus } from "@/lib/pet-device-status"
import type { PetScreenData, PetScreenView } from "@/lib/pet-screen/oled"
import type { PetSheetResponse } from "@/lib/pet-sheet-data"
import { PetDevice } from "@/components/pet-device"
import { toast } from "@/components/ui/toast"
import { BottomSheet, BottomSheetContent, BottomSheetDescription, BottomSheetTitle } from "@/components/ui/bottom-sheet"


export type PetDevice = {
  id: string
  pet_name?: string | null
  pet_type?: string | null
  pairing_code?: string | null
  last_seen_at?: string | null
  coins?: number | null
  battery_pct?: number | null
  battery_charging?: boolean | null
  firmware_version?: string | null
  /** Right-handed case: button on the right, screen flipped 180 degrees */
  button_right?: boolean | null
}

/** What the update call saves */
type PetSettings = { name: string; type: PetType; buttonRight: boolean }

const settingsOf = (d: PetDevice): PetSettings => ({
  name: d.pet_name || "",
  type: isPetType(d.pet_type) ? d.pet_type : "cat",
  buttonRight: d.button_right === true,
})

const sameSettings = (a: PetSettings, b: PetSettings) =>
  a.name === b.name && a.type === b.type && a.buttonRight === b.buttonRight

/** How long "Saved" shows before it fades */
export const SAVED_MS = 1500

type SaveState = "idle" | "saving" | "saved" | "error"

function PetIcon({ type, size, color = "white" }: { type: string; size: number; color?: string }) {
  return <AnyPetIcon type={type} size={size} color={color} strokeWidth={1.5} />
}

export function PetSettingsSheet({
  open,
  onOpenChange,
  device,
  onSaved,
  onUnpaired,
  balance,
  btcPrice,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  device: PetDevice | null
  onSaved: (device: PetDevice) => void
  onUnpaired: () => void
  /** The kid's balance in sats (from the profile the page already has) */
  balance?: number | null
  btcPrice?: number | null
}) {
  const router = useRouter()
  const { user, activeUserId } = useAuth()
  const [petName, setPetName] = useState("")
  const [petType, setPetType] = useState<PetType>("cat")
  const [buttonRight, setButtonRight] = useState(false)
  const [nameError, setNameError] = useState<string | null>(null)
  const [saveState, setSaveState] = useState<SaveState>("idle")
  // "Saved" shows for SAVED_MS, then fades (the text stays while it fades)
  const [savedShown, setSavedShown] = useState(false)
  const [savedTick, setSavedTick] = useState(0)
  const [isUnpairing, setIsUnpairing] = useState(false)
  const [showUnpair, setShowUnpair] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  // The screen's extras for one pet (data null: they couldn't load). Only
  // used while they belong to the device on show (see `extras` below).
  const [loaded, setLoaded] = useState<{ deviceId: string; data: PetSheetResponse | null } | undefined>(undefined)
  const requestSeq = useRef(0)
  // The clock "online" is judged against, ticking while the sheet is open
  const [now, setNow] = useState(() => Date.now())

  // Saving. confirmed: what the server last took; desired: the latest
  // settings asked for (the field's text counts once it's left). One save is
  // out at a time; when it answers, a newer wish goes out next, whole.
  const confirmedRef = useRef<PetSettings>({ name: "", type: "cat", buttonRight: false })
  const desiredRef = useRef<PetSettings>(confirmedRef.current)
  const failedRef = useRef<PetSettings | null>(null)
  const inFlightRef = useRef(false)
  // The pet the refs above are about
  const settingsForRef = useRef<string | null>(null)
  const saveSeq = useRef(0)
  const deviceRef = useRef(device)
  deviceRef.current = device
  const openRef = useRef(open)
  openRef.current = open
  const onSavedRef = useRef(onSaved)
  onSavedRef.current = onSaved
  const ownerId = activeUserId || user?.id
  const ownerRef = useRef(ownerId)
  ownerRef.current = ownerId

  // Start from the saved values each time the sheet opens (or shows another
  // pet), not each time the page hands back the device after a save: that
  // would wipe a name being typed. Reopened on the same pet while a save is
  // still out or queued, the page's device may predate it: keep what was
  // asked for (resetting it would send the old settings as a newer change).
  const resetKey = open && device ? device.id : null
  useEffect(() => {
    const d = deviceRef.current
    if (!resetKey || !d) return
    const pending = inFlightRef.current || !sameSettings(desiredRef.current, confirmedRef.current)
    if (settingsForRef.current === d.id && pending) {
      const want = desiredRef.current
      setPetName(want.name)
      setPetType(want.type)
      setButtonRight(want.buttonRight)
      setNameError(null)
      return
    }
    settingsForRef.current = d.id
    const s = settingsOf(d)
    confirmedRef.current = s
    desiredRef.current = s
    failedRef.current = null
    setPetName(s.name)
    setPetType(s.type)
    setButtonRight(s.buttonRight)
    setNameError(null)
    setSaveState("idle")
    setSavedShown(false)
  }, [resetKey])

  useEffect(() => {
    if (!savedTick) return
    const t = setTimeout(() => setSavedShown(false), SAVED_MS)
    return () => clearTimeout(t)
  }, [savedTick])

  // Settings start folded each time the sheet opens
  useEffect(() => {
    if (open) {
      setSettingsOpen(false)
      setPickerOpen(false)
    }
  }, [open])

  // The screen's extras and fresh telemetry (read-only), on each open and
  // again when the saved pet type changes. A response is kept only if it's
  // the latest request's and names the device asked about, so another pet's
  // late answer never shows here.
  const deviceId = device?.id
  const savedType = device?.pet_type
  useEffect(() => {
    if (!open || !deviceId) return
    const seq = ++requestSeq.current
    setLoaded((l) => (l && l.deviceId !== deviceId ? undefined : l))
    setNow(Date.now())
    const controller = new AbortController()
    const accept = (data: PetSheetResponse | null) => {
      if (seq !== requestSeq.current || controller.signal.aborted) return
      if (data && data.deviceId !== deviceId) data = null
      setLoaded({ deviceId, data })
    }
    fetch(`/api/device/sheet?deviceId=${encodeURIComponent(deviceId)}`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => accept(d?.success ? (d as PetSheetResponse) : null))
      .catch(() => accept(null))
    return () => controller.abort()
  }, [open, deviceId, savedType])

  useEffect(() => {
    if (!open) return
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [open])

  // undefined while loading (or while they belong to another pet), null if they couldn't load
  const extras = loaded && deviceId && loaded.deviceId === deviceId ? loaded.data : undefined

  /** The server took these: hand them to the page, and keep the fresh
   *  telemetry (which predates the save) from showing the old name or type */
  const applySaved = (deviceId: string, saved: PetSettings) => {
    const d = deviceRef.current
    if (!d || d.id !== deviceId) return
    onSavedRef.current({ ...d, pet_name: saved.name, pet_type: saved.type, button_right: saved.buttonRight })
    setLoaded((l) =>
      l && l.deviceId === deviceId && l.data
        ? { ...l, data: { ...l.data, telemetry: { ...l.data.telemetry, pet_name: saved.name, pet_type: saved.type } } }
        : l,
    )
  }

  /** Send the latest settings until the server has them, one save at a time */
  const flush = async () => {
    const d = deviceRef.current
    if (inFlightRef.current || !d) return
    inFlightRef.current = true
    let stale = false
    try {
      while (!sameSettings(desiredRef.current, confirmedRef.current)) {
        const seq = ++saveSeq.current
        const want = desiredRef.current
        setSaveState("saving")
        let ok = false
        let error: string | undefined
        try {
          const response = await fetch("/api/device/update", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              deviceId: d.id,
              petName: want.name,
              petType: want.type,
              buttonRight: want.buttonRight,
              activeUserId: ownerRef.current,
            }),
          })
          const result = await response.json()
          ok = !!result?.success
          error = result?.error
        } catch (e) {
          console.error("Error saving settings:", e)
        }
        // Another pet on show now: this answer is not about it
        if (deviceRef.current?.id !== d.id) {
          stale = true
          return
        }
        if (ok) {
          confirmedRef.current = want
          failedRef.current = null
          applySaved(d.id, want)
        }
        // Only the newest request's answer sets the status
        if (seq !== saveSeq.current) continue
        if (!sameSettings(desiredRef.current, want)) continue // a newer change goes out next, whole
        if (ok) {
          setSaveState("saved")
          setSavedShown(true)
          setSavedTick((t) => t + 1)
        } else {
          // Put back what the server still has; the retry asks again
          const back = confirmedRef.current
          failedRef.current = want
          desiredRef.current = back
          setPetType(back.type)
          setButtonRight(back.buttonRight)
          setSaveState("error")
          if (!openRef.current) toast.error("Couldn't save pet settings", { description: error || "Please try again." })
          break
        }
      }
    } finally {
      inFlightRef.current = false
      // Edits to the pet now on show waited for that answer: send them
      if (stale) void flush()
    }
  }

  const save = (change: Partial<PetSettings>) => {
    desiredRef.current = { ...desiredRef.current, ...change }
    void flush()
  }

  const retry = () => {
    const f = failedRef.current
    if (!f) return
    setPetType(f.type)
    setButtonRight(f.buttonRight)
    save(f)
  }

  /** The name field was left: save its text if it's new and valid */
  const commitName = () => {
    const name = petName.trim()
    if (!name) {
      setNameError("Please enter a pet name.")
      return
    }
    setNameError(null)
    if (name !== petName) setPetName(name)
    if (name !== desiredRef.current.name) save({ name })
  }

  const close = () => {
    commitName()
    onOpenChange(false)
  }

  const handleUnpair = async () => {
    if (!device) return
    setIsUnpairing(true)
    try {
      const response = await fetch("/api/device/remove", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId: device.id, activeUserId: activeUserId || user?.id }),
      })
      const result = await response.json()
      if (result.success) {
        toast.success("Pet unpaired", { description: "It will show a new pairing code within a minute." })
        setShowUnpair(false)
        onOpenChange(false)
        onUnpaired()
      } else {
        toast.error("Unpair Failed", { description: result.error || "Failed to unpair device." })
      }
    } catch (error) {
      console.error("Error unpairing device:", error)
      toast.error("Error", { description: "Failed to unpair device. Please try again." })
    } finally {
      setIsUnpairing(false)
    }
  }

  // Saves carry on in the background; only an unpair holds the sheet
  const busy = isUnpairing
  // The pet as last loaded by the page, updated by the fresh telemetry
  const live: Partial<PetDevice> = useMemo(() => {
    const t = extras?.telemetry
    if (!device || !t) return device ?? {}
    const merged: Partial<PetDevice> = { ...device }
    for (const [k, v] of Object.entries(t)) if (v !== undefined) (merged as any)[k] = v
    return merged
  }, [device, extras])
  const status = useMemo(
    () => petStatus(live, extras ? extras.updateWaiting : null, new Date(now)),
    [live, extras, now],
  )
  const screen: PetScreenData = useMemo(
    () => ({
      name: live.pet_name || "",
      coins: typeof live.coins === "number" ? live.coins : null,
      balance: typeof balance === "number" ? balance : null,
      btcPrice: btcPrice ?? null,
      battery: status.battery,
      offline: !status.online,
      sprite: extras?.sprite ?? null,
      scores: extras?.scores,
      job: extras ? extras.job : undefined,
      failed: extras === null,
    }),
    [live, balance, btcPrice, status, extras],
  )

  const onHold = (view: PetScreenView) => {
    const href = view === "scores" ? "/satoshi-pet/leaderboard" : view === "job" && extras?.job ? `/post/${extras.job.id}` : null
    if (!href) return
    close()
    router.push(href)
  }

  return (
    <>
      <BottomSheet open={open} onOpenChange={(o) => !busy && (o ? onOpenChange(true) : close())}>
        <BottomSheetContent
          onDismiss={close}
          dismissible={!busy}
          onOpenAutoFocus={(e) => {
            // Don't pop the keyboard by focusing the name field
            e.preventDefault()
            ;(e.currentTarget as HTMLElement | null)?.focus()
          }}
        >
          <BottomSheetTitle className="sr-only">{device?.pet_name || "Your pet"}</BottomSheetTitle>
          {!device ? (
            <div className="flex justify-center py-phi-5">
              <span className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" aria-label="Loading" />
            </div>
          ) : (
            // Scrolls inside the sheet on short screens or with the keyboard up
            <div className="flex min-h-0 flex-1 flex-col gap-phi-4 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-9">
              <PetDevice
                data={screen}
                status={status}
                buttonRight={buttonRight}
                onHold={onHold}
                canHold={(v) => v === "scores" || (v === "job" && !!extras?.job)}
              />

              {/* Settings, folded away until wanted */}
              <div className="rounded-[14px] border bg-card">
                <button
                  type="button"
                  onClick={() => setSettingsOpen((o) => !o)}
                  aria-expanded={settingsOpen}
                  aria-controls="pet-settings-body"
                  className="flex min-h-[44px] w-full items-center gap-phi-3 rounded-[14px] p-phi-3 text-left"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-purple-500/15 text-purple-600 dark:text-purple-400">
                    <Settings className="h-[18px] w-[18px]" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-phi-2">
                      <span className="text-phi-base font-semibold leading-tight">Settings</span>
                      {/* Seen here; read out by the status region below */}
                      <span
                        aria-hidden="true"
                        data-testid="save-indicator"
                        data-state={saveState}
                        className={`text-phi-sm motion-safe:transition-opacity motion-safe:duration-500 ${
                          saveState === "error"
                            ? "font-medium text-red-600 dark:text-red-400"
                            : "text-muted-foreground"
                        } ${saveState === "saved" && !savedShown ? "opacity-0" : "opacity-100"}`}
                      >
                        {saveState === "saving" ? "Saving…" : saveState === "saved" ? (
                          <span className="inline-flex items-center gap-1">Saved<Check className="h-3.5 w-3.5" /></span>
                        ) : saveState === "error" ? "Not saved" : null}
                      </span>
                    </span>
                    <span className="block text-phi-sm text-muted-foreground">Name, pet type, button and&nbsp;unpair</span>
                  </span>
                  <ChevronRight
                    aria-hidden="true"
                    className={`h-5 w-5 shrink-0 text-muted-foreground motion-safe:transition-transform ${settingsOpen ? "rotate-90" : ""}`}
                  />
                </button>

                <span role="status" className="sr-only">
                  {saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : ""}
                </span>
                {saveState === "error" && (
                  <div
                    role="alert"
                    className="mx-phi-3 mb-phi-2 flex items-center gap-phi-2 rounded-[10px] bg-red-500/10 py-1 pl-phi-3 pr-1 text-phi-sm text-red-700 dark:text-red-300"
                  >
                    <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="flex-1">Couldn&rsquo;t save.</span>
                    <button
                      type="button"
                      onClick={retry}
                      className="h-9 rounded-md px-phi-3 font-semibold hover:bg-red-500/10"
                    >
                      Try again
                    </button>
                  </div>
                )}

                {settingsOpen && (
                  <div id="pet-settings-body" className="flex flex-col gap-phi-4 px-phi-3 pb-phi-3 pt-phi-1">
                    <div className="space-y-phi-2">
                      <Label htmlFor="petName">Pet name</Label>
                      <Input
                        id="petName"
                        value={petName}
                        onChange={(e) => {
                          setPetName(e.target.value)
                          if (nameError) setNameError(null)
                        }}
                        onBlur={commitName}
                        onKeyDown={(e) => {
                          if (e.key !== "Enter") return
                          e.preventDefault()
                          commitName()
                          e.currentTarget.blur()
                        }}
                        enterKeyHint="done"
                        autoComplete="off"
                        aria-invalid={nameError ? true : undefined}
                        aria-describedby={nameError ? "petNameError" : undefined}
                        placeholder="Enter your pet's name..."
                        className={`h-12 text-base ${nameError ? "border-red-500 focus-visible:ring-red-500" : ""}`}
                        maxLength={30}
                      />
                      {nameError && (
                        <p id="petNameError" className="text-phi-sm text-red-600 dark:text-red-400">
                          {nameError}
                        </p>
                      )}
                    </div>

                    <div className="space-y-phi-2">
                      <Label id="petTypeLabel">Pet type</Label>
                      <div>
                        <button
                          type="button"
                          onClick={() => setPickerOpen((o) => !o)}
                          aria-expanded={pickerOpen}
                          aria-controls="pet-type-grid"
                          aria-labelledby="petTypeLabel petTypeValue petTypeAction"
                          className={`flex h-[52px] w-full items-center gap-phi-3 border pl-[7px] pr-phi-3 text-left ${
                            pickerOpen ? "rounded-t-[10px] border-purple-500 border-b-border" : "rounded-[10px]"
                          }`}
                        >
                          <span className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[9px] bg-purple-500/15 text-purple-700 dark:text-white">
                            <PetIcon type={petType} size={24} color="currentColor" />
                          </span>
                          <span id="petTypeValue" className="flex-1 text-phi-base font-semibold capitalize">{petType}</span>
                          <span id="petTypeAction" className="inline-flex items-center gap-1 text-phi-sm font-semibold text-purple-600 dark:text-purple-400">
                            {pickerOpen ? "Done" : (<>Change<ChevronDown className="h-4 w-4" aria-hidden="true" /></>)}
                          </span>
                        </button>
                        {pickerOpen && (
                          <div
                            id="pet-type-grid"
                            role="group"
                            aria-label="Pet types"
                            className="grid grid-cols-3 gap-phi-2 rounded-b-[10px] border border-t-0 border-purple-500 p-phi-2"
                          >
                            {PET_TYPES.map((type) => (
                              <button
                                key={type}
                                type="button"
                                onClick={() => {
                                  if (type === petType) return
                                  setPetType(type)
                                  save({ type })
                                }}
                                aria-label={type}
                                aria-pressed={petType === type}
                                className={`relative flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-[10px] border-2 py-1.5 text-[11px] capitalize transition-colors ${
                                  petType === type
                                    ? "border-purple-500 bg-purple-50 text-purple-700 dark:bg-purple-950 dark:text-white"
                                    : "border-border text-muted-foreground hover:border-muted-foreground/40"
                                }`}
                              >
                                <PetIcon type={type} size={24} color="currentColor" />
                                <span aria-hidden="true">{type}</span>
                                {petType === type && (
                                  <span className="absolute -right-1.5 -top-1.5 flex h-[18px] w-[18px] items-center justify-center rounded-full bg-purple-500">
                                    <Check className="h-3 w-3 text-white" />
                                  </span>
                                )}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex min-h-[52px] items-center gap-phi-3 rounded-[10px] border px-phi-3 py-phi-2">
                      <span className="min-w-0 flex-1">
                        <span id="buttonRightLabel" className="block text-phi-base font-semibold leading-tight">
                          Button on the right
                        </span>
                        <span id="buttonRightHelp" className="block text-phi-sm text-muted-foreground">
                          For right-handed&nbsp;cases
                        </span>
                      </span>
                      <Switch
                        checked={buttonRight}
                        onCheckedChange={(v) => {
                          setButtonRight(v)
                          save({ buttonRight: v })
                        }}
                        disabled={busy}
                        aria-labelledby="buttonRightLabel"
                        aria-describedby="buttonRightHelp"
                        className={`h-6 w-11 [&>span]:h-5 [&>span]:w-5 ${
                          buttonRight ? "bg-purple-600 [&>span]:translate-x-5" : "bg-muted-foreground/40"
                        }`}
                      />
                    </div>

                    {device.pairing_code && /^[A-Z0-9]{6}$/.test(device.pairing_code) && (
                      <p className="text-phi-sm text-muted-foreground">Pairing code {device.pairing_code}</p>
                    )}

                    <button
                      type="button"
                      onClick={() => setShowUnpair(true)}
                      disabled={busy}
                      className="mx-auto inline-flex h-11 items-center gap-1.5 rounded-md px-phi-3 text-phi-base font-semibold text-red-600 hover:bg-red-500/10 disabled:opacity-50 dark:text-red-400"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                      Unpair pet
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </BottomSheetContent>
      </BottomSheet>

      {/* Unpair confirmation */}
      <BottomSheet open={showUnpair} onOpenChange={(o) => !isUnpairing && setShowUnpair(o)}>
        <BottomSheetContent
          onDismiss={() => setShowUnpair(false)}
          dismissible={!isUnpairing}
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            ;(e.currentTarget as HTMLElement | null)?.focus()
          }}
          header={
            <div className="px-5 pb-phi-2 pt-1 text-left lg:pt-6">
              <BottomSheetTitle className="pr-10 text-xl font-bold">Unpair {petName || "your pet"}?</BottomSheetTitle>
            </div>
          }
        >
          <div className="space-y-phi-4 px-5 pb-phi-4 pt-phi-1">
            <BottomSheetDescription className="text-phi-base text-muted-foreground">
              This disconnects {petName || "your pet"} from your account.
            </BottomSheetDescription>
            <div className="space-y-phi-2">
              <Button size="xl" variant="destructive" onClick={handleUnpair} disabled={isUnpairing} className="w-full">
                {isUnpairing ? (
                  <span className="flex items-center gap-phi-2">
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                    Unpairing...
                  </span>
                ) : (
                  "Unpair pet"
                )}
              </Button>
              <Button size="xl" variant="outline" onClick={() => setShowUnpair(false)} disabled={isUnpairing} className="w-full">
                Cancel
              </Button>
            </div>
          </div>
        </BottomSheetContent>
      </BottomSheet>
    </>
  )
}
