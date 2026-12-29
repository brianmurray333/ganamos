"use client"

/**
 * "Who can see this?" for a new job: one row on the form that opens a
 * bottom sheet (the app's BottomSheet with the profile sheets' centred
 * SheetHeader, so the handle and X match every other sheet).
 *
 * The row shows only the choice: "Public", the family group's name, a
 * group's name, or the people's first names ("Kit, Pip"). No counts.
 *
 * The sheet, top to bottom:
 *   Public           a big card
 *   Family           the group with kind = 'family', once, with its avatars
 *   Groups           kind = 'group' only, then "New group" (not for kids)
 *   People           up to 10, checkboxes, username search (never auto-focused)
 *
 * Public, Family or a group is one tap: it's picked and the sheet closes.
 * Ticking people keeps the sheet open with "Done (N)". The job goes to Public,
 * one group, or up to 10 people, never a group and people: picking one clears
 * the other and a one-line note says so (then the sheet stays open so the
 * note is seen). Nothing is greyed out.
 *
 * Presentational: the caller owns the value and passes in the family, the
 * groups and a username search. The family group is an ordinary group in the
 * value ({ kind: "group" }), so the create request doesn't change.
 */

import { useEffect, useMemo, useRef, useState } from "react"
import type { ReactNode } from "react"
import { Check, ChevronRight, Globe, Home, Info, Loader2, Plus, Search, Users } from "lucide-react"
import { BottomSheet, BottomSheetContent, BottomSheetDescription } from "@/components/ui/bottom-sheet"
import { SheetHeader } from "@/components/profile-sheets/sheet-header"
import { cn } from "@/lib/utils"

export type AudiencePerson = {
  id: string
  name?: string | null
  username?: string | null
  avatar_url?: string | null
  /** Family only: co-parents ("parent") are listed before kids */
  role?: "parent" | "kid"
}

export type AudienceGroup = {
  id: string
  name: string
  /** groups.kind: the household is 'family'; everything else 'group' */
  kind?: "group" | "family"
  /** Approved members, when known (shown in the sheet only) */
  memberCount?: number
}

export type PostAudience =
  | { kind: "public" }
  | { kind: "group"; group: AudienceGroup }
  | { kind: "people"; people: AudiencePerson[] }

export const MAX_PEOPLE = 10
export const SEARCH_DEBOUNCE_MS = 250

export type PostAudiencePickerProps = {
  value: PostAudience
  onChange: (value: PostAudience) => void
  /** People offered first under People: co-parents, then kids */
  familyMembers: AudiencePerson[]
  /** The poster's groups, the family group (kind 'family') among them */
  groups: AudienceGroup[]
  /** Approved members of the family group, for its avatars */
  familyGroupMembers?: AudiencePerson[]
  /** Username search; called with the trimmed query (2+ chars, no leading @) */
  searchUsers: (query: string) => Promise<AudiencePerson[]>
  /** The poster: never offered */
  excludeUserId?: string | null
  /** The Public card's second line, in the sheet */
  publicDescription?: string
  /** Shows "New group" under Groups when given */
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
 * Each person's short label: the first name, or @username for people who
 * share a first name with another picked person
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

/** What the form row says: only the choice, never a count */
export function audienceLabel(value: PostAudience): string {
  if (value.kind === "group") return value.group.name
  if (value.kind === "people" && value.people.length) {
    const labels = pillLabels(value.people)
    return value.people.map((p) => labels.get(p.id)).join(", ")
  }
  return "Public"
}

/** Splits the poster's groups: the family group (first one only) and the rest */
export function splitGroups(groups: AudienceGroup[]): { family: AudienceGroup | null; others: AudienceGroup[] } {
  const family = groups.find((g) => g.kind === "family") ?? null
  return { family, others: groups.filter((g) => g.kind !== "family") }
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

function initials(p: AudiencePerson, max = 2) {
  const src = p.name?.trim() || p.username || "?"
  const parts = src.split(/\s+/).filter(Boolean)
  const two = ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase()
  return two.slice(0, max)
}

function PersonAvatar({ person, size, ring }: { person: AudiencePerson; size: number; ring?: boolean }) {
  const ringCls = ring && "ring-2 ring-background"
  if (person.avatar_url) {
    return (
      <img
        src={person.avatar_url}
        alt=""
        className={cn("shrink-0 rounded-full object-cover", ringCls)}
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
        ringCls,
      )}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}
    >
      {initials(person, size < 26 ? 1 : 2)}
    </span>
  )
}

function AvatarStack({ people, size, max = 6 }: { people: AudiencePerson[]; size: number; max?: number }) {
  return (
    <span className="flex -space-x-1.5" aria-hidden>
      {people.slice(0, max).map((p) => (
        <PersonAvatar key={p.id} person={p} size={size} ring />
      ))}
    </span>
  )
}

type Tone = "public" | "family" | "group" | "new"
const TONES: Record<Tone, string> = {
  public: "bg-green-100 text-green-700 dark:bg-green-500/15 dark:text-green-400",
  family: "bg-amber-100 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300",
  group: "bg-orange-100 text-orange-600 dark:bg-orange-500/15 dark:text-orange-300",
  new: "bg-blue-100 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300",
}
const TONE_ICON = { public: Globe, family: Home, group: Users, new: Plus }

function CircleIcon({ tone, size }: { tone: Tone; size: number }) {
  const Icon = TONE_ICON[tone]
  return (
    <span
      aria-hidden
      data-icon={tone}
      className={cn("flex shrink-0 items-center justify-center rounded-full", TONES[tone])}
      style={{ width: size, height: size }}
    >
      <Icon style={{ width: size > 34 ? 20 : 16, height: size > 34 ? 20 : 16 }} />
    </span>
  )
}

function Radio({ on }: { on: boolean }) {
  return on ? (
    <span aria-hidden className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-green-600 text-white">
      <Check className="h-4 w-4" strokeWidth={3} />
    </span>
  ) : (
    <span aria-hidden className="h-6 w-6 shrink-0 rounded-full border-2 border-muted-foreground/30" />
  )
}

function Box({ on }: { on: boolean }) {
  return on ? (
    <span aria-hidden className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-green-600 text-white">
      <Check className="h-4 w-4" strokeWidth={3} />
    </span>
  ) : (
    <span aria-hidden className="h-6 w-6 shrink-0 rounded-md border-2 border-muted-foreground/30" />
  )
}

function peopleCount(n: number | undefined) {
  if (n === undefined) return null
  return `${n} ${n === 1 ? "person" : "people"}`
}

function SectionHead({ label, right }: { label: string; right?: string }) {
  return (
    <div className="flex items-end justify-between px-1 pb-1 pt-5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
      <h3>{label}</h3>
      {right && <span className="font-normal normal-case tracking-normal">{right}</span>}
    </div>
  )
}

export function PostAudiencePicker({
  value,
  onChange,
  familyMembers,
  groups,
  familyGroupMembers = [],
  searchUsers,
  excludeUserId,
  onCreateGroup,
  publicDescription = "Anyone can see this job",
  disabled = false,
  className,
}: PostAudiencePickerProps) {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [query, setQuery] = useState("")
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
  const isPublic = value.kind === "public" || (value.kind === "people" && people.length === 0)
  const q = query.trim().replace(/^@/, "").toLowerCase()
  const { family, others } = useMemo(() => splitGroups(groups), [groups])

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

  // People rows: the family, then anyone already ticked (from an earlier
  // search or a draft), then this search's matches. Ticked people stay put.
  const personRows = useMemo(() => {
    const seen = new Set<string>()
    if (excludeUserId) seen.add(excludeUserId)
    const rows: AudiencePerson[] = []
    const add = (p: AudiencePerson) => {
      if (seen.has(p.id)) return
      seen.add(p.id)
      rows.push(p)
    }
    const fam = [...familyMembers].sort((a, b) => (a.role === "parent" ? 0 : 1) - (b.role === "parent" ? 0 : 1))
    fam.filter((p) => matches(q, p.name, p.username)).forEach(add)
    people.filter((p) => matches(q, p.name, p.username)).forEach(add)
    if (search.q && search.q === q) search.people.forEach(add)
    return rows
  }, [familyMembers, people, excludeUserId, q, search])

  const openSheet = () => {
    if (disabled) return
    setNote(null)
    setQuery("")
    setOpen(true)
  }

  const close = () => {
    setOpen(false)
    setQuery("")
  }

  /** Public, Family or a group: one tap. Closes, unless it cleared people. */
  const pickSingle = (next: PostAudience) => {
    if (people.length) {
      const names = audienceLabel(value)
      setNote(`${names} removed: group or people, not both.`)
      onChange(next)
      return
    }
    setNote(null)
    onChange(next)
    close()
  }

  const togglePerson = (p: AudiencePerson) => {
    const ticked = people.some((x) => x.id === p.id)
    if (ticked) {
      const rest = people.filter((x) => x.id !== p.id)
      setNote(null)
      onChange(rest.length ? { kind: "people", people: rest } : { kind: "public" })
      return
    }
    if (people.length >= MAX_PEOPLE) {
      setNote(`Up to ${MAX_PEOPLE} people. Untick someone to add ${firstName(p)}.`)
      return
    }
    setNote(group ? `${group.name} removed: group or people, not both.` : null)
    onChange({ kind: "people", people: [...people, p] })
  }

  const label = audienceLabel(value)
  const rowKind: Tone | "people" = group
    ? (group.kind ?? groups.find((g) => g.id === group.id)?.kind) === "family"
      ? "family"
      : "group"
    : isPublic
      ? "public"
      : "people"
  const searching = q.length >= 2 && (search.loading || search.q !== q)
  const showFooter = people.length > 0 || note !== null

  const choiceButton = (
    key: string,
    selected: boolean,
    onClick: () => void,
    children: ReactNode,
    big = false,
    extraCls?: string,
  ) => (
    <button
      key={key}
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        big
          ? cn(
              "rounded-[13px] border px-3.5 py-3",
              selected ? "border-green-500 bg-green-500/10" : "border-border bg-muted/30 active:bg-muted",
            )
          : "min-h-[52px] rounded-[10px] px-1 active:bg-muted",
        extraCls,
      )}
    >
      {children}
    </button>
  )

  return (
    <>
      <button
        type="button"
        onClick={openSheet}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Who can see this? ${label}`}
        data-testid="audience-row"
        className={cn(
          "flex min-h-[60px] w-full items-center gap-3 rounded-[13px] border border-input bg-background px-3 py-2 text-left transition-colors active:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-green-500 disabled:cursor-not-allowed disabled:opacity-50",
          className,
        )}
      >
        {rowKind === "people" ? (
          <span className="flex h-9 w-9 shrink-0 items-center">
            <AvatarStack people={people} size={24} max={2} />
          </span>
        ) : (
          <CircleIcon tone={rowKind} size={36} />
        )}
        <span className="min-w-0 flex-1">
          <span className="block text-phi-sm text-muted-foreground">Who can see this?</span>
          <span className="block truncate text-base font-medium leading-tight" data-testid="audience-value">
            {label}
          </span>
        </span>
        <ChevronRight aria-hidden className="h-5 w-5 shrink-0 text-muted-foreground" />
      </button>

      <BottomSheet open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
        <BottomSheetContent
          onDismiss={close}
          className="h-[calc(var(--sheet-vh,100dvh)*0.88)]"
          header={<SheetHeader title="Who can see this job?" wide />}
        >
          <BottomSheetDescription className="sr-only">
            Public, your family, one group, or up to {MAX_PEOPLE} people.
          </BottomSheetDescription>

          {note && (
            <div className="shrink-0 px-4 pb-2">
              <p
                role="status"
                data-testid="audience-note"
                className="flex items-start gap-2 rounded-[10px] bg-amber-100 px-3 py-2 text-phi-sm text-amber-900 dark:bg-amber-400/10 dark:text-amber-100"
              >
                <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" />
                <span>{note}</span>
              </p>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-phi-4">
            <div role="radiogroup" aria-label="Public or family" className="space-y-2.5 pt-1">
              {choiceButton(
                "public",
                isPublic,
                () => pickSingle({ kind: "public" }),
                <>
                  <CircleIcon tone="public" size={40} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[17px] font-semibold leading-tight">Public</span>
                    <span className="mt-0.5 block text-phi-sm text-muted-foreground">{publicDescription}</span>
                  </span>
                  <Radio on={isPublic} />
                </>,
                true,
              )}
              {family &&
                choiceButton(
                  `family:${family.id}`,
                  group?.id === family.id,
                  () => pickSingle({ kind: "group", group: { id: family.id, name: family.name, kind: "family" } }),
                  <>
                    <CircleIcon tone="family" size={40} />
                    <span className="min-w-0 flex-1" data-testid="family-card">
                      <span className="block truncate text-[17px] font-semibold leading-tight">{family.name}</span>
                      <span className="mt-0.5 block text-phi-sm text-muted-foreground">
                        {["Family", peopleCount(family.memberCount ?? (familyGroupMembers.length || undefined))]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      {familyGroupMembers.length > 0 && (
                        <span className="mt-2 block">
                          <AvatarStack people={familyGroupMembers} size={22} />
                        </span>
                      )}
                    </span>
                    <Radio on={group?.id === family.id} />
                  </>,
                  true,
                )}
            </div>

            {(others.length > 0 || onCreateGroup) && (
              <section aria-label="Groups">
                <SectionHead label="Groups" />
                <div role="radiogroup" aria-label="Groups">
                  {others.map((g) =>
                    choiceButton(
                      `group:${g.id}`,
                      group?.id === g.id,
                      () => pickSingle({ kind: "group", group: { id: g.id, name: g.name, kind: "group" } }),
                      <>
                        <CircleIcon tone="group" size={36} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-base font-medium leading-tight">{g.name}</span>
                          {g.memberCount !== undefined && (
                            <span className="block text-phi-sm text-muted-foreground">{peopleCount(g.memberCount)}</span>
                          )}
                        </span>
                        <Radio on={group?.id === g.id} />
                      </>,
                    ),
                  )}
                </div>
                {onCreateGroup && (
                  <button
                    type="button"
                    onClick={() => {
                      close()
                      onCreateGroup()
                    }}
                    className="flex min-h-[48px] w-full items-center gap-3 rounded-[10px] px-1 text-left text-blue-600 active:bg-muted dark:text-blue-300"
                  >
                    <CircleIcon tone="new" size={36} />
                    <span className="text-base">New group</span>
                  </button>
                )}
              </section>
            )}

            <section aria-label="People">
              <SectionHead label="People" right={`up to ${MAX_PEOPLE}`} />
              <label className="mb-1 mt-1 flex h-11 items-center gap-2 rounded-full bg-muted px-3.5 text-muted-foreground focus-within:ring-1 focus-within:ring-green-500">
                <Search aria-hidden className="h-4 w-4 shrink-0" />
                <input
                  type="search"
                  aria-label="Search by username"
                  placeholder="Search by username"
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className="h-full min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
                />
              </label>
              <ul aria-label="People">
                {personRows.map((p) => {
                  const on = people.some((x) => x.id === p.id)
                  const sub = [p.role === "parent" ? "Parent" : p.role === "kid" ? "Kid" : null, p.username ? `@${p.username}` : null]
                    .filter(Boolean)
                    .join(" · ")
                  return (
                    <li key={p.id}>
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={on}
                        onClick={() => togglePerson(p)}
                        className="flex min-h-[52px] w-full items-center gap-3 rounded-[10px] px-1 text-left active:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <PersonAvatar person={p} size={36} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-base font-medium leading-tight">
                            {p.name || (p.username ? `@${p.username}` : "Someone")}
                          </span>
                          {sub && <span className="block truncate text-phi-sm text-muted-foreground">{sub}</span>}
                        </span>
                        <Box on={on} />
                      </button>
                    </li>
                  )
                })}
              </ul>
              {searching && (
                <p className="flex min-h-[44px] items-center gap-2 px-1 text-phi-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  Searching usernames…
                </p>
              )}
              {q && !searching && personRows.length === 0 && (
                <p className="px-1 py-3 text-phi-sm text-muted-foreground">No one matches “{query.trim()}”.</p>
              )}
              {!q && personRows.length === 0 && (
                <p className="px-1 py-3 text-phi-sm text-muted-foreground">Search a username to find someone.</p>
              )}
            </section>
          </div>

          {showFooter && (
            <div className="shrink-0 border-t px-4 pb-3 pt-3">
              <button
                type="button"
                onClick={close}
                className="h-12 w-full rounded-[13px] bg-green-600 text-base font-semibold text-white transition-colors hover:bg-green-700 active:bg-green-700"
              >
                {people.length ? `Done (${people.length})` : "Done"}
              </button>
            </div>
          )}
        </BottomSheetContent>
      </BottomSheet>
    </>
  )
}
