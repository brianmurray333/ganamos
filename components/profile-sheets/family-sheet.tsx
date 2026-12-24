"use client"

/**
 * The family as a bottom sheet on the profile, in three tabs:
 * - Members: Parents (jobs posted, sats paid) and Kids (jobs done, sats
 *   earned), each with + Add: a parent is added with the family link (they
 *   ask to join and a parent approves them here), a kid as a new child
 *   account. Tap anyone for their card: send sats, or remove them (removing
 *   a kid deletes their account: their sats go to you, see lib/remove-kid).
 * - Activity: the family's recent jobs and fixes.
 * - Settings: the daily game time for the kids' pets, and sharing the
 *   family link. A family can't be renamed or deleted.
 */

import { useAnimatedList, type ListItemState } from "@/lib/use-animated-list"
import { useEffect, useState } from "react"
import { useJoinRequestOpens } from "@/lib/join-request-link"
import { useRouter } from "next/navigation"
import { useAuth } from "@/components/auth-provider"
import { openSendSats, SATS_SENT_EVENT } from "@/components/send-sats-sheet"
import { Check, Share2, X } from "lucide-react"
import { BottomSheet, BottomSheetContent, BottomSheetTitle } from "@/components/ui/bottom-sheet"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import { Switch } from "@/components/ui/switch"
import { QUIET_DEFAULT, hourLabel } from "@/lib/quiet-hours"
import { ActivityIcon } from "@/components/activity-feed"
import { cn, formatSatsValue, formatShortAgo } from "@/lib/utils"
import { kidRemovalBlocker, kidRemovalLines, kidRemovedToast, type KidRemovalPreviewView } from "@/lib/remove-kid-text"
import { AddMembersSheet } from "./add-members-sheet"
import { InvitesSection } from "./invites-section"
import { SheetHeader } from "./sheet-header"
import { ActionRow, BalanceSats, ListBlock, ListRow, PersonAvatar, SectionTitle, SheetTabs } from "./sheet-list"

type Member = {
  id: string
  name: string | null
  username: string | null
  avatarUrl: string | null
  role: "parent" | "kid"
  isYou: boolean
  isCreator: boolean
  balance: number | null
  jobs: number
  sats: number
}

type Family = {
  id: string
  isAdmin: boolean
  inviteCode: string | null
  members: Member[]
  pending: { requestId: string; name: string | null; avatarUrl: string | null }[]
  activity: { id: string; type: string; who: string | null; verb: string; title: string | null; reward: number | null; postId: string | null; at: string }[]
  gameTime: { limitMinutes: number | null; day: string | null; kids: Record<string, { seconds: number; bonusMinutes: number }> }
  /** When the pets stay silent; start = end means off */
  quietHours?: { startHour: number; endHour: number }
}

const GAME_CHOICES: { minutes: number | null; label: string }[] = [
  { minutes: null, label: "No limit" },
  { minutes: 15, label: "15 min" },
  { minutes: 30, label: "30 min" },
  { minutes: 45, label: "45 min" },
  { minutes: 60, label: "1 hour" },
  { minutes: 90, label: "1.5 hours" },
]

type Tab = "members" | "activity" | "settings"
const TABS: { id: Tab; label: string }[] = [
  { id: "members", label: "Members" },
  { id: "activity", label: "Activity" },
  { id: "settings", label: "Settings" },
]

/** Today in the phone's time zone, as the pet names its day */
function localDay() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

const firstName = (name: string | null) => (name || "").split(" ")[0] || "Someone"

/** "245 posted · 235k paid": short enough to sit beside a balance */
function statLine(m: Member) {
  const sats = formatSatsValue(m.sats).replace(/ sats$/, "")
  return m.role === "parent" ? `${m.jobs} posted · ${sats} paid` : `${m.jobs} done · ${sats} earned`
}

export function FamilySheet({
  open,
  onOpenChange,
  onAddKid,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Opens the profile's add-child-account flow */
  onAddKid: () => void
}) {
  const router = useRouter()
  const { user, activeUserId, fetchConnectedAccounts } = useAuth()
  // Viewing as a kid: their family, read-only
  const viewingAs = activeUserId && activeUserId !== user?.id ? activeUserId : null
  const [family, setFamily] = useState<Family | null>(null)
  const [state, setState] = useState<"loading" | "ready" | "none" | "error">("loading")
  const [tab, setTab] = useState<Tab>("members")
  const [selected, setSelected] = useState<Member | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  // What removing someone would do, from the server (not the role shown: a
  // kid moved to the parents still has a kid's account): a kid's account
  // deleted (the preview), or "plain" (they just leave). Null while loading.
  const [removal, setRemoval] = useState<KidRemovalPreviewView | "plain" | null>(null)
  const [removalError, setRemovalError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [addParentOpen, setAddParentOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    fetch(`/api/family?day=${localDay()}${viewingAs ? `&as=${encodeURIComponent(viewingAs)}` : ""}`)
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return
        if (!data.success) throw new Error(data.error)
        setFamily(data.family)
        setState(data.family ? "ready" : "none")
      })
      .catch(() => !cancelled && setState((s) => (s === "ready" ? s : "error")))
    return () => {
      cancelled = true
    }
  }, [open, reloadKey, viewingAs])

  const parents = family?.members.filter((m) => m.role === "parent") ?? []
  const kids = family?.members.filter((m) => m.role === "kid") ?? []
  // Someone removed fades out, someone added fades in, instead of a jump
  const parentRows = useAnimatedList(parents, (m) => m.id)
  const kidRows = useAnimatedList(kids, (m) => m.id)

  // For someone not on Ganamos yet: they ask to join, and a parent approves
  const shareLink = async () => {
    if (!family?.inviteCode) return
    const url = `https://www.ganamos.earth/groups/join/${family.inviteCode}`
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: "Join our family on Ganamos", url })
        return
      }
    } catch {
      return // share sheet closed
    }
    try {
      await navigator.clipboard.writeText(url)
      toast.success("Link copied", { description: "Send it to them. When they ask to join, approve them here." })
    } catch {
      toast.error("Couldn't copy the link", { description: url })
    }
  }

  // Send sats opens over the family, so closing it comes back here. By
  // username: a co-parent or their kids aren't the caller's connected accounts
  const sendTo = (m: Member) => {
    setSelected(null)
    openSendSats(m.username ? { to: m.username } : { recipientId: m.id })
  }

  // Review on a family join-request toast: load the requests afresh
  useJoinRequestOpens((t) => {
    if (t.family && open) setReloadKey((k) => k + 1)
  })

  // After a send, balances and activity change
  useEffect(() => {
    if (!open) return
    const reload = () => setReloadKey((k) => k + 1)
    window.addEventListener(SATS_SENT_EVENT, reload)
    return () => window.removeEventListener(SATS_SENT_EVENT, reload)
  }, [open])

  const askRemove = async (m: Member) => {
    setConfirmRemove(true)
    setRemoval(null)
    setRemovalError(null)
    try {
      const res = await fetch(`/api/family/remove-kid?kidId=${encodeURIComponent(m.id)}`, { cache: "no-store" })
      // Not a kid of yours to delete: removing them only takes them out of the family
      if (res.status === 403) return setRemoval("plain")
      const data = await res.json()
      if (!data.success) throw new Error(data.error)
      setRemoval(data.preview)
    } catch (e: any) {
      setRemovalError(e?.message || "Couldn't load their account. Please try again.")
    }
  }

  const removeMember = async (m: Member) => {
    if (!family) return
    setBusy(true)
    try {
      const res = await fetch("/api/family/member", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ familyId: family.id, userId: m.id, action: "remove" }),
      })
      const data = await res.json()
      if (!data.success) throw new Error(data.error)
      if (data.deleted) {
        const t = kidRemovedToast(firstName(m.name), data.moved || 0)
        toast.success(t.title, t.description ? { description: t.description } : undefined)
        // Their tile on the profile goes too
        void fetchConnectedAccounts?.()
      } else {
        toast.success(`${firstName(m.name)} left the family`)
      }
      setSelected(null)
      setReloadKey((k) => k + 1)
    } catch (e: any) {
      toast.error("Couldn't update the family", { description: e?.message })
    } finally {
      setBusy(false)
    }
  }

  const setGameLimit = async (minutes: number | null) => {
    if (!family) return
    setBusy(true)
    try {
      const res = await fetch("/api/family/game-time", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ familyId: family.id, action: "limit", minutes }),
      })
      const data = await res.json()
      if (!data.success) throw new Error(data.error)
      setFamily((f) => (f ? { ...f, gameTime: { ...f.gameTime, limitMinutes: minutes } } : f))
    } catch (e: any) {
      toast.error("Couldn't save game time", { description: e?.message })
    } finally {
      setBusy(false)
    }
  }

  const setQuietHours = async (startHour: number, endHour: number) => {
    if (!family) return
    const before = family.quietHours
    setFamily((f) => (f ? { ...f, quietHours: { startHour, endHour } } : f))
    setBusy(true)
    try {
      const res = await fetch("/api/family/game-time", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ familyId: family.id, action: "quiet", startHour, endHour }),
      })
      const data = await res.json()
      if (!data.success) throw new Error(data.error)
    } catch (e: any) {
      setFamily((f) => (f ? { ...f, quietHours: before } : f))
      toast.error("Couldn't save quiet hours", { description: e?.message })
    } finally {
      setBusy(false)
    }
  }

  const addGameBonus = async (kid: Member) => {
    if (!family) return
    setBusy(true)
    try {
      const res = await fetch("/api/family/game-time", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ familyId: family.id, action: "bonus", kidId: kid.id, day: localDay() }),
      })
      const data = await res.json()
      if (!data.success) throw new Error(data.error)
      setFamily((f) =>
        f
          ? {
              ...f,
              gameTime: {
                ...f.gameTime,
                kids: { ...f.gameTime.kids, [kid.id]: { seconds: f.gameTime.kids[kid.id]?.seconds ?? 0, bonusMinutes: data.bonusMinutes } },
              },
            }
          : f,
      )
      toast.success(`+15 min for ${firstName(kid.name)} today`)
    } catch (e: any) {
      toast.error("Couldn't add time", { description: e?.message })
    } finally {
      setBusy(false)
    }
  }

  const answerRequest = async (requestId: string, action: "approve" | "reject") => {
    if (!family) return
    setBusy(true)
    try {
      const res = await fetch("/api/groups/member-action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ groupMemberId: requestId, action, groupId: family.id }),
      })
      const data = await res.json()
      if (!data.success) throw new Error(data.error)
      setReloadKey((k) => k + 1)
    } catch (e: any) {
      toast.error("Couldn't answer the request", { description: e?.message })
    } finally {
      setBusy(false)
    }
  }

  const row = (m: Member, anim?: ListItemState) => (
    <ListRow
      key={m.id}
      anim={anim}
      onClick={() => {
        setConfirmRemove(false)
        setSelected(m)
      }}
      leading={<PersonAvatar name={m.name} url={m.avatarUrl} />}
      title={
        <>
          {m.name}
          {m.isYou && <span className="font-normal text-muted-foreground"> (you)</span>}
        </>
      }
      subtitle={statLine(m)}
      trailing={m.balance !== null ? <BalanceSats value={m.balance} /> : undefined}
    />
  )

  const membersTab = family && (
    <>
      <section className="space-y-phi-2">
        <SectionTitle title="Parents" addLabel="Add a parent" onAdd={family.isAdmin ? () => setAddParentOpen(true) : undefined} />
        <ListBlock>
          {parentRows.map((r) => row(r.item, r.state))}
          {family.pending.map((p) => (
            <ListRow
              key={p.requestId}
              muted
              leading={<PersonAvatar name={p.name} url={p.avatarUrl} />}
              title={p.name}
              subtitle="Wants to join as a parent"
              trailing={
                <span className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => answerRequest(p.requestId, "reject")}
                    aria-label={`Decline ${p.name}`}
                    className="flex h-10 w-10 items-center justify-center rounded-full bg-muted"
                  >
                    <X className="h-5 w-5" />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => answerRequest(p.requestId, "approve")}
                    aria-label={`Approve ${p.name}`}
                    className="flex h-10 w-10 items-center justify-center rounded-full bg-primary text-primary-foreground"
                  >
                    <Check className="h-5 w-5" />
                  </button>
                </span>
              }
            />
          ))}
        </ListBlock>
      </section>

      <section className="space-y-phi-2">
        <SectionTitle
          title="Kids"
          addLabel="Add a kid"
          onAdd={
            family.isAdmin
              ? () => {
                  onOpenChange(false)
                  onAddKid()
                }
              : undefined
          }
        />
        {kidRows.length === 0 ? (
          <p className="text-phi-sm text-muted-foreground">No kids yet. Add one to give them their own account and pet.</p>
        ) : (
          <ListBlock>{kidRows.map((r) => row(r.item, r.state))}</ListBlock>
        )}
      </section>
    </>
  )

  const limit = family?.gameTime.limitMinutes ?? null
  const quiet = family?.quietHours ?? { ...QUIET_DEFAULT }
  const quietOff = quiet.startHour === quiet.endHour
  const settingsTab = family && (
    <>
      <section className="space-y-phi-2">
      <SectionTitle title="Daily game time" />
      {kids.length === 0 ? (
        <p className="text-phi-sm text-muted-foreground">Add a kid to set limits for their pet.</p>
      ) : (
        <>
          {family.isAdmin ? (
            <div role="radiogroup" aria-label="Daily game time" className="grid grid-cols-3 gap-2">
              {GAME_CHOICES.map((c) => {
                const on = limit === c.minutes
                return (
                  <button
                    key={c.label}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={busy}
                    onClick={() => setGameLimit(c.minutes)}
                    className={cn(
                      "h-12 rounded-[13px] border-2 text-sm font-semibold transition-colors",
                      on ? "border-primary bg-primary/10 text-primary" : "border-border hover:border-muted-foreground/40",
                    )}
                  >
                    {c.label}
                  </button>
                )
              })}
            </div>
          ) : (
            <p className="font-medium">{GAME_CHOICES.find((c) => c.minutes === limit)?.label ?? `${limit} min`}</p>
          )}

          {limit !== null && (
            <ListBlock className="mt-phi-3">
              {kids.map((k) => {
                const t = family.gameTime.kids[k.id] ?? { seconds: 0, bonusMinutes: 0 }
                const allowed = limit + t.bonusMinutes
                const used = Math.min(Math.round(t.seconds / 60), allowed)
                const pct = allowed > 0 ? Math.min(100, (t.seconds / 60 / allowed) * 100) : 0
                return (
                  <ListRow
                    key={k.id}
                    leading={<PersonAvatar name={k.name} url={k.avatarUrl} />}
                    title={firstName(k.name)}
                    subtitle={
                      <span className="flex items-center gap-2">
                        <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                          <span
                            className={cn("block h-full rounded-full", pct >= 85 ? "bg-amber-500" : "bg-primary")}
                            style={{ width: `${pct}%` }}
                          />
                        </span>
                        <span className="whitespace-nowrap">
                          {used}/{allowed} min today
                        </span>
                      </span>
                    }
                    trailing={
                      family.isAdmin ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => addGameBonus(k)}
                          aria-label={`Give ${firstName(k.name)} 15 more minutes today`}
                          className="h-9 shrink-0 whitespace-nowrap rounded-full bg-muted px-3 text-sm font-medium transition-colors hover:bg-muted/70"
                        >
                          +15 min
                        </button>
                      ) : undefined
                    }
                  />
                )
              })}
            </ListBlock>
          )}
        </>
      )}
      </section>

      <section className="space-y-phi-2">
        <SectionTitle title="Quiet hours" />
        <p className="text-phi-sm text-muted-foreground">
          The family&apos;s pets make no beeps or alerts during these hours. Games still play their sounds.
        </p>
        {family.isAdmin ? (
          <>
            <div className="flex items-center justify-between rounded-[13px] border-2 border-border px-4 py-3">
              <span className="font-medium">Quiet hours</span>
              <Switch
                checked={!quietOff}
                disabled={busy}
                onCheckedChange={(on) => (on ? setQuietHours(QUIET_DEFAULT.startHour, QUIET_DEFAULT.endHour) : setQuietHours(quiet.startHour, quiet.startHour))}
                className="h-6 w-11 [&>span]:h-5 [&>span]:w-5"
              />
            </div>
            {!quietOff && (
              <div className="grid grid-cols-2 gap-2">
                {(["startHour", "endHour"] as const).map((k) => (
                  <label key={k} className="block">
                    <span className="mb-1 block text-phi-sm text-muted-foreground">{k === "startHour" ? "From" : "Until"}</span>
                    <select
                      value={quiet[k]}
                      disabled={busy}
                      onChange={(e) => {
                        const h = Number(e.target.value)
                        const next = { ...quiet, [k]: h }
                        if (next.startHour === next.endHour) return // that would turn them off; use the switch
                        setQuietHours(next.startHour, next.endHour)
                      }}
                      className="h-12 w-full rounded-[13px] border-2 border-border bg-background px-3 text-sm font-semibold"
                    >
                      {Array.from({ length: 24 }, (_, h) => (
                        <option key={h} value={h} disabled={h === (k === "startHour" ? quiet.endHour : quiet.startHour)}>
                          {hourLabel(h)}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            )}
          </>
        ) : (
          <p className="font-medium">{quietOff ? "Off" : `${hourLabel(quiet.startHour)} to ${hourLabel(quiet.endHour)}`}</p>
        )}
      </section>

      {family.isAdmin && (
        <ListBlock>
          <ActionRow icon={<Share2 className="h-5 w-5" />} label="Share invite link" onClick={shareLink} />
        </ListBlock>
      )}
    </>
  )

  const activityTab =
    family &&
    (family.activity.length === 0 ? (
      <p className="py-phi-4 text-center text-phi-sm text-muted-foreground">Jobs posted, fixes sent and jobs finished show up here.</p>
    ) : (
      <ListBlock>
        {family.activity.map((a) => (
          <ListRow
            key={a.id}
            onClick={
              a.postId
                ? () => {
                    onOpenChange(false)
                    router.push(`/post/${a.postId}`)
                  }
                : undefined
            }
            leading={<ActivityIcon type={a.type} />}
            title={
              <>
                {firstName(a.who)} {a.verb}
              </>
            }
            meta={formatShortAgo(new Date(a.at))}
            subtitle={a.title || undefined}
            aside={
              a.reward ? (
                <span className="whitespace-nowrap text-sm font-semibold text-emerald-600 dark:text-emerald-400">+{formatSatsValue(a.reward)}</span>
              ) : undefined
            }
          />
        ))}
      </ListBlock>
    ))

  return (
    <>
      <BottomSheet open={open} onOpenChange={onOpenChange}>
        <BottomSheetContent
          onDismiss={() => onOpenChange(false)}
          className="h-[calc(var(--sheet-vh,100dvh)*0.88)]"
          header={<SheetHeader title="Family" />}
        >
          {state === "ready" && family && (
            <div className="shrink-0 px-5 pb-phi-2">
              {/* Settings are the parents' (kids see the members and activity) */}
              <SheetTabs label="Family" tabs={family.isAdmin ? TABS : TABS.filter((t) => t.id !== "settings")} value={tab} onChange={setTab} />
            </div>
          )}
          <div className="flex min-h-0 flex-1 flex-col gap-phi-5 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-2">
            {/* Another parent invited you (kids don't answer invites) */}
            {!viewingAs && (
              <InvitesSection
                open={open}
                familyOnly
                onJoined={() => {
                  setReloadKey((k) => k + 1)
                  void fetchConnectedAccounts?.()
                }}
              />
            )}

            {state === "loading" && (
              <div className="space-y-phi-3">
                <Skeleton className="h-11 w-full rounded-full" />
                <Skeleton className="h-6 w-24" />
                <Skeleton className="h-[130px] w-full rounded-2xl" />
                <Skeleton className="h-6 w-16" />
                <Skeleton className="h-[195px] w-full rounded-2xl" />
              </div>
            )}

            {state === "error" && <p className="py-phi-5 text-center text-muted-foreground">Couldn&apos;t load your family. Try again in a moment.</p>}

            {state === "none" && (
              <p className="py-phi-5 text-center text-muted-foreground">You&apos;re not part of a family yet. A parent can add you with their family&apos;s link.</p>
            )}

            {state === "ready" && family && (tab === "members" ? membersTab : tab === "settings" && family.isAdmin ? settingsTab : tab === "settings" ? membersTab : activityTab)}
          </div>
        </BottomSheetContent>
      </BottomSheet>

      {family?.isAdmin && (
        <AddMembersSheet
          family
          open={open && addParentOpen}
          onOpenChange={setAddParentOpen}
          groupId={family.id}
          onShareLink={shareLink}
          onChanged={() => setReloadKey((k) => k + 1)}
        />
      )}

      {/* One person's card */}
      <BottomSheet open={!!selected} onOpenChange={(o) => !busy && !o && setSelected(null)}>
        <BottomSheetContent onDismiss={() => setSelected(null)} dismissible={!busy}>
          {selected && (
            <div className="flex flex-col items-center gap-phi-4 px-5 pb-phi-4 pt-phi-3">
              <Avatar className="h-20 w-20">
                <AvatarImage src={selected.avatarUrl || undefined} alt="" />
                <AvatarFallback className="text-2xl">{firstName(selected.name).charAt(0)}</AvatarFallback>
              </Avatar>
              <div className="text-center">
                <BottomSheetTitle className="text-xl font-bold">{selected.name}</BottomSheetTitle>
                {selected.username && <p className="text-muted-foreground">@{selected.username}</p>}
                <p className="mt-1 text-phi-sm capitalize text-muted-foreground">{selected.role}</p>
              </div>
              <div className="grid w-full grid-cols-2 gap-phi-2">
                <div className="rounded-[13px] bg-muted p-3 text-center">
                  <p className="text-lg font-semibold">{selected.jobs}</p>
                  <p className="text-phi-sm text-muted-foreground">{selected.role === "parent" ? "jobs posted" : "jobs done"}</p>
                </div>
                <div className="rounded-[13px] bg-muted p-3 text-center">
                  <p className="text-lg font-semibold">{formatSatsValue(selected.sats)}</p>
                  <p className="text-phi-sm text-muted-foreground">{selected.role === "parent" ? "paid" : "earned"}</p>
                </div>
              </div>

              {confirmRemove ? (
                <div className="w-full space-y-phi-2">
                  {removalError ? (
                    <p className="text-center text-phi-sm text-destructive">{removalError}</p>
                  ) : !removal ? (
                    <p className="text-center text-phi-sm text-muted-foreground" aria-busy="true">Checking {firstName(selected.name)}&apos;s account...</p>
                  ) : removal === "plain" ? (
                    <p className="text-center text-phi-sm text-muted-foreground">
                      {`${firstName(selected.name)} leaves the family. You can add them again with the family link.`}
                    </p>
                  ) : (
                    <div className="space-y-1 text-center text-phi-sm text-muted-foreground" data-testid="remove-kid-summary">
                      {kidRemovalLines(removal).map((line) => (
                        <p key={line}>{line}</p>
                      ))}
                      {kidRemovalBlocker(removal) && <p className="font-medium text-destructive">{kidRemovalBlocker(removal)}</p>}
                    </div>
                  )}
                  <Button
                    size="xl"
                    variant="destructive"
                    className="w-full"
                    disabled={busy || !removal || (removal !== "plain" && !!kidRemovalBlocker(removal))}
                    onClick={() => removeMember(selected)}
                  >
                    {busy
                      ? "Removing..."
                      : removal && removal !== "plain" && removal.kind === "managed"
                        ? `Delete ${firstName(selected.name)}'s account`
                        : `Remove ${firstName(selected.name)}`}
                  </Button>
                  <Button size="xl" variant="outline" className="w-full" disabled={busy} onClick={() => setConfirmRemove(false)}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <div className="w-full space-y-phi-2">
                  {!selected.isYou && (
                    <Button size="xl" className="w-full" onClick={() => sendTo(selected)}>
                      Send sats
                    </Button>
                  )}
                  {family?.isAdmin && !selected.isYou && !selected.isCreator && (
                    <Button
                      size="xl"
                      variant="outline"
                      className="w-full border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive"
                      onClick={() => void askRemove(selected)}
                    >
                      Remove from family
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}
        </BottomSheetContent>
      </BottomSheet>
    </>
  )
}
