"use client"

/**
 * Members > Add on a group sheet, for its admins: the admin's family first
 * (one tap each), then a username search. Their own kids are added straight
 * away; anyone else gets an invite and joins when they accept. The rules live
 * on the server (app/api/groups/add-member); this only shows its answers.
 */

import { useEffect, useRef, useState } from "react"
import { Search, Share2 } from "lucide-react"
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
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  groupId: string
  /** Share the invite link, for people not on Ganamos yet */
  onShareLink: () => void
  /** Someone was added or invited: the group sheet should reload */
  onChanged: () => void
}) {
  const [suggestions, setSuggestions] = useState<AddPerson[] | null>(null)
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<AddPerson[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const searchSeq = useRef(0)

  useEffect(() => {
    if (!open) return
    setQuery("")
    setResults(null)
    setSuggestions(null)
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

  const setState = (id: string, state: AddPerson["state"]) => {
    const update = (list: AddPerson[] | null) => list?.map((p) => (p.id === id ? { ...p, state } : p)) ?? null
    setSuggestions(update)
    setResults(update)
  }

  const add = async (p: AddPerson) => {
    setBusyId(p.id)
    try {
      const r = await fetch("/api/groups/add-member", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ groupId, userId: p.id }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(d.error)
      setState(p.id, d.state)
      onChanged()
    } catch (e: any) {
      toast.error("Couldn't add", { description: e?.message })
    } finally {
      setBusyId(null)
    }
  }

  const row = (p: AddPerson) => (
    <ListRow
      key={p.id}
      leading={<PersonAvatar name={p.name || p.username} url={p.avatarUrl} />}
      title={p.name || p.username}
      subtitle={p.username ? `@${p.username}` : undefined}
      trailing={
        p.state ? (
          <span className="shrink-0 text-sm text-muted-foreground">{STATE_LABEL[p.state]}</span>
        ) : (
          <button
            type="button"
            disabled={busyId !== null}
            onClick={() => add(p)}
            aria-label={`${p.kid ? "Add" : "Invite"} ${p.name || p.username}`}
            className={cn(
              "h-9 shrink-0 rounded-full px-4 text-sm font-semibold transition-colors disabled:opacity-60",
              p.kid ? "bg-primary text-primary-foreground" : "bg-muted text-foreground",
            )}
          >
            {p.kid ? "Add" : "Invite"}
          </button>
        )
      }
    />
  )

  const list = q.length >= 2 ? results : suggestions

  return (
    <BottomSheet open={open} onOpenChange={onOpenChange}>
      <BottomSheetContent
        onDismiss={() => onOpenChange(false)}
        className="h-[calc(var(--sheet-vh,100dvh)*0.88)]"
        header={<SheetHeader title="Add people" />}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-phi-3 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-2">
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

          {q.length < 2 && suggestions && suggestions.length > 0 && <SectionTitle title="Family" />}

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
