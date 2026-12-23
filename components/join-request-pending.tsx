"use client"

/**
 * What someone sees after asking to join a group, until an admin answers
 * (the group's page and the invite link page).
 */

import { Hourglass } from "lucide-react"
import { Button } from "@/components/ui/button"

export function JoinRequestPending({
  groupName,
  adminName,
  onBack,
}: {
  groupName: string
  /** An admin's name, when known; otherwise "An admin" */
  adminName?: string | null
  onBack: () => void
}) {
  const admin = (adminName || "").trim().split(/\s+/)[0]
  return (
    <div className="container mx-auto flex min-h-[70vh] max-w-md flex-col items-center justify-center px-6 py-10 text-center">
      <div className="mb-6 flex h-20 w-20 items-center justify-center rounded-full bg-primary/10 text-primary">
        <Hourglass className="h-9 w-9" strokeWidth={1.75} aria-hidden />
      </div>
      <p className="mb-2 max-w-full truncate text-sm font-medium text-muted-foreground">{groupName}</p>
      <h1 className="mb-2 text-2xl font-bold">Request sent</h1>
      <p className="mb-10 text-muted-foreground">{admin || "An admin"} will let you in soon.</p>
      <Button size="xl" variant="outline" className="w-full" onClick={onBack}>
        Back to profile
      </Button>
    </div>
  )
}
