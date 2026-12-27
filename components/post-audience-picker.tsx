"use client"

/**
 * "Post to" picker for a new job: a tokenized To-style field.
 *
 * Empty means Public. Tapping a person adds a pill (up to MAX_PEOPLE);
 * tapping a group makes it the only pill. Groups and people don't mix:
 * while a group is picked, people can't be added, and while people are
 * picked, groups are hidden.
 *
 * Presentational: the caller owns the value and passes in the family,
 * the groups and a username search.
 */

import { useEffect, useId, useMemo, useRef, useState } from "react"
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react"
import { Globe, Loader2, Plus, User, Users, X } from "lucide-react"
import { cn } from "@/lib/utils"

export type AudiencePerson = {
  id: string
  name?: string | null
  username?: string | null
  avatar_url?: string | null
  /** Family only: co-parents ("parent") are listed before kids */
  role?: "parent" | "kid"
}

export type AudienceGroup = { id: string; name: string }

export type PostAudience =
  | { kind: "public" }
  | { kind: "group"; group: AudienceGroup }
  | { kind: "people"; people: AudiencePerson[] }

export const MAX_PEOPLE = 10
export const SEARCH_DEBOUNCE_MS = 250

export type PostAudiencePickerProps = {
  value: PostAudience
  onChange: (value: PostAudience) => void
  familyMembers: AudiencePerson[]
  groups: AudienceGroup[]
  /** Username search; called with the trimmed query (2+ chars, no leading @) */
  searchUsers: (query: string) => Promise<AudiencePerson[]>
  /** The poster: never offered */
  excludeUserId?: string | null
  /** Placeholder while empty (Public) */
  publicLabel?: string
  /** Shown as the last suggestion ("Create new group") when given */
  onCreateGroup?: () => void
  disabled?: boolean
  className?: string
}

export function firstName(p: AudiencePerson): string {
  const name = p.name?.trim()
  if (name) return name.split(/\s+/)[0]
  return p.username ? `@${p.username}` : "Someone"
}

/**
 * What each pill says: the first name, or @username for people who share a
 * first name with another pill
 */
export function pillLabels(people: AudiencePerson[]): Map<string, string> {
  const counts = new Map<string, number>()
  for (const p of people) {
    const key = firstName(p).toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const labels = new Map<string, string>()
  for (const p of people) {
    const first = firstName(p)
    labels.set(p.id, (counts.get(first.toLowerCase()) ?? 0) > 1 && p.username ? `@${p.username}` : first)
  }
  return labels
}

function matches(q: string, ...fields: (string | null | undefined)[]) {
  if (!q) return true
  return fields.some((f) => f?.toLowerCase().includes(q))
}

const AVATAR_TINTS = [
  "bg-sky-100 text-sky-800 dark:bg-sky-500/25 dark:text-sky-100",
  "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/25 dark:text-emerald-100",
  "bg-amber-100 text-amber-800 dark:bg-amber-500/25 dark:text-amber-100",
  "bg-rose-100 text-rose-800 dark:bg-rose-500/25 dark:text-rose-100",
  "bg-violet-100 text-violet-800 dark:bg-violet-500/25 dark:text-violet-100",
  "bg-teal-100 text-teal-800 dark:bg-teal-500/25 dark:text-teal-100",
]

function initials(p: AudiencePerson) {
  const src = p.name?.trim() || p.username || "?"
  const parts = src.split(/\s+/).filter(Boolean)
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase()
}

function PersonAvatar({ person, size }: { person: AudiencePerson; size: number }) {
  if (person.avatar_url) {
    return (
      <img
        src={person.avatar_url}
        alt=""
        className="shrink-0 rounded-full object-cover"
        style={{ width: size, height: size }}
      />
    )
  }
  let h = 0
  for (const c of person.id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full font-semibold",
        AVATAR_TINTS[h % AVATAR_TINTS.length],
      )}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}
    >
      {initials(person)}
    </span>
  )
}

function GroupAvatar({ size }: { size: number }) {
  return (
    <span
      aria-hidden
      className="flex shrink-0 items-center justify-center rounded-full bg-orange-100 text-orange-600 dark:bg-orange-500/20 dark:text-orange-300"
      style={{ width: size, height: size }}
    >
      <Users style={{ width: size * 0.5, height: size * 0.5 }} />
    </span>
  )
}

type Option =
  | { key: string; kind: "person"; person: AudiencePerson; disabled: boolean }
  | { key: string; kind: "group"; group: AudienceGroup; disabled: false }

export function PostAudiencePicker({
  value,
  onChange,
  familyMembers,
  groups,
  searchUsers,
  excludeUserId,
  onCreateGroup,
  publicLabel = "Public · anyone can see this job",
  disabled = false,
  className,
}: PostAudiencePickerProps) {
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState("")
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [search, setSearch] = useState<{ q: string; people: AudiencePerson[]; loading: boolean }>({
    q: "",
    people: [],
    loading: false,
  })
  const searchSeq = useRef(0)
  // Read through a ref so an inline searchUsers doesn't restart the search
  const searchUsersRef = useRef(searchUsers)
  searchUsersRef.current = searchUsers

  const people = value.kind === "people" ? value.people : []
  const group = value.kind === "group" ? value.group : null
  const atCap = people.length >= MAX_PEOPLE
  const q = query.trim().replace(/^@/, "").toLowerCase()

  // Username search: debounced; an answer to an older query is dropped
  useEffect(() => {
    const seq = ++searchSeq.current
    if (q.length < 2) {
      setSearch({ q: "", people: [], loading: false })
      return
    }
    setSearch((s) => ({ ...s, loading: true }))
    const t = setTimeout(async () => {
      let found: AudiencePerson[] = []
      try {
        found = await searchUsersRef.current(q)
      } catch {
        found = []
      }
      if (seq !== searchSeq.current) return
      setSearch({ q, people: found, loading: false })
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [q])

  const { familyOpts, groupOpts, otherOpts } = useMemo(() => {
    const taken = new Set(people.map((p) => p.id))
    if (excludeUserId) taken.add(excludeUserId)
    const personDisabled = !!group || atCap
    const family = [...familyMembers]
      .sort((a, b) => (a.role === "parent" ? 0 : 1) - (b.role === "parent" ? 0 : 1))
      .filter((p) => !taken.has(p.id) && matches(q, p.name, p.username))
    const familyIds = new Set(familyMembers.map((p) => p.id))
    const others =
      search.q && search.q === q
        ? search.people.filter((p) => !taken.has(p.id) && !familyIds.has(p.id))
        : []
    const groupList = people.length > 0 ? [] : groups.filter((g) => g.id !== group?.id && matches(q, g.name))
    return {
      familyOpts: family.map<Option>((p) => ({ key: `p:${p.id}`, kind: "person", person: p, disabled: personDisabled })),
      groupOpts: groupList.map<Option>((g) => ({ key: `g:${g.id}`, kind: "group", group: g, disabled: false })),
      otherOpts: others.map<Option>((p) => ({ key: `p:${p.id}`, kind: "person", person: p, disabled: personDisabled })),
    }
  }, [familyMembers, groups, people, group, atCap, excludeUserId, q, search])

  const options = [...familyOpts, ...groupOpts, ...otherOpts]
  const enabled = options.filter((o) => !o.disabled)
  const activeKey = enabled[Math.min(active, enabled.length - 1)]?.key

  useEffect(() => setActive(0), [q, value])

  // Close when focus or a tap goes outside
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener("pointerdown", onDown)
    return () => document.removeEventListener("pointerdown", onDown)
  }, [open])

  const pick = (o: Option) => {
    if (o.disabled) return
    if (o.kind === "group") {
      onChange({ kind: "group", group: o.group })
    } else {
      if (group || atCap) return
      onChange({ kind: "people", people: [...people, o.person] })
    }
    setQuery("")
    inputRef.current?.focus()
  }

  const removePerson = (id: string) => {
    const next = people.filter((p) => p.id !== id)
    onChange(next.length ? { kind: "people", people: next } : { kind: "public" })
    inputRef.current?.focus()
  }

  const clearGroup = () => {
    onChange({ kind: "public" })
    inputRef.current?.focus()
  }

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace" && query === "") {
      if (people.length) {
        e.preventDefault()
        removePerson(people[people.length - 1].id)
      } else if (group) {
        e.preventDefault()
        clearGroup()
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault()
      setOpen(true)
      setActive((i) => Math.min(i + 1, Math.max(enabled.length - 1, 0)))
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setActive((i) => Math.max(i - 1, 0))
    } else if (e.key === "Enter") {
      const o = enabled.find((x) => x.key === activeKey)
      if (open && o) {
        e.preventDefault()
        pick(o)
      }
    } else if (e.key === "Escape") {
      setOpen(false)
    }
  }

  const labels = pillLabels(people)
  const isEmpty = value.kind === "public" || (value.kind === "people" && people.length === 0)
  const searching = q.length >= 2 && (search.loading || search.q !== q)
  const showList = open && !disabled
  const nothing = q && options.length === 0 && !searching

  const LeadIcon = group ? Users : people.length ? User : Globe

  const row = (o: Option): ReactNode => {
    const selected = o.key === activeKey
    return (
      <li
        key={o.key}
        id={`${listId}-${o.key}`}
        role="option"
        aria-selected={selected}
        aria-disabled={o.disabled || undefined}
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => pick(o)}
        className={cn(
          "flex min-h-[48px] items-center gap-3 px-3 py-1.5",
          o.disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer active:bg-muted",
          selected && !o.disabled && "bg-muted/70",
        )}
      >
        {o.kind === "person" ? <PersonAvatar person={o.person} size={32} /> : <GroupAvatar size={32} />}
        <div className="min-w-0 flex-1">
          <div className="truncate text-base font-medium leading-tight">
            {o.kind === "person" ? o.person.name || o.person.username : o.group.name}
          </div>
          <div className="truncate text-phi-sm text-muted-foreground">
            {o.kind === "person" ? (o.person.username ? `@${o.person.username}` : "") : "Group members only"}
          </div>
        </div>
      </li>
    )
  }

  const header = (label: string) => (
    <li role="presentation" className="px-3 pb-1 pt-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
      {label}
    </li>
  )

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <div
        onClick={() => inputRef.current?.focus()}
        className={cn(
          "flex min-h-12 w-full cursor-text flex-wrap items-center gap-1.5 rounded-[13px] border border-input bg-background py-[7px] pl-3 pr-2 transition-colors",
          showList && "border-green-500 ring-1 ring-green-500",
          disabled && "cursor-not-allowed opacity-50",
        )}
      >
        <LeadIcon
          aria-hidden
          className={cn(
            "mr-0.5 h-[18px] w-[18px] shrink-0",
            group ? "text-orange-600" : people.length ? "text-purple-600" : "text-green-600",
          )}
        />

        {group && (
          <span className="flex h-8 max-w-full items-center gap-1.5 rounded-full bg-orange-100 pl-1 pr-1 text-orange-900 dark:bg-orange-500/20 dark:text-orange-100">
            <GroupAvatar size={24} />
            <span className="truncate text-phi-sm font-semibold">{group.name}</span>
            <PillRemove label={`Remove ${group.name}`} onRemove={clearGroup} />
          </span>
        )}

        {people.map((p) => (
          <span
            key={p.id}
            className="flex h-8 max-w-full items-center gap-1.5 rounded-full bg-purple-100 pl-1 pr-1 text-purple-900 dark:bg-purple-500/20 dark:text-purple-100"
          >
            <PersonAvatar person={p} size={24} />
            <span className="truncate text-phi-sm font-semibold">{labels.get(p.id)}</span>
            <PillRemove label={`Remove ${labels.get(p.id)}`} onRemove={() => removePerson(p.id)} />
          </span>
        ))}

        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="Post to"
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showList && activeKey ? `${listId}-${activeKey}` : undefined}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="done"
          disabled={disabled || atCap}
          value={query}
          placeholder={isEmpty ? publicLabel : group ? "" : atCap ? "" : "Add someone"}
          onChange={(e) => {
            setQuery(e.target.value)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          className="h-8 min-w-[7rem] flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
        />
      </div>

      {atCap && (
        <p className="mt-1.5 px-1 text-phi-sm text-muted-foreground" data-testid="audience-hint">
          Up to {MAX_PEOPLE} people.
        </p>
      )}

      {showList && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Post to suggestions"
          onPointerDown={(e) => e.preventDefault()}
          className="absolute left-0 right-0 top-full z-50 mt-1.5 max-h-[26rem] overflow-y-auto rounded-[13px] border bg-popover pb-1 text-popover-foreground shadow-lg"
        >
          {group && (familyOpts.length > 0 || otherOpts.length > 0) && (
            <li role="presentation" className="border-b px-3 py-2.5 text-phi-sm text-muted-foreground">
              Remove the group to pick people.
            </li>
          )}
          {familyOpts.length > 0 && header("Family")}
          {familyOpts.map(row)}
          {groupOpts.length > 0 && header("Groups")}
          {groupOpts.map(row)}
          {otherOpts.length > 0 && header("Other people")}
          {otherOpts.map(row)}
          {searching && (
            <li role="presentation" className="flex min-h-[44px] items-center gap-2 px-3 text-phi-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              Searching usernames…
            </li>
          )}
          {nothing && (
            <li role="presentation" className="px-3 py-3 text-phi-sm text-muted-foreground">
              No one matches “{query.trim()}”.
            </li>
          )}
          {!q && options.length === 0 && (
            <li role="presentation" className="px-3 py-3 text-phi-sm text-muted-foreground">
              Type a username to find someone.
            </li>
          )}
          {onCreateGroup && people.length === 0 && (
            <li
              role="option"
              aria-selected={false}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => {
                setOpen(false)
                setQuery("")
                inputRef.current?.blur()
                onCreateGroup()
              }}
              className="mt-1 flex min-h-[48px] cursor-pointer items-center gap-3 border-t px-3 py-1.5 active:bg-muted"
            >
              <span
                aria-hidden
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-100 text-blue-600 dark:bg-blue-500/20 dark:text-blue-300"
              >
                <Plus className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-base font-medium leading-tight">Create new group</div>
                <div className="truncate text-phi-sm text-muted-foreground">Start a private group</div>
              </div>
            </li>
          )}
        </ul>
      )}
    </div>
  )
}

/** The pill's ×: drawn small, but its tap area is 44px */
function PillRemove({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onPointerDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation()
        onRemove()
      }}
      className="relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full opacity-70 hover:opacity-100 after:absolute after:-inset-2.5 after:content-['']"
    >
      <X className="h-3.5 w-3.5" aria-hidden />
    </button>
  )
}
