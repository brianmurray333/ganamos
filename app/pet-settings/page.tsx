"use client"

import { useState, useEffect, useCallback } from "react"
import { useRouter } from "next/navigation"
import { useAuth } from "@/components/auth-provider"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Cat, Dog, Rabbit, Squirrel, Turtle, Trash2, Check, ArrowLeft } from "lucide-react"
import { OwlIcon } from "@/components/icons/owl-icon"
import { toast } from "@/components/ui/toast"
import { LoadingSpinner } from "@/components/loading-spinner"
import { BottomSheet, BottomSheetContent, BottomSheetDescription, BottomSheetTitle } from "@/components/ui/bottom-sheet"

export default function PetSettingsPage() {
  const router = useRouter()
  const { user, activeUserId } = useAuth()
  const [device, setDevice] = useState<any>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [isUnpairing, setIsUnpairing] = useState(false)
  const [showUnpairDialog, setShowUnpairDialog] = useState(false)
  
  // Form state
  const [petName, setPetName] = useState("")
  const [petType, setPetType] = useState<'cat' | 'dog' | 'rabbit' | 'squirrel' | 'turtle' | 'owl'>('cat')
  const [hasChanges, setHasChanges] = useState(false)

  // Fetch device data
  const fetchDevice = useCallback(async () => {
    const targetUserId = activeUserId || user?.id
    if (!targetUserId) return
    
    try {
      setIsLoading(true)
      const response = await fetch(`/api/device/list?activeUserId=${encodeURIComponent(targetUserId)}`)
      const data = await response.json()

      if (data.success && data.devices && data.devices.length > 0) {
        const firstDevice = data.devices[0]
        setDevice(firstDevice)
        setPetName(firstDevice.pet_name || "")
        setPetType(firstDevice.pet_type || 'cat')
      } else {
        // No device connected, redirect to connect page
        toast.error("No Pet Connected", {
          description: "Please connect a pet first.",
        })
        router.push('/connect-pet')
      }
    } catch (error) {
      console.error('Error fetching device:', error)
      toast.error("Error", {
        description: "Failed to load pet settings.",
      })
    } finally {
      setIsLoading(false)
    }
  }, [router, toast, activeUserId, user?.id])

  useEffect(() => {
    fetchDevice()
  }, [fetchDevice])

  // Check if there are unsaved changes
  useEffect(() => {
    if (device) {
      const nameChanged = petName !== (device.pet_name || "")
      const typeChanged = petType !== (device.pet_type || 'cat')
      setHasChanges(nameChanged || typeChanged)
    }
  }, [petName, petType, device])

  const getPetIcon = (type: string, size: number = 80, color: string = "white") => {
    const iconProps = { size, color, strokeWidth: 1.5 }
    switch (type) {
      case 'dog': return <Dog {...iconProps} />
      case 'rabbit': return <Rabbit {...iconProps} />
      case 'squirrel': return <Squirrel {...iconProps} />
      case 'turtle': return <Turtle {...iconProps} />
      case 'owl': return <OwlIcon size={size} color={color} />
      default: return <Cat {...iconProps} />
    }
  }

  const handleSave = async () => {
    if (!device || !petName.trim()) {
      toast.error("Invalid Name", {
        description: "Please enter a pet name.",
      })
      return
    }

    setIsSaving(true)
    try {
      const targetUserId = activeUserId || user?.id
      const response = await fetch('/api/device/update', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          deviceId: device.id,
          petName: petName.trim(),
          petType,
          activeUserId: targetUserId,
        }),
      })

      const result = await response.json()

      if (result.success) {
        toast.success("Settings Saved", {
          description: "Your pet settings have been updated.",
        })
        // Update local device state
        setDevice({ ...device, pet_name: petName.trim(), pet_type: petType })
        setHasChanges(false)
      } else {
        toast.error("Save Failed", {
          description: result.error || "Failed to update settings.",
        })
      }
    } catch (error) {
      console.error('Error saving settings:', error)
      toast.error("Error", {
        description: "Failed to save settings. Please try again.",
      })
    } finally {
      setIsSaving(false)
    }
  }

  const handleUnpair = async () => {
    if (!device) return

    setIsUnpairing(true)
    try {
      const targetUserId = activeUserId || user?.id
      const response = await fetch('/api/device/remove', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          deviceId: device.id,
          activeUserId: targetUserId,
        }),
      })

      const result = await response.json()

      if (result.success) {
        toast.success("Pet Unpaired", {
          description: "Your device has been disconnected.",
        })
        
        // Clear the pet cache to ensure profile page doesn't show stale data
        const targetUserId = activeUserId || user?.id
        if (targetUserId) {
          localStorage.removeItem(`ganamos_pet_${targetUserId}`)
        }
        
        // Redirect to profile
        router.push('/profile')
      } else {
        toast.error("Unpair Failed", {
          description: result.error || "Failed to unpair device.",
        })
      }
    } catch (error) {
      console.error('Error unpairing device:', error)
      toast.error("Error", {
        description: "Failed to unpair device. Please try again.",
      })
    } finally {
      setIsUnpairing(false)
      setShowUnpairDialog(false)
    }
  }

  if (isLoading) {
    return <LoadingSpinner message="Loading..." />
  }

  if (!device) {
    return null // Will redirect in useEffect
  }

  return (
    // One screen on a phone: header, pet, name, type, then the danger zone
    // pinned to the bottom. Vertical rhythm uses the phi scale (8/13/21/34).
    <div className="flex min-h-[100dvh] flex-col bg-background">
      {/* Header: same pattern as the other profile sub-pages */}
      <div className="mx-auto flex w-full max-w-md items-center gap-phi-3 px-4 py-phi-3">
        <button
          onClick={() => router.back()}
          aria-label="Back"
          className="-ml-2 rounded-full p-2 transition-colors hover:bg-muted"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <h1 className="flex-1 text-xl font-bold">Pet settings</h1>
        {hasChanges && (
          <Button size="sm" onClick={handleSave} disabled={isSaving || !petName.trim()}>
            {isSaving ? "Saving..." : "Save"}
          </Button>
        )}
      </div>

      <div className="mx-auto flex w-full max-w-md flex-1 flex-col gap-phi-5 px-4 pb-[calc(env(safe-area-inset-bottom,0px)+21px)] pt-phi-3">
        {/* Pet */}
        <div className="flex flex-col items-center gap-phi-3">
          <div className="flex h-[89px] w-[89px] items-center justify-center rounded-full bg-gradient-to-br from-purple-400 to-blue-500">
            {getPetIcon(petType, 55)}
          </div>
          <div className="text-center">
            <p className="text-phi-lg font-semibold">{petName || "Your Pet"}</p>
            {device.pairing_code && !device.pairing_code.startsWith("USED-") && (
              <p className="text-phi-sm text-muted-foreground">Pairing code {device.pairing_code}</p>
            )}
          </div>
        </div>

        {/* Name and type: closer together (21px) than the sections around them (34px) */}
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
            {(['cat', 'dog', 'rabbit', 'squirrel', 'turtle', 'owl'] as const).map((type) => (
              <button
                key={type}
                onClick={() => setPetType(type)}
                aria-label={type}
                aria-pressed={petType === type}
                className={`relative flex aspect-golden items-center justify-center rounded-[13px] border-2 transition-colors ${
                  petType === type
                    ? 'border-purple-500 bg-purple-50 text-purple-700 dark:bg-purple-950 dark:text-white'
                    : 'border-border text-foreground hover:border-muted-foreground/40'
                }`}
              >
                {getPetIcon(type, 34, "currentColor")}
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

        {/* Danger zone, pinned to the bottom */}
        <div className="mt-auto space-y-phi-3 border-t pt-phi-4">
          <div className="space-y-phi-1">
            <h2 className="text-phi-base font-semibold text-destructive">Danger zone</h2>
            <p className="text-phi-sm text-muted-foreground">
              Unpair your device to connect it to a different account or reset your pet.
            </p>
          </div>
          <Button
            size="xl"
            variant="destructive"
            onClick={() => setShowUnpairDialog(true)}
            className="w-full"
          >
            <Trash2 className="mr-2 h-4 w-4" />
            Unpair device
          </Button>
        </div>
      </div>

      {/* Unpair confirmation: bottom sheet, like the app's other confirmations */}
      <BottomSheet open={showUnpairDialog} onOpenChange={(open) => !isUnpairing && setShowUnpairDialog(open)}>
        <BottomSheetContent
          onDismiss={() => setShowUnpairDialog(false)}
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
              This disconnects {petName || "your pet"} from your account. You can pair it again later with the same
              pairing code, or pair a different device.
            </BottomSheetDescription>
            <div className="space-y-phi-2">
              <Button size="xl" variant="destructive" onClick={handleUnpair} disabled={isUnpairing} className="w-full">
                {isUnpairing ? (
                  <span className="flex items-center gap-phi-2">
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                    Unpairing...
                  </span>
                ) : (
                  "Unpair device"
                )}
              </Button>
              <Button
                size="xl"
                variant="outline"
                onClick={() => setShowUnpairDialog(false)}
                disabled={isUnpairing}
                className="w-full"
              >
                Cancel
              </Button>
            </div>
          </div>
        </BottomSheetContent>
      </BottomSheet>
    </div>
  )
}

