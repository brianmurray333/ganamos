"use client"

/**
 * The pet sheet over the profile: the pet's own screen and button
 * (components/pet-device.tsx), its status, and Settings folded under them:
 * rename the pet, pick its type, set "Button on the right" for a right-handed
 * case (the preview flips with it, as the pet's screen does), or unpair it (confirmed in a second sheet).
 * The profile passes the device it already loaded and gets the result back
 * through the callbacks; the screen's extras (hat, scores, latest job,
 * firmware) come read-only from GET /api/device/sheet.
 */

import { useEffect, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Trash2, Check, Settings, ChevronRight, ChevronDown } from "lucide-react"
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
  const [isSaving, setIsSaving] = useState(false)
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

  // Start from the saved values each time the sheet opens
  useEffect(() => {
    if (open && device) {
      setPetName(device.pet_name || "")
      setPetType(isPetType(device.pet_type) ? device.pet_type : "cat")
      setButtonRight(device.button_right === true)
    }
  }, [open, device])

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

  const hasChanges =
    !!device &&
    (petName !== (device.pet_name || "") ||
      petType !== (device.pet_type || "cat") ||
      buttonRight !== (device.button_right === true))

  const handleSave = async () => {
    if (!device || !petName.trim()) {
      toast.error("Invalid Name", { description: "Please enter a pet name." })
      return
    }
    setIsSaving(true)
    try {
      const response = await fetch("/api/device/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deviceId: device.id,
          petName: petName.trim(),
          petType,
          buttonRight,
          activeUserId: activeUserId || user?.id,
        }),
      })
      const result = await response.json()
      if (result.success) {
        toast.success("Settings Saved", { description: "Your pet settings have been updated." })
        onSaved({ ...device, pet_name: petName.trim(), pet_type: petType, button_right: buttonRight })
        // The fresh telemetry predates the save: keep it from showing the old name
        setLoaded((l) =>
          l && l.deviceId === device.id && l.data
            ? { ...l, data: { ...l.data, telemetry: { ...l.data.telemetry, pet_name: petName.trim(), pet_type: petType } } }
            : l,
        )
      } else {
        toast.error("Save Failed", { description: result.error || "Failed to update settings." })
      }
    } catch (error) {
      console.error("Error saving settings:", error)
      toast.error("Error", { description: "Failed to save settings. Please try again." })
    } finally {
      setIsSaving(false)
    }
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

  const busy = isSaving || isUnpairing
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
    onOpenChange(false)
    router.push(href)
  }

  return (
    <>
      <BottomSheet open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
        <BottomSheetContent
          onDismiss={() => onOpenChange(false)}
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
                    <span className="block text-phi-base font-semibold leading-tight">Settings</span>
                    <span className="block text-phi-sm text-muted-foreground">Name, pet type, button and&nbsp;unpair</span>
                  </span>
                  <ChevronRight
                    aria-hidden="true"
                    className={`h-5 w-5 shrink-0 text-muted-foreground motion-safe:transition-transform ${settingsOpen ? "rotate-90" : ""}`}
                  />
                </button>

                {settingsOpen && (
                  <div id="pet-settings-body" className="flex flex-col gap-phi-4 px-phi-3 pb-phi-3 pt-phi-1">
                    <div className="space-y-phi-2">
                      <Label htmlFor="petName">Pet name</Label>
                      <Input
                        id="petName"
                        value={petName}
                        onChange={(e) => setPetName(e.target.value)}
                        placeholder="Enter your pet's name..."
                        className="h-12 text-base"
                        maxLength={30}
                      />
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
                                onClick={() => setPetType(type)}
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
                        onCheckedChange={setButtonRight}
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

                    {hasChanges && (
                      <Button size="xl" onClick={handleSave} disabled={busy || !petName.trim()} className="w-full">
                        {isSaving ? "Saving..." : "Save"}
                      </Button>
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
