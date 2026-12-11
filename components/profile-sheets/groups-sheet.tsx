"use client"

import { Plus, Search } from "lucide-react"
import { BottomSheet, BottomSheetContent } from "@/components/ui/bottom-sheet"
import { GroupsList } from "@/components/groups-list"
import { SheetCornerButton, SheetHeader } from "./sheet-header"

/**
 * The user's groups as a bottom sheet on the profile. "+" (beside the X)
 * creates a group; "Find a group" opens the code search. Both are sheets the
 * profile owns, so this one closes while they're up and back returns here.
 */
export function GroupsSheet({
  open,
  onOpenChange,
  userId,
  onCreate,
  onFind,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  userId: string | null
  onCreate: () => void
  onFind: () => void
}) {
  return (
    <BottomSheet open={open} onOpenChange={onOpenChange}>
      <BottomSheetContent
        onDismiss={() => onOpenChange(false)}
        className="h-[calc(var(--sheet-vh,100dvh)*0.88)]"
        header={<SheetHeader title="Groups" />}
      >
        <SheetCornerButton side="right" label="Create group" onClick={onCreate}>
          <Plus className="h-6 w-6" />
        </SheetCornerButton>
        <div className="flex min-h-0 flex-1 flex-col gap-phi-3 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-2">
          <button
            type="button"
            onClick={onFind}
            className="flex h-12 w-full items-center gap-3 rounded-full border px-4 text-left text-muted-foreground transition-colors hover:border-muted-foreground/40"
          >
            <Search className="h-5 w-5" />
            <span>Find a group by code</span>
          </button>
          {open && userId && <GroupsList userId={userId} />}
        </div>
      </BottomSheetContent>
    </BottomSheet>
  )
}
