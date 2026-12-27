"use client"

/**
 * Account settings as a bottom sheet on the profile: name, username, the
 * phone for texting in chores, theme and feed sort. Same fields and rules as the old /profile/settings page.
 */

import { useEffect, useState } from "react"
import { Check } from "lucide-react"
import { useTheme } from "next-themes"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { BottomSheet, BottomSheetContent } from "@/components/ui/bottom-sheet"
import { useAuth } from "@/components/auth-provider"
import { toast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"
import { SheetHeader } from "./sheet-header"
import { ChoresByTextSection, prefetchTextAJobStatus } from "./chores-by-text-section"

type Sort = "Recent" | "Nearby" | "Reward"
const SORTS: Sort[] = ["Recent", "Nearby", "Reward"]

export function AccountSettingsSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { profile, updateProfile, user, activeUserId } = useAuth()
  const { theme, setTheme } = useTheme()
  const [name, setName] = useState("")
  const [username, setUsername] = useState("")
  const [sort, setSort] = useState<Sort>("Recent")
  const [isSaving, setIsSaving] = useState(false)

  // Load "Text a job" before the sheet opens, so it doesn't pop in late
  useEffect(() => {
    if (user?.id && (!activeUserId || activeUserId === user.id)) prefetchTextAJobStatus(user.id)
  }, [user?.id, activeUserId])

  // Start from the saved values each time the sheet opens
  useEffect(() => {
    if (!open) return
    setName(profile?.name || "")
    setUsername(profile?.username || "")
    try {
      const saved = localStorage.getItem("ganamos_feed_sort")
      if (saved && (SORTS as string[]).includes(saved)) setSort(saved as Sort)
    } catch {}
  }, [open, profile?.name, profile?.username])

  const hasChanges = !!profile && (name !== (profile.name || "") || username !== (profile.username || ""))

  const handleSave = async () => {
    const trimmedName = name.trim()
    const trimmedUsername = username.trim().toLowerCase()
    if (trimmedName.length < 2) {
      toast.error("Invalid Name", { description: "Name must be at least 2 characters long." })
      return
    }
    if (trimmedUsername.length < 3) {
      toast.error("Invalid Username", { description: "Username must be at least 3 characters long." })
      return
    }
    if (!/^[a-z0-9-]+$/.test(trimmedUsername)) {
      toast.error("Invalid Username", { description: "Username can only contain lowercase letters, numbers, and hyphens." })
      return
    }
    setIsSaving(true)
    try {
      await updateProfile({ name: trimmedName, username: trimmedUsername })
      toast.success("Settings saved", { description: "Your profile has been updated." })
    } catch (error: any) {
      toast.error("Update Failed", {
        description: error?.message?.includes("duplicate")
          ? "Username already taken. Please choose another."
          : "Failed to update profile.",
      })
    } finally {
      setIsSaving(false)
    }
  }

  const handleSort = (next: Sort) => {
    setSort(next)
    try {
      localStorage.setItem("ganamos_feed_sort", next)
    } catch {}
    toast.success("Sort preference saved", { description: `Feed will now sort by ${next.toLowerCase()}.` })
  }

  return (
    <BottomSheet open={open} onOpenChange={(o) => !isSaving && onOpenChange(o)}>
      <BottomSheetContent
        onDismiss={() => onOpenChange(false)}
        dismissible={!isSaving}
        onOpenAutoFocus={(e) => {
          // Don't pop the keyboard by focusing the name field
          e.preventDefault()
          ;(e.currentTarget as HTMLElement | null)?.focus()
        }}
        header={<SheetHeader title="Account" />}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-phi-5 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-2">
          <section className="space-y-phi-4">
            <div className="space-y-phi-2">
              <Label htmlFor="settings-name">Name</Label>
              <Input id="settings-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" className="h-12 text-base" />
            </div>
            <div className="space-y-phi-2">
              <Label htmlFor="settings-username">Username</Label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">@</span>
                <Input
                  id="settings-username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                  placeholder="username"
                  className="h-12 pl-8 text-base"
                />
              </div>
              <p className="text-phi-sm text-muted-foreground">Only lowercase letters, numbers, and hyphens</p>
            </div>
            {hasChanges && (
              <Button size="xl" onClick={handleSave} disabled={isSaving} className="w-full">
                {isSaving ? "Saving..." : "Save changes"}
              </Button>
            )}
          </section>

          <ChoresByTextSection open={open} />

          <section className="space-y-phi-2">
            <Label>Theme</Label>
            <div className="grid grid-cols-2 gap-phi-2">
              {(["light", "dark"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTheme(t)}
                  aria-pressed={theme === t}
                  className={cn(
                    "flex flex-col items-center gap-2 rounded-[13px] border-2 p-4 transition-colors",
                    theme === t ? "border-primary bg-primary/5" : "border-border hover:border-muted-foreground/40",
                  )}
                >
                  {t === "light" ? (
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-yellow-500" aria-hidden="true">
                      <circle cx="12" cy="12" r="4" />
                      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
                    </svg>
                  ) : (
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-indigo-500" aria-hidden="true">
                      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
                    </svg>
                  )}
                  <span className="text-sm font-medium capitalize">{t}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="space-y-phi-2">
            <Label>Sort feed by</Label>
            <div className="space-y-phi-2">
              {SORTS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => handleSort(s)}
                  aria-pressed={sort === s}
                  className={cn(
                    "flex h-12 w-full items-center justify-between rounded-[13px] px-4 transition-colors",
                    sort === s ? "border border-primary bg-primary/10" : "bg-muted hover:bg-muted/80",
                  )}
                >
                  <span className="font-medium">{s}</span>
                  {sort === s && <Check className="h-5 w-5 text-primary" />}
                </button>
              ))}
            </div>
          </section>
        </div>
      </BottomSheetContent>
    </BottomSheet>
  )
}
