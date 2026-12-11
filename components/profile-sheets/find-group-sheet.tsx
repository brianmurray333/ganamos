"use client"

/**
 * Find a group by its 4-character code and ask to join (the admin approves).
 * Same lookup and join request as the old /groups/search page, as a sheet.
 */

import { useEffect, useState } from "react"
import { ChevronLeft, Search, Users } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { BottomSheet, BottomSheetContent } from "@/components/ui/bottom-sheet"
import { useAuth } from "@/components/auth-provider"
import { createBrowserSupabaseClient } from "@/lib/supabase"
import { toast } from "@/components/ui/toast"
import { v4 as uuidv4 } from "@/lib/uuid"
import { SheetCornerButton, SheetHeader } from "./sheet-header"

type GroupSearchResult = {
  id: string
  name: string
  description: string | null
  group_code: string
  memberCount: number
}

export function FindGroupSheet({
  open,
  onOpenChange,
  onBack,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Shown as a back button when opened from the Groups sheet */
  onBack?: () => void
}) {
  const { user, activeUserId } = useAuth()
  const supabase = createBrowserSupabaseClient()
  const effectiveUserId = activeUserId || user?.id
  const [code, setCode] = useState("")
  const [result, setResult] = useState<GroupSearchResult | null>(null)
  const [error, setError] = useState("")
  const [isSearching, setIsSearching] = useState(false)
  const [isJoining, setIsJoining] = useState(false)

  useEffect(() => {
    if (!open) return
    setCode("")
    setResult(null)
    setError("")
  }, [open])

  const handleSearch = async () => {
    if (code.length !== 4) {
      setError("Please enter a 4-character group code")
      return
    }
    setIsSearching(true)
    setError("")
    setResult(null)
    try {
      const { data: group, error: groupError } = await supabase
        .from("groups")
        .select("id, name, description, group_code")
        .eq("group_code", code)
        .single()
      if (groupError || !group) {
        setError("Group not found. Please check the code and try again.")
        return
      }
      const { count } = await supabase
        .from("group_members")
        .select("*", { count: "exact", head: true })
        .eq("group_id", group.id)
        .eq("status", "approved")
      setResult({ ...group, memberCount: count || 0 })
    } catch (e) {
      console.error("Error searching for group:", e)
      setError("An error occurred while searching. Please try again.")
    } finally {
      setIsSearching(false)
    }
  }

  const handleJoin = async () => {
    if (!effectiveUserId || !result) return
    setIsJoining(true)
    try {
      const { data: existing, error: memberError } = await supabase
        .from("group_members")
        .select("status")
        .eq("group_id", result.id)
        .eq("user_id", effectiveUserId)
        .maybeSingle()
      if (memberError) throw memberError
      if (existing?.status === "approved") {
        toast.error("Already a member", { description: "You are already a member of this group." })
        return
      }
      if (existing?.status === "pending") {
        toast.error("Request pending", { description: "You already have a pending request to join this group." })
        return
      }
      const now = new Date().toISOString()
      const { error: insertError } = await supabase.from("group_members").insert({
        id: uuidv4(),
        group_id: result.id,
        user_id: effectiveUserId,
        role: "member",
        status: "pending",
        created_at: now,
        updated_at: now,
      })
      if (insertError) throw insertError
      toast.success("Request sent", { description: "Your request to join the group has been sent to the admin." })
      // Email the group's admins (fire and forget)
      fetch("/api/email/group-join-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ groupId: result.id, requesterId: effectiveUserId }),
      }).catch((err) => console.error("Failed to send join request email:", err))
      onOpenChange(false)
    } catch (e) {
      console.error("Error requesting to join group:", e)
      toast.error("Error", { description: "Failed to send join request. Please try again." })
    } finally {
      setIsJoining(false)
    }
  }

  return (
    <BottomSheet open={open} onOpenChange={(o) => !isJoining && onOpenChange(o)}>
      <BottomSheetContent
        onDismiss={() => onOpenChange(false)}
        dismissible={!isJoining}
        header={<SheetHeader title="Find a group" />}
      >
        {onBack && (
          <SheetCornerButton side="left" label="Back to groups" onClick={onBack}>
            <ChevronLeft className="h-6 w-6" />
          </SheetCornerButton>
        )}
        <div className="flex min-h-0 flex-1 flex-col gap-phi-4 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-2">
          <form
            className="space-y-phi-2"
            onSubmit={(e) => {
              e.preventDefault()
              handleSearch()
            }}
          >
            <Label htmlFor="group-code">Group code</Label>
            <div className="flex gap-phi-2">
              <Input
                id="group-code"
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 4))
                  setError("")
                  setResult(null)
                }}
                placeholder="ABCD"
                autoCapitalize="characters"
                autoComplete="off"
                className="h-12 text-center font-mono text-lg tracking-widest"
                maxLength={4}
              />
              <Button type="submit" size="icon" className="h-12 w-12 shrink-0" disabled={isSearching || code.length !== 4} aria-label="Search">
                {isSearching ? (
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                ) : (
                  <Search className="h-5 w-5" />
                )}
              </Button>
            </div>
            <p className="text-phi-sm text-muted-foreground">Ask a group admin for its 4-character code. They approve your request to join.</p>
            {error && <p className="text-phi-sm text-destructive">{error}</p>}
          </form>

          {result && (
            <div className="space-y-phi-3 rounded-[13px] border p-4">
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                  <Users className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <p className="truncate font-semibold">{result.name}</p>
                  <p className="text-phi-sm text-muted-foreground">
                    {result.memberCount} {result.memberCount === 1 ? "member" : "members"}
                  </p>
                  {result.description && <p className="mt-1 text-phi-sm text-muted-foreground">{result.description}</p>}
                </div>
              </div>
              <Button size="xl" className="w-full" onClick={handleJoin} disabled={isJoining}>
                {isJoining ? "Sending request..." : "Ask to join"}
              </Button>
            </div>
          )}
        </div>
      </BottomSheetContent>
    </BottomSheet>
  )
}
