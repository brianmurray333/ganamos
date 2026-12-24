"use client"

/**
 * Members > Add on a group sheet, for its admins: the admin's family first
 * (one tap each), then a username search. Their own kids are added straight
 * away; anyone else gets an invite and joins when they accept. The rules live
 * on the server (app/api/groups/add-member); this only shows its answers.
 * Also a family's Parents > Add (family): the same search, adults only.
 * The one exception: tapping Add shows "Added" at once, and is undone if the
 * server says no. An invite shows a spinner until it's really sent.
 */

import { useEffect, useRef, useState } from "react"
import { Check, Loader2, Search, Share2 } from "lucide-react"
import { BottomSheet, BottomSheetContent } from "@/components/ui/bottom-sheet"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"
import { SheetHeader } from "./sheet-header"
import { ActionRow, ListBlock, ListRow, PersonAvatar, SectionTitle } from "./sheet-list"

export type AddPerson = {
  id: string
  name: string | null
  username: string | null
  avatarUrl: string | null
  kid: boolean
  state: "added" | "invited" | "requested" | null
}

const STATE_LABEL = { added: "Added", invited: "Invited", requested: "Requested" } as const

export function AddMembersSheet({
  open,
  onOpenChange,
  groupId,
  onShareLink,
  onChanged,
  family = false,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  groupId: string
  /** Share the invite link, for people not on Ganamos yet */
  onShareLink: () => void
  /** Someone was added or invited: the group sheet should reload */
  onChanged: () => void
  /** The group is a family: this finds another parent for it */
  family?: boolean
}) {
  const [suggestions, setSuggestions] = useState<AddPerson[] | null>(null)
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<AddPerson[] | null>(null)
  const [searching, setSearching] = useState(false)
  // What changed since the lists loaded, by person: wins over a list's own state
  const [changed, setChanged] = useState<Record<string, AddPerson["state"]>>({})
  // Requests under way. Each row has its own, so several can be tapped in a row
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set())
  const inFlight = useRef(new Set<string>())
  const needsReload = useRef(false)
  // Read out by screen readers; the button that was tapped goes away
  const [announcement, setAnnouncement] = useState("")
  const searchSeq = useRef(0)

  useEffect(() => {
    if (!open) return
    setQuery("")
    setResults(null)
    setSuggestions(null)
    setChanged({})
    setAnnouncement("")
    let cancelled = false
    fetch(`/api/groups/add-member?groupId=${encodeURIComponent(groupId)}`)
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => !cancelled && setSuggestions(ok ? d.suggestions || [] : []))
      .catch(() => !cancelled && setSuggestions([]))
    return () => {
      cancelled = true
    }
  }, [open, groupId])

  const q = query.trim().replace(/^@/, "")
  useEffect(() => {
    if (q.length < 2) {
      setResults(null)
      setSearching(false)
      return
    }
    const seq = ++searchSeq.current
    setSearching(true)
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/groups/add-member?groupId=${encodeURIComponent(groupId)}&q=${encodeURIComponent(q)}`)
        const d = await r.json()
        if (seq !== searchSeq.current) return
        setResults(r.ok ? d.results || [] : [])
        if (r.status === 429) toast.error("Slow down a little")
      } catch {
        if (seq === searchSeq.current) setResults([])
      } finally {
        if (seq === searchSeq.current) setSearching(false)
      }
    }, 300)
    return () => clearTimeout(t)
  }, [q, groupId])

  const add = async (p: AddPerson) => {
    // A ref, so a double tap can't send twice before the row re-renders
    if (inFlight.current.has(p.id)) return
    inFlight.current.add(p.id)
    setSending(new Set(inFlight.current))
    const name = p.name || p.username || "them"
    try {
      const r = await fetch("/api/groups/add-member", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ groupId, userId: p.id }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(d.error)
      const state = d.state as NonNullable<AddPerson["state"]>
      setChanged((c) => ({ ...c, [p.id]: state }))
      setAnnouncement(`${name}: ${STATE_LABEL[state]}`)
      needsReload.current = true
    } catch (e: any) {
      toast.error(`Couldn't ${p.kid ? "add" : "invite"} ${name}`, { description: e?.message })
    } finally {
      inFlight.current.delete(p.id)
      setSending(new Set(inFlight.current))
      // Once for a run of taps, not once each
      if (inFlight.current.size === 0 && needsReload.current) {
        needsReload.current = false
        onChanged()
      }
    }
  }

  const trailing = (p: AddPerson) => {
    const busy = sending.has(p.id)
    const state = changed[p.id] ?? p.state ?? (busy && p.kid ? "added" : null)
    if (state) {
      return (
        <span
          className={cn(
            "flex h-9 shrink-0 items-center gap-1.5 text-sm font-medium",
            state === "added" ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {state === "added" && (
            <Check
              className="h-5 w-5 text-green-600 duration-200 animate-in zoom-in-50 motion-reduce:animate-none dark:text-green-500"
              strokeWidth={3}
              aria-hidden="true"
            />
          )}
          {STATE_LABEL[state]}
        </span>
      )
    }
    return (
      <button
        type="button"
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={() => add(p)}
        aria-label={`${p.kid ? "Add" : "Invite"} ${p.name || p.username}`}
        className={cn(
          "relative h-9 shrink-0 rounded-full px-4 text-sm font-semibold transition active:scale-95 motion-reduce:active:scale-100",
          p.kid ? "bg-primary text-primary-foreground" : "bg-muted text-foreground",
        )}
      >
        {/* Hidden, not removed, so the button keeps its width */}
        <span className={cn(busy && "invisible")}>{p.kid ? "Add" : "Invite"}</span>
        {busy && <Loader2 className="absolute inset-0 m-auto h-4 w-4 animate-spin" aria-hidden="true" />}
      </button>
    )
  }

  const row = (p: AddPerson) => (
    <ListRow
      key={p.id}
      leading={<PersonAvatar name={p.name || p.username} url={p.avatarUrl} />}
      title={p.name || p.username}
      subtitle={p.username ? `@${p.username}` : undefined}
      trailing={trailing(p)}
    />
  )

  const list = q.length >= 2 ? results : suggestions

  return (
    <BottomSheet open={open} onOpenChange={onOpenChange}>
      <BottomSheetContent
        onDismiss={() => onOpenChange(false)}
        className="h-[calc(var(--sheet-vh,100dvh)*0.88)]"
        header={<SheetHeader title={family ? "Add a parent" : "Add people"} />}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-phi-3 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-2">
          <p role="status" className="sr-only">
            {announcement}
          </p>
          <div className="relative shrink-0">
            <Search className="absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search username"
              aria-label="Search username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={33}
              className="h-12 rounded-full pl-12 text-base"
            />
          </div>

          {family && q.length < 2 && (
            <p className="shrink-0 text-phi-sm text-muted-foreground">
              When they accept, you&apos;ll both be parents to all the kids in the family, with full access to their accounts.
            </p>
          )}

          {q.length < 2 && suggestions && suggestions.length > 0 && <SectionTitle title={family ? "Invited" : "Family"} />}

          {list === null || (q.length >= 2 && searching && !results) ? (
            <div className="flex justify-center py-phi-4">
              <div className="h-6 w-6 animate-spin rounded-full border-b-2 border-primary" />
            </div>
          ) : list.length > 0 ? (
            <ListBlock>{list.map(row)}</ListBlock>
          ) : q.length >= 2 ? (
            <p className="py-phi-4 text-center text-muted-foreground">No one found</p>
          ) : null}

          <ListBlock className="mt-auto">
            <ActionRow icon={<Share2 className="h-5 w-5" />} label="Share invite link" onClick={onShareLink} />
          </ListBlock>
        </div>
      </BottomSheetContent>
    </BottomSheet>
  )
}
