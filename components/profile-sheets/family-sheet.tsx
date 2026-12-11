"use client"

/**
 * The family as a bottom sheet on the profile.
 *
 * Parents (jobs posted, sats paid) and Kids (jobs done, sats earned, balance),
 * each with + Add: a parent is added with the family link (they ask to join
 * and a parent approves them here), a kid as a new child account. Tap anyone
 * for their card: send sats, and for a parent acting on someone else, move a
 * kid to the parents or remove them. Below, the family's rewards and activity.
 */

import { useEffect, useState } from "react"
import Image from "next/image"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Check, ChevronRight, Plus, X } from "lucide-react"
import { BottomSheet, BottomSheetContent, BottomSheetTitle } from "@/components/ui/bottom-sheet"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import { cn, formatSatsValue, formatTimeAgo } from "@/lib/utils"
import { SheetHeader } from "./sheet-header"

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
  rewards: { id: string; title: string; reward: number; kid: string | null; fixedAt: string }[]
  activity: { id: string; who: string | null; verb: string; title: string | null; reward: number | null; postId: string | null; at: string }[]
  gameTime: { limitMinutes: number | null; day: string | null; kids: Record<string, { seconds: number; bonusMinutes: number }> }
}

const GAME_CHOICES: (number | null)[] = [null, 15, 30, 45, 60, 90]

/** Today in the phone's time zone, as the pet names its day */
function localDay() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

const firstName = (name: string | null) => (name || "").split(" ")[0] || "Someone"

function BalanceSats({ value }: { value: number }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-sm font-semibold">
      <Image src="/images/bitcoin-logo.png" alt="" width={14} height={14} className="h-3.5 w-3.5 object-contain" />
      {formatSatsValue(value)}
    </span>
  )
}

function statLine(m: Member) {
  const jobs = `${m.jobs} ${m.jobs === 1 ? "job" : "jobs"}`
  return m.role === "parent"
    ? `${jobs} posted · ${formatSatsValue(m.sats)} paid`
    : `${jobs} done · ${formatSatsValue(m.sats)} earned`
}

function SectionTitle({ title, onAdd, addLabel }: { title: string; onAdd?: () => void; addLabel: string }) {
  return (
    <div className="flex items-center justify-between">
      <h3 className="text-lg font-semibold">{title}</h3>
      {onAdd && (
        <button
          type="button"
          onClick={onAdd}
          aria-label={addLabel}
          className="flex h-9 items-center gap-1 rounded-full bg-muted px-3 text-sm font-medium transition-colors hover:bg-muted/70"
        >
          <Plus className="h-4 w-4" />
          Add
        </button>
      )}
    </div>
  )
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
  const [family, setFamily] = useState<Family | null>(null)
  const [state, setState] = useState<"loading" | "ready" | "none" | "error">("loading")
  const [tab, setTab] = useState<"rewards" | "activity">("rewards")
  const [selected, setSelected] = useState<Member | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    fetch(`/api/family?day=${localDay()}`)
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
  }, [open, reloadKey])

  const parents = family?.members.filter((m) => m.role === "parent") ?? []
  const kids = family?.members.filter((m) => m.role === "kid") ?? []

  const addParent = async () => {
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

  const sendTo = (m: Member) => {
    setSelected(null)
    onOpenChange(false)
    // By username: a co-parent or their kids aren't the caller's connected accounts
    router.push(m.username ? `/wallet/withdraw?to=${encodeURIComponent(m.username)}` : `/wallet/withdraw?recipient=${m.id}`)
  }

  const memberAction = async (m: Member, action: "remove" | "make_parent") => {
    if (!family) return
    setBusy(true)
    try {
      const res = await fetch("/api/family/member", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ familyId: family.id, userId: m.id, action }),
      })
      const data = await res.json()
      if (!data.success) throw new Error(data.error)
      toast.success(action === "remove" ? `${firstName(m.name)} left the family` : `${firstName(m.name)} is now a parent`)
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

  const row = (m: Member) => (
    <button
      key={m.id}
      type="button"
      onClick={() => {
        setConfirmRemove(false)
        setSelected(m)
      }}
      className="flex w-full items-center gap-3 rounded-[13px] border p-3 text-left transition-colors hover:border-muted-foreground/40"
    >
      <Avatar className="h-11 w-11">
        <AvatarImage src={m.avatarUrl || undefined} alt="" />
        <AvatarFallback>{firstName(m.name).charAt(0)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">
          {m.name}
          {m.isYou && <span className="font-normal text-muted-foreground"> (you)</span>}
        </p>
        <p className="truncate text-phi-sm text-muted-foreground">{statLine(m)}</p>
      </div>
      {m.balance !== null ? <BalanceSats value={m.balance} /> : <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground/60" />}
    </button>
  )

  return (
    <>
      <BottomSheet open={open} onOpenChange={onOpenChange}>
        <BottomSheetContent
          onDismiss={() => onOpenChange(false)}
          className="h-[calc(var(--sheet-vh,100dvh)*0.88)]"
          header={<SheetHeader title="Family" />}
        >
          <div className="flex min-h-0 flex-1 flex-col gap-phi-5 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-2">
            {state === "loading" && (
              <div className="space-y-phi-3">
                <Skeleton className="h-6 w-24" />
                <Skeleton className="h-[70px] w-full rounded-[13px]" />
                <Skeleton className="h-6 w-16" />
                <Skeleton className="h-[70px] w-full rounded-[13px]" />
                <Skeleton className="h-[70px] w-full rounded-[13px]" />
              </div>
            )}

            {state === "error" && <p className="py-phi-5 text-center text-muted-foreground">Couldn&apos;t load your family. Try again in a moment.</p>}

            {state === "none" && (
              <p className="py-phi-5 text-center text-muted-foreground">You&apos;re not part of a family yet. A parent can add you with their family&apos;s link.</p>
            )}

            {state === "ready" && family && (
              <>
                <section className="space-y-phi-2">
                  <SectionTitle title="Parents" addLabel="Add a parent" onAdd={family.isAdmin ? addParent : undefined} />
                  {parents.map(row)}
                  {family.pending.map((p) => (
                    <div key={p.requestId} className="flex items-center gap-3 rounded-[13px] border border-dashed p-3">
                      <Avatar className="h-11 w-11">
                        <AvatarImage src={p.avatarUrl || undefined} alt="" />
                        <AvatarFallback>{firstName(p.name).charAt(0)}</AvatarFallback>
                      </Avatar>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{p.name}</p>
                        <p className="text-phi-sm text-muted-foreground">Wants to join as a parent</p>
                      </div>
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
                    </div>
                  ))}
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
                  {kids.length === 0 ? (
                    <p className="text-phi-sm text-muted-foreground">No kids yet. Add one to give them their own account and pet.</p>
                  ) : (
                    kids.map(row)
                  )}
                </section>

                {kids.length > 0 && (
                  <section className="space-y-phi-2">
                    <h3 className="text-lg font-semibold">Game time</h3>
                    <p className="text-phi-sm text-muted-foreground">
                      A daily limit on games for every kid&apos;s pet. Feeding and jobs are never limited, and a game in progress is never cut off.
                    </p>
                    {family.isAdmin ? (
                      <div role="radiogroup" aria-label="Daily game time" className="grid grid-cols-6 gap-1.5">
                        {GAME_CHOICES.map((m) => {
                          const on = family.gameTime.limitMinutes === m
                          return (
                            <button
                              key={m ?? "off"}
                              type="button"
                              role="radio"
                              aria-checked={on}
                              disabled={busy}
                              onClick={() => setGameLimit(m)}
                              className={cn(
                                "h-11 rounded-[13px] border-2 text-sm font-semibold transition-colors",
                                on ? "border-primary bg-primary/10 text-primary" : "border-border hover:border-muted-foreground/40",
                              )}
                            >
                              {m === null ? "Off" : m}
                            </button>
                          )
                        })}
                      </div>
                    ) : (
                      <p className="font-medium">{family.gameTime.limitMinutes ? `${family.gameTime.limitMinutes} min a day` : "No limit"}</p>
                    )}
                    {family.gameTime.limitMinutes !== null &&
                      kids.map((k) => {
                        const t = family.gameTime.kids[k.id] ?? { seconds: 0, bonusMinutes: 0 }
                        const allowed = (family.gameTime.limitMinutes ?? 0) + t.bonusMinutes
                        const used = Math.min(Math.round(t.seconds / 60), allowed)
                        const pct = allowed > 0 ? Math.min(100, (t.seconds / 60 / allowed) * 100) : 0
                        return (
                          <div key={k.id} className="flex items-center gap-3 rounded-[13px] border p-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-baseline justify-between gap-2">
                                <p className="truncate font-medium">{firstName(k.name)}</p>
                                <p className="whitespace-nowrap text-phi-sm text-muted-foreground">
                                  {used} of {allowed} min today
                                </p>
                              </div>
                              <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
                                <div
                                  className={cn("h-full rounded-full", pct >= 85 ? "bg-amber-500" : "bg-primary")}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                            {family.isAdmin && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => addGameBonus(k)}
                                aria-label={`Give ${firstName(k.name)} 15 more minutes today`}
                                className="h-9 whitespace-nowrap rounded-full bg-muted px-3 text-sm font-medium transition-colors hover:bg-muted/70"
                              >
                                +15 min
                              </button>
                            )}
                          </div>
                        )
                      })}
                  </section>
                )}

                <section className="space-y-phi-2">
                  <div role="tablist" aria-label="Family history" className="grid grid-cols-2 rounded-full bg-muted p-1">
                    {(["rewards", "activity"] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        role="tab"
                        aria-selected={tab === t}
                        onClick={() => setTab(t)}
                        className={cn(
                          "h-9 rounded-full text-sm font-medium capitalize transition-colors",
                          tab === t ? "bg-background shadow-sm" : "text-muted-foreground",
                        )}
                      >
                        {t}
                      </button>
                    ))}
                  </div>

                  {tab === "rewards" &&
                    (family.rewards.length === 0 ? (
                      <p className="py-phi-4 text-center text-phi-sm text-muted-foreground">When a kid finishes a job, their reward shows up here.</p>
                    ) : (
                      <ul className="divide-y">
                        {family.rewards.map((r) => (
                          <li key={r.id}>
                            <Link href={`/post/${r.id}`} className="flex items-center gap-3 py-3">
                              <div className="min-w-0 flex-1">
                                <p className="truncate font-medium">{r.title}</p>
                                <p className="text-phi-sm text-muted-foreground">
                                  {firstName(r.kid)} · {formatTimeAgo(new Date(r.fixedAt))}
                                </p>
                              </div>
                              <span className="whitespace-nowrap text-sm font-medium text-emerald-600 dark:text-emerald-400">
                                +{formatSatsValue(r.reward)}
                              </span>
                            </Link>
                          </li>
                        ))}
                      </ul>
                    ))}

                  {tab === "activity" &&
                    (family.activity.length === 0 ? (
                      <p className="py-phi-4 text-center text-phi-sm text-muted-foreground">Jobs posted, fixes sent and jobs finished show up here.</p>
                    ) : (
                      <ul className="divide-y">
                        {family.activity.map((a) => {
                          const body = (
                            <div className="flex items-center gap-3 py-3">
                              <div className="min-w-0 flex-1">
                                <p className="truncate">
                                  <span className="font-medium">{firstName(a.who)}</span> {a.verb}{" "}
                                  {a.title ? <span className="text-muted-foreground">{a.title}</span> : "a job"}
                                </p>
                                <p className="text-phi-sm text-muted-foreground">{formatTimeAgo(new Date(a.at))}</p>
                              </div>
                              {a.reward ? (
                                <span className="whitespace-nowrap text-sm font-medium text-emerald-600 dark:text-emerald-400">
                                  +{formatSatsValue(a.reward)}
                                </span>
                              ) : null}
                            </div>
                          )
                          return <li key={a.id}>{a.postId ? <Link href={`/post/${a.postId}`}>{body}</Link> : body}</li>
                        })}
                      </ul>
                    ))}
                </section>
              </>
            )}
          </div>
        </BottomSheetContent>
      </BottomSheet>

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
                  <p className="text-center text-phi-sm text-muted-foreground">
                    {selected.role === "kid"
                      ? `${firstName(selected.name)} leaves the family. Their account, pet and sats stay as they are.`
                      : `${firstName(selected.name)} leaves the family. You can add them again with the family link.`}
                  </p>
                  <Button size="xl" variant="destructive" className="w-full" disabled={busy} onClick={() => memberAction(selected, "remove")}>
                    {busy ? "Removing..." : `Remove ${firstName(selected.name)}`}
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
                  {family?.isAdmin && !selected.isYou && selected.role === "kid" && (
                    <Button size="xl" variant="outline" className="w-full" disabled={busy} onClick={() => memberAction(selected, "make_parent")}>
                      Move to parents
                    </Button>
                  )}
                  {family?.isAdmin && !selected.isYou && !selected.isCreator && (
                    <Button
                      size="xl"
                      variant="outline"
                      className="w-full border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive"
                      onClick={() => setConfirmRemove(true)}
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
