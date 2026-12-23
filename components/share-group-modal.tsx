"use client"

import type React from "react"
import { BottomSheet, BottomSheetContent, BottomSheetTitle } from "@/components/ui/bottom-sheet"
import { Button } from "@/components/ui/button"
import { CopyField } from "@/components/copy-field"
import { Users, Link as LinkIcon } from "lucide-react"
import type { Group } from "@/lib/types"

interface ShareGroupModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  group: Group | null
  onDone: () => void
}

export function ShareGroupModal({ open, onOpenChange, group, onDone }: ShareGroupModalProps) {
  if (!group) return null

  const inviteUrl = `${typeof window !== 'undefined' ? window.location.origin : ''}/groups/join/${group.invite_code}`
  const groupCode = group.group_code || group.invite_code?.substring(0, 4).toUpperCase()

  const handleDone = () => {
    onDone()
    onOpenChange(false)
  }

  return (
    <BottomSheet open={open} onOpenChange={onOpenChange}>
      <BottomSheetContent
        onDismiss={() => onOpenChange(false)}
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          ;(e.currentTarget as HTMLElement | null)?.focus()
        }}
        aria-describedby={undefined}
        header={
          <div className="px-5 pb-3 pt-1 text-left lg:pt-6">
            <BottomSheetTitle className="flex items-center gap-2 pr-10 text-xl font-bold">
              <Users className="w-5 h-5 text-primary" />
              Share "{group.name}"
            </BottomSheetTitle>
          </div>
        }
      >
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 pt-3">
        <div className="space-y-6 pb-4">
          {/* Group Info */}
          <div className="bg-muted p-4 rounded-lg">
            <p className="text-sm text-muted-foreground mb-1">Your group has been created!</p>
            <p className="text-sm font-medium">{group.name}</p>
            {group.description && (
              <p className="text-sm text-muted-foreground mt-1">{group.description}</p>
            )}
          </div>

          {/* Invite Link */}
          <div className="space-y-2">
            <label className="text-sm font-semibold flex items-center gap-2">
              <LinkIcon className="w-4 h-4" />
              Invite Link
            </label>
            <CopyField value={inviteUrl} label="Copy invite link" valueClassName="font-mono text-xs" />
            <p className="text-xs text-muted-foreground">
              Share this link with people you want to invite to your group
            </p>
          </div>

          {/* Group Code */}
          {groupCode && (
            <div className="space-y-2">
              <label className="text-sm font-semibold flex items-center gap-2">
                <Users className="w-4 h-4" />
                Group Code
              </label>
              <CopyField
                value={groupCode}
                label="Copy group code"
                className="pl-11"
                valueClassName="text-center text-lg font-bold tracking-wider"
              />
              <p className="text-xs text-muted-foreground">
                People can join by entering this code in the app
              </p>
            </div>
          )}

          {/* Info Box */}
          <div className="bg-muted/50 p-3 rounded-lg">
            <p className="text-xs text-muted-foreground">
              💡 <strong>Tip:</strong> You can invite more members later from the group settings page
            </p>
          </div>
        </div>

        <div className="pt-2">
          <Button
            size="xl"
            type="button"
            onClick={handleDone}
            className="w-full bg-green-600 hover:bg-green-700 text-white"
          >
            Done - Continue with Post
          </Button>
        </div>
        </div>
      </BottomSheetContent>
    </BottomSheet>
  )
}
