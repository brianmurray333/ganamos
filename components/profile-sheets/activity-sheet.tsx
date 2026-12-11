"use client"

import { useEffect, useState } from "react"
import { BottomSheet, BottomSheetContent } from "@/components/ui/bottom-sheet"
import { ActivityFeed, ACTIVITY_FILTERS, type ActivityFilter } from "@/components/activity-feed"
import { SheetHeader } from "./sheet-header"
import { SheetTabs } from "./sheet-list"

/** Activity as a bottom sheet on the profile, with All / Posted / Fixed / Sats filters */
export function ActivitySheet({
  open,
  onOpenChange,
  userId,
  initialFilter = "all",
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  userId: string | null
  initialFilter?: ActivityFilter
}) {
  const [filter, setFilter] = useState<ActivityFilter>(initialFilter)
  useEffect(() => {
    if (open) setFilter(initialFilter)
  }, [open, initialFilter])

  return (
    <BottomSheet open={open} onOpenChange={onOpenChange}>
      <BottomSheetContent
        onDismiss={() => onOpenChange(false)}
        // A list: open tall so it doesn't jump as rows load
        className="h-[calc(var(--sheet-vh,100dvh)*0.88)]"
        header={<SheetHeader title="Activity" />}
      >
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-1">
          <div className="sticky top-0 z-10 -mx-5 mb-phi-2 bg-background px-5 pb-phi-2">
            <SheetTabs label="Filter activity" tabs={ACTIVITY_FILTERS} value={filter} onChange={setFilter} />
          </div>
          {open && <ActivityFeed userId={userId} filter={filter} />}
        </div>
      </BottomSheetContent>
    </BottomSheet>
  )
}
