"use client"

import type React from "react"

import { useState } from "react"
import { BottomSheet, BottomSheetContent, BottomSheetTitle } from "@/components/ui/bottom-sheet"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { createBrowserSupabaseClient } from "@/lib/supabase"
import { useAuth } from "@/components/auth-provider"
import { toast } from "@/components/ui/toast"
import { v4 as uuidv4 } from "@/lib/uuid"
import type { Group } from "@/lib/types"
import { Share } from "lucide-react"
import { CopyField } from "@/components/copy-field"

interface CreateGroupDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  userId: string
  onSuccess: (group: Group) => void
}

export function CreateGroupDialog({ open, onOpenChange, userId, onSuccess }: CreateGroupDialogProps) {
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [step, setStep] = useState<"create" | "share">("create")
  const [createdGroup, setCreatedGroup] = useState<Group | null>(null)
  const supabase = createBrowserSupabaseClient()

  const { isConnectedAccount } = useAuth()

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    // Kids don't create groups (the buttons are hidden while viewing as one)
    if (isConnectedAccount) {
      toast.error("Switch to your account to create a group")
      return
    }

    if (!name.trim()) {
      toast.error("Group name required", {
        description: "Please enter a name for your group",
      })
      return
    }

    setIsSubmitting(true)

    try {
      // Generate a unique invite code
      const inviteCode = generateInviteCode()
      const now = new Date().toISOString()

      // Create the group with a random 4-character code; other groups' codes
      // aren't readable, so a clash shows up as a unique violation: try again
      let groupData: any = null
      let groupError: any = null
      for (let attempt = 0; attempt < 5; attempt++) {
        const result = await supabase
          .from("groups")
          .insert({
            name,
            description: description || null,
            created_by: userId,
            created_at: now,
            updated_at: now,
            invite_code: attempt === 0 ? inviteCode : generateInviteCode(),
            group_code: generateGroupCode(),
          })
          .select()
          .single()
        groupData = result.data
        groupError = result.error
        if (!groupError || groupError.code !== "23505") break
      }

      if (groupError) {
        throw groupError
      }

      // Add the creator as an admin member
      const { error: memberError } = await supabase.from("group_members").insert({
        id: uuidv4(),
        group_id: groupData.id,
        user_id: userId,
        role: "admin",
        status: "approved",
        created_at: now,
        updated_at: now,
      })

      if (memberError) {
        throw memberError
      }

      // Store created group and show share step
      const newGroup = {
        ...groupData,
        memberCount: 1,
      }
      setCreatedGroup(newGroup)
      setStep("share")
    } catch (error) {
      console.error("Error creating group:", error)
      toast.error("Error", {
        description: "There was an error creating your group. Please try again.",
      })
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleContinue = () => {
    if (createdGroup) {
      onSuccess(createdGroup)
    }
    handleClose()
  }

  const handleClose = () => {
    // Reset state when dialog closes
    setStep("create")
    setName("")
    setDescription("")
    setCreatedGroup(null)
    onOpenChange(false)
  }

  const inviteUrl = createdGroup?.invite_code 
    ? `https://www.ganamos.earth/groups/join/${createdGroup.invite_code}`
    : ""

  const handleShareLink = async () => {
    const shareText = `Join my group "${createdGroup?.name}" on Ganamos!\n\nUse invite link: ${inviteUrl}\n\nOr enter code: ${createdGroup?.group_code}`
    
    // Check if it's a mobile device and supports native share
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
    
    if (isMobile && navigator.share) {
      try {
        await navigator.share({
          title: `Join ${createdGroup?.name} on Ganamos`,
          text: shareText,
        })
      } catch (error) {
        if ((error as Error).name !== 'AbortError') {
          console.error('Error sharing:', error)
        }
      }
    } else {
      // Desktop fallback - copy to clipboard
      try {
        await navigator.clipboard.writeText(shareText)
        toast.success("Copied to clipboard", {
          description: "Share text copied - paste it in your favorite app",
        })
      } catch (error) {
        console.error("Failed to copy:", error)
      }
    }
  }

  const handleShareCode = async () => {
    const shareText = `Join my group "${createdGroup?.name}" on Ganamos!\n\nEnter group code: ${createdGroup?.group_code}`
    
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
    
    if (isMobile && navigator.share) {
      try {
        await navigator.share({
          title: `Join ${createdGroup?.name} on Ganamos`,
          text: shareText,
        })
      } catch (error) {
        if ((error as Error).name !== 'AbortError') {
          console.error('Error sharing:', error)
        }
      }
    } else {
      try {
        await navigator.clipboard.writeText(shareText)
        toast.success("Copied to clipboard", {
          description: "Share text copied - paste it in your favorite app",
        })
      } catch (error) {
        console.error("Failed to copy:", error)
      }
    }
  }

  // Generate a random invite code
  const generateInviteCode = () => {
    const characters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
    let result = ""
    for (let i = 0; i < 10; i++) {
      result += characters.charAt(Math.floor(Math.random() * characters.length))
    }
    return result
  }

  // Generate a random 4-character group code
  const generateGroupCode = () => {
    const characters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    let result = ""
    for (let i = 0; i < 4; i++) {
      result += characters.charAt(Math.floor(Math.random() * characters.length))
    }
    return result
  }

  return (
    <BottomSheet open={open} onOpenChange={handleClose}>
      <BottomSheetContent
        onDismiss={handleClose}
        aria-describedby={undefined}
        header={
          <div className="px-5 pb-3 pt-1 text-left lg:pt-6">
            <BottomSheetTitle className="pr-10 text-xl font-bold">
              {step === "create" ? "Create New Group" : `Share ${createdGroup?.name} group`}
            </BottomSheetTitle>
          </div>
        }
      >
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 pt-3">
        {step === "create" ? (
          <>
            <form onSubmit={handleSubmit}>
              <div className="grid gap-4 pb-4">
                <div className="grid gap-2">
                  <Label htmlFor="name">Group Name</Label>
                  <Input
                    id="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Enter group name"
                    required
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="description">Description (Optional)</Label>
                  <Textarea
                    id="description"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Describe your group"
                    rows={3}
                  />
                </div>
              </div>
              <div className="space-y-2 pt-2">
                <Button size="xl" type="submit" disabled={isSubmitting} className="w-full">
                  {isSubmitting ? (
                    <div className="flex items-center">
                      <svg
                        className="animate-spin -ml-1 mr-2 h-4 w-4 text-white"
                        xmlns="http://www.w3.org/2000/svg"
                        fill="none"
                        viewBox="0 0 24 24"
                      >
                        <circle
                          className="opacity-25"
                          cx="12"
                          cy="12"
                          r="10"
                          stroke="currentColor"
                          strokeWidth="4"
                        ></circle>
                        <path
                          className="opacity-75"
                          fill="currentColor"
                          d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                        ></path>
                      </svg>
                      Creating...
                    </div>
                  ) : (
                    "Create Group"
                  )}
                </Button>
                <Button size="xl" type="button" variant="outline" onClick={handleClose} className="w-full">
                  Cancel
                </Button>
              </div>
            </form>
          </>
        ) : (
          <>
            <div className="pb-4 space-y-4">
              {/* Invite Link */}
              <div>
                <p className="text-sm font-medium mb-2 flex items-center gap-1">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                  </svg>
                  Invite Link
                </p>
                <div className="flex items-center gap-2">
                  <CopyField
                    value={inviteUrl}
                    label="Copy invite link"
                    valueClassName="font-mono text-sm"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="h-11 w-11 shrink-0"
                    onClick={handleShareLink}
                    title="Share link"
                    aria-label="Share link"
                  >
                    <Share className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
              </div>

              {/* Group Code */}
              <div>
                <p className="text-sm font-medium mb-2 flex items-center gap-1">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                    <circle cx="9" cy="7" r="4" />
                    <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
                    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                  </svg>
                  Group Code
                </p>
                <div className="flex items-center gap-2">
                  <CopyField
                    value={createdGroup?.group_code ?? ""}
                    label="Copy group code"
                    className="pl-11"
                    valueClassName="text-center font-mono text-xl font-bold tracking-widest"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="h-11 w-11 shrink-0"
                    onClick={handleShareCode}
                    title="Share code"
                    aria-label="Share code"
                  >
                    <Share className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            </div>

            {/* Secondary style: the share buttons above are what matters here */}
            <Button
              type="button"
              size="xl"
              variant="outline"
              onClick={handleContinue}
              className="w-full"
            >
              Continue
            </Button>
          </>
        )}
        </div>
      </BottomSheetContent>
    </BottomSheet>
  )
}
