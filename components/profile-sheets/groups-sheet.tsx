"use client"

import { useEffect, useState } from "react"
import { Search } from "lucide-react"
import { BottomSheet, BottomSheetContent } from "@/components/ui/bottom-sheet"
import { Button } from "@/components/ui/button"
import { GroupsList } from "@/components/groups-list"
import { toast } from "@/components/ui/toast"
import type { Group } from "@/lib/types"
import { SheetHeader } from "./sheet-header"
import { ListBlock, ListRow, PersonAvatar, SectionTitle } from "./sheet-list"

type Invite = { groupId: string; groupName: string; inviterName: string | null; inviterAvatarUrl: string | null }

/**
 * The user's groups as a bottom sheet on the profile: find one by code, the
 * list (tap a group to open its sheet) and "Create group" docked at the
 * bottom, always in reach as the list grows. No "Create group" while viewing
 * as a kid (onCreate left out): kids don't create groups.
 * Invites from a group's admins are on top (showInvites; not for kids):
 * Join makes you a member, the X drops the invite.
 */
export function GroupsSheet({
  open,
  onOpenChange,
  userId,
  onCreate,
  onFind,
  onSelect,
  refreshKey,
  showInvites,
  onJoined,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  userId: string | null
  onCreate?: () => void
  onFind: () => void
  onSelect: (group: Group) => void
  /** Changes when a group was created, renamed, left or deleted */
  refreshKey?: number
  /** The signed-in adult's own invites (not while viewing as a kid) */
  showInvites?: boolean
  /** An invite was accepted: the list should reload */
  onJoined?: () => void
}) {
  const [invites, setInvites] = useState<Invite[]>([])
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !showInvites) {
      setInvites([])
      return
    }
    let cancelled = false
    fetch("/api/groups/invites")
      .then((r) => (r.ok ? r.json() : { invites: [] }))
      .then((d) => !cancelled && setInvites(d.invites || []))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [open, showInvites, refreshKey])

  const answer = async (inv: Invite, action: "accept" | "decline") => {
    setBusy(inv.groupId)
    try {
      const r = await fetch("/api/groups/invites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ groupId: inv.groupId, action }),
      })
      const d = await r.json().catch(() => ({}))
      setInvites((list) => list.filter((i) => i.groupId !== inv.groupId))
      if (!r.ok) throw new Error(d.error)
      if (action === "accept") {
        toast.success(`You joined ${inv.groupName}`)
        onJoined?.()
      }
    } catch (e: any) {
      toast.error("Something went wrong", { description: e?.message })
    } finally {
      setBusy(null)
    }
  }

  return (
    <BottomSheet open={open} onOpenChange={onOpenChange}>
      <BottomSheetContent
        onDismiss={() => onOpenChange(false)}
        className="h-[calc(var(--sheet-vh,100dvh)*0.88)]"
        header={<SheetHeader title="Groups" />}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-phi-3 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-2">
          <button
            type="button"
            onClick={onFind}
            className="flex h-12 w-full shrink-0 items-center gap-3 rounded-full border px-4 text-left text-muted-foreground transition-colors hover:border-muted-foreground/40"
          >
            <Search className="h-5 w-5" />
            <span>Find a group by code</span>
          </button>
          {invites.length > 0 && (
            <section className="shrink-0 space-y-phi-2">
              <SectionTitle title="Invites" />
              <ListBlock>
                {invites.map((inv) => (
                  <ListRow
                    key={inv.groupId}
                    leading={<PersonAvatar name={inv.inviterName} url={inv.inviterAvatarUrl} />}
                    title={inv.groupName}
                    subtitle={`From ${(inv.inviterName || "someone").split(" ")[0]}`}
                    trailing={
                      <span className="flex shrink-0 gap-2">
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => answer(inv, "decline")}
                          aria-label={`Decline ${inv.groupName}`}
                          className="h-9 rounded-full bg-muted px-3 text-sm font-medium"
                        >
                          Decline
                        </button>
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => answer(inv, "accept")}
                          className="h-9 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground"
                        >
                          Join
                        </button>
                      </span>
                    }
                  />
                ))}
              </ListBlock>
            </section>
          )}
          {open && userId && <GroupsList key={refreshKey} userId={userId} onSelect={onSelect} />}
        </div>
        {/* Docked: always in reach, whatever the list's length */}
        {onCreate && (
          <div className="shrink-0 bg-background px-5 pb-phi-2 pt-phi-3">
            <Button size="xl" variant="outline" className="w-full" onClick={onCreate}>
              Create group
            </Button>
          </div>
        )}
      </BottomSheetContent>
    </BottomSheet>
  )
}
