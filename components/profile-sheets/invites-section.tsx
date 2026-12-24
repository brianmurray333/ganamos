"use client"

import { useEffect, useState } from "react"
import { toast } from "@/components/ui/toast"
import { ListBlock, ListRow, PersonAvatar, SectionTitle } from "./sheet-list"

type Invite = {
  groupId: string
  groupName: string
  family?: boolean
  inviterName: string | null
  inviterAvatarUrl: string | null
}

/**
 * The signed-in adult's own invites, on the Groups sheet and (families only)
 * the Family sheet: Join accepts, Decline drops the invite. Nothing without any.
 */
export function InvitesSection({
  open,
  refreshKey,
  onJoined,
  familyOnly = false,
}: {
  open: boolean
  refreshKey?: number
  /** An invite was accepted: the list should reload */
  onJoined?: () => void
  familyOnly?: boolean
}) {
  const [invites, setInvites] = useState<Invite[]>([])
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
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
  }, [open, refreshKey])

  const shown = familyOnly ? invites.filter((i) => i.family) : invites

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

  if (!shown.length) return null
  return (
    <section className="shrink-0 space-y-phi-2">
      <SectionTitle title="Invites" />
      <ListBlock>
        {shown.map((inv) => (
          <ListRow
            key={inv.groupId}
            leading={<PersonAvatar name={inv.inviterName} url={inv.inviterAvatarUrl} />}
            title={inv.groupName}
            subtitle={`From ${(inv.inviterName || "someone").split(" ")[0]}${inv.family ? " · as a parent" : ""}`}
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
      {shown.some((i) => i.family) && (
        <p className="text-phi-sm text-muted-foreground">
          Joining a family shares the kids: you and its other parents get full access to all of their accounts, yours included.
        </p>
      )}
    </section>
  )
}
