"use client"

/**
 * Pet settings as a bottom sheet over the profile: rename the pet, pick its
 * type, or unpair it (confirmed in a second sheet). The profile passes the
 * device it already loaded and gets the result back through the callbacks.
 */

import { useEffect, useState } from "react"
import { Cat, Dog, Rabbit, Squirrel, Turtle, Trash2, Check } from "lucide-react"
import { useAuth } from "@/components/auth-provider"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { OwlIcon } from "@/components/icons/owl-icon"
import { toast } from "@/components/ui/toast"
import { BottomSheet, BottomSheetContent, BottomSheetDescription, BottomSheetTitle } from "@/components/ui/bottom-sheet"

const PET_TYPES = ["cat", "dog", "rabbit", "squirrel", "turtle", "owl"] as const
type PetType = (typeof PET_TYPES)[number]

export type PetDevice = {
  id: string
  pet_name?: string | null
  pet_type?: string | null
  pairing_code?: string | null
}

function PetIcon({ type, size, color = "white" }: { type: string; size: number; color?: string }) {
  const props = { size, color, strokeWidth: 1.5 }
  switch (type) {
    case "dog": return <Dog {...props} />
    case "rabbit": return <Rabbit {...props} />
    case "squirrel": return <Squirrel {...props} />
    case "turtle": return <Turtle {...props} />
    case "owl": return <OwlIcon size={size} color={color} />
    default: return <Cat {...props} />
  }
}

export function PetSettingsSheet({
  open,
  onOpenChange,
  device,
  onSaved,
  onUnpaired,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  device: PetDevice | null
  onSaved: (device: PetDevice) => void
  onUnpaired: () => void
}) {
  const { user, activeUserId } = useAuth()
  const [petName, setPetName] = useState("")
  const [petType, setPetType] = useState<PetType>("cat")
  const [isSaving, setIsSaving] = useState(false)
  const [isUnpairing, setIsUnpairing] = useState(false)
  const [showUnpair, setShowUnpair] = useState(false)

  // Start from the saved values each time the sheet opens
  useEffect(() => {
    if (open && device) {
      setPetName(device.pet_name || "")
      setPetType((PET_TYPES as readonly string[]).includes(device.pet_type || "") ? (device.pet_type as PetType) : "cat")
    }
  }, [open, device])

  const hasChanges = !!device && (petName !== (device.pet_name || "") || petType !== (device.pet_type || "cat"))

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
        body: JSON.stringify({ deviceId: device.id, petName: petName.trim(), petType, activeUserId: activeUserId || user?.id }),
      })
      const result = await response.json()
      if (result.success) {
        toast.success("Settings Saved", { description: "Your pet settings have been updated." })
        onSaved({ ...device, pet_name: petName.trim(), pet_type: petType })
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
        toast.success("Pet Unpaired", { description: "Your device has been disconnected." })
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
          <BottomSheetTitle className="sr-only">Pet settings</BottomSheetTitle>
          {!device ? (
            <div className="flex justify-center py-phi-5">
              <span className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" aria-label="Loading" />
            </div>
          ) : (
            // Scrolls inside the sheet on short screens or with the keyboard up
            <div className="flex min-h-0 flex-1 flex-col gap-phi-5 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-2">
              {/* Pet */}
              <div className="flex flex-col items-center gap-phi-3">
                <div className="flex h-[89px] w-[89px] items-center justify-center rounded-full bg-gradient-to-br from-purple-400 to-blue-500">
                  <PetIcon type={petType} size={55} />
                </div>
                <div className="text-center">
                  <p className="text-phi-lg font-semibold">{petName || "Your Pet"}</p>
                  {device.pairing_code && !device.pairing_code.startsWith("USED-") && (
                    <p className="text-phi-sm text-muted-foreground">Pairing code {device.pairing_code}</p>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-phi-4">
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
                  <div className="flex items-baseline justify-between">
                    <Label>Pet type</Label>
                    <span className="text-phi-sm capitalize text-muted-foreground">{petType}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-phi-2">
                    {PET_TYPES.map((type) => (
                      <button
                        key={type}
                        type="button"
                        onClick={() => setPetType(type)}
                        aria-label={type}
                        aria-pressed={petType === type}
                        className={`relative flex aspect-golden items-center justify-center rounded-[13px] border-2 transition-colors ${
                          petType === type
                            ? "border-purple-500 bg-purple-50 text-purple-700 dark:bg-purple-950 dark:text-white"
                            : "border-border text-foreground hover:border-muted-foreground/40"
                        }`}
                      >
                        <PetIcon type={type} size={34} color="currentColor" />
                        {petType === type && (
                          <span className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-purple-500">
                            <Check className="h-3 w-3 text-white" />
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="space-y-phi-2">
                {hasChanges && (
                  <Button size="xl" onClick={handleSave} disabled={busy || !petName.trim()} className="w-full">
                    {isSaving ? "Saving..." : "Save"}
                  </Button>
                )}
                <Button
                  size="xl"
                  variant="outline"
                  onClick={() => setShowUnpair(true)}
                  disabled={busy}
                  className="w-full border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="mr-2 h-4 w-4" />
                  Unpair pet
                </Button>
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
              This disconnects {petName || "your pet"} from your account. It will show a new pairing code, so you can
              pair it again later or pair a different device.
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
