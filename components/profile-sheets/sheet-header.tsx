"use client"

import type { ReactNode } from "react"
import { BottomSheetTitle } from "@/components/ui/bottom-sheet"
import { cn } from "@/lib/utils"

/**
 * Header for the profile's full sheets (Account settings, Groups, Activity):
 * a centred title, lined up with the sheet's own X (44px, 12px from the top).
 *
 * The header is also the sheet's drag handle, which captures the pointer, so
 * nothing tappable goes in it: buttons beside the title are SheetCornerButtons,
 * placed in the sheet's body and positioned over the header row like the X.
 */
export function SheetHeader({ title, wide = false }: { title: ReactNode; wide?: boolean }) {
  // wide: no corner buttons but the X, so a longer title gets the room up to
  // it and wraps instead of being cut off
  return (
    <div className="px-5 pb-3 lg:pt-3">
      <div className={cn("flex min-h-[40px] items-center justify-center", wide ? "px-12" : "px-24")}>
        <BottomSheetTitle className={cn("text-center text-lg font-semibold", wide ? "text-balance leading-snug" : "truncate")}>
          {title}
        </BottomSheetTitle>
      </div>
    </div>
  )
}

/** A 44px round button on the header row: "left" (e.g. back) or "right" (just inside the X) */
export function SheetCornerButton({
  side,
  label,
  onClick,
  children,
}: {
  side: "left" | "right"
  label: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className={cn(
        "absolute top-3 z-10 flex h-11 w-11 items-center justify-center rounded-full opacity-80 transition-opacity hover:bg-accent hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        side === "left" ? "left-3" : "right-14",
      )}
    >
      {children}
    </button>
  )
}
