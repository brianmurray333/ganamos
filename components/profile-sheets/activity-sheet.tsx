"use client"

import { useEffect, useState } from "react"
import { BottomSheet, BottomSheetContent } from "@/components/ui/bottom-sheet"
import { ActivityFeed, ACTIVITY_FILTERS, type ActivityFilter } from "@/components/activity-feed"
import { cn } from "@/lib/utils"
import { SheetHeader } from "./sheet-header"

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
          <div role="tablist" aria-label="Filter activity" className="sticky top-0 z-10 -mx-5 mb-phi-3 flex gap-2 overflow-x-auto bg-background px-5 pb-phi-2">
            {ACTIVITY_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={filter === f.id}
                onClick={() => setFilter(f.id)}
                className={cn(
                  "h-9 shrink-0 rounded-full px-4 text-sm font-medium transition-colors",
                  filter === f.id
                    ? "bg-gray-900 text-white dark:bg-white dark:text-gray-900"
                    : "bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700",
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
          {open && <ActivityFeed userId={userId} filter={filter} />}
        </div>
      </BottomSheetContent>
    </BottomSheet>
  )
}
