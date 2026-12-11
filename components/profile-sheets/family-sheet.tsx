"use client"

/**
 * The family as a bottom sheet on the profile: members (tap someone to send
 * them sats), each kid's jobs and earnings, an invite link for a co-parent,
 * and the family's jobs and recent rewards.
 */

import { useEffect, useState } from "react"
import Image from "next/image"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Check, Copy, Share2, UserPlus } from "lucide-react"
import { BottomSheet, BottomSheetContent } from "@/components/ui/bottom-sheet"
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
  role: "parent" | "kid" | "member"
  isYou: boolean
  balance: number | null
  jobsCompleted: number | null
  satsEarned: number | null
}

type Family = {
  id: string
  name: string
  isAdmin: boolean
  inviteCode: string | null
  pendingCount: number
  members: Member[]
  posts: { id: string; title: string; reward: number; status: "open" | "review" | "fixed"; fixedBy: string | null; createdAt: string }[]
  rewards: { id: string; title: string; reward: number; kid: string | null; fixedAt: string }[]
}

const firstName = (name: string | null) => (name || "").split(" ")[0] || "Someone"

function Sats({ value, className }: { value: number; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap", className)}>
      <Image src="/images/bitcoin-logo.png" alt="" width={12} height={12} className="h-3 w-3 object-contain" />
      {formatSatsValue(value)}
    </span>
  )
}

export function FamilySheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter()
  const [family, setFamily] = useState<Family | null>(null)
  const [state, setState] = useState<"loading" | "ready" | "none" | "error">("loading")
  const [tab, setTab] = useState<"jobs" | "rewards">("jobs")
  const [copied, setCopied] = useState(false)
  const [canShare, setCanShare] = useState(false)
  useEffect(() => setCanShare(typeof navigator !== "undefined" && typeof navigator.share === "function"), [])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setState((s) => (family ? s : "loading"))
    fetch("/api/family")
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return
        if (!data.success) throw new Error(data.error)
        setFamily(data.family)
        setState(data.family ? "ready" : "none")
      })
      .catch(() => !cancelled && setState("error"))
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const inviteUrl = family?.inviteCode ? `https://www.ganamos.earth/groups/join/${family.inviteCode}` : null

  const shareInvite = async () => {
    if (!inviteUrl) return
    const text = `Join our family on Ganamos`
    try {
      if (canShare) {
        await navigator.share({ title: family?.name, text, url: inviteUrl })
        return
      }
    } catch {
      return // share sheet closed
    }
    try {
      await navigator.clipboard.writeText(inviteUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error("Couldn't copy the link", { description: inviteUrl })
    }
  }

  const sendTo = (m: Member) => {
    if (m.isYou) return
    onOpenChange(false)
    // By username: a co-parent or their kids aren't the caller's connected accounts
    router.push(m.username ? `/wallet/withdraw?to=${encodeURIComponent(m.username)}` : `/wallet/withdraw?recipient=${m.id}`)
  }

  const kids = family?.members.filter((m) => m.role === "kid") ?? []

  return (
    <BottomSheet open={open} onOpenChange={onOpenChange}>
      <BottomSheetContent
        onDismiss={() => onOpenChange(false)}
        className="h-[calc(var(--sheet-vh,100dvh)*0.88)]"
        header={<SheetHeader title={family?.name || "Family"} />}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-phi-5 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-2">
          {state === "loading" && (
            <div className="space-y-phi-4">
              <div className="grid grid-cols-4 gap-3">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="flex flex-col items-center gap-2">
                    <Skeleton className="h-12 w-12 rounded-full" />
                    <Skeleton className="h-3 w-12" />
                  </div>
                ))}
              </div>
              <Skeleton className="h-20 w-full rounded-[13px]" />
              <Skeleton className="h-20 w-full rounded-[13px]" />
            </div>
          )}

          {state === "error" && <p className="py-phi-5 text-center text-muted-foreground">Couldn&apos;t load your family. Try again in a moment.</p>}

          {state === "none" && (
            <p className="py-phi-5 text-center text-muted-foreground">You&apos;re not part of a family yet. A parent can invite you with their family&apos;s link.</p>
          )}

          {state === "ready" && family && (
            <>
              {/* Members: tap someone to send them sats */}
              <section className="space-y-phi-2">
                <div className="grid grid-cols-4 gap-y-phi-3">
                  {family.members.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => sendTo(m)}
                      disabled={m.isYou}
                      aria-label={m.isYou ? `${m.name} (you)` : `Send sats to ${m.name}`}
                      className="flex flex-col items-center gap-1 rounded-lg p-1 transition-colors enabled:hover:bg-muted"
                    >
                      <Avatar className="h-12 w-12">
                        <AvatarImage src={m.avatarUrl || undefined} alt="" />
                        <AvatarFallback>{firstName(m.name).charAt(0)}</AvatarFallback>
                      </Avatar>
                      <span className="max-w-full truncate text-sm font-medium">{m.isYou ? "You" : firstName(m.name)}</span>
                      <span className="text-[11px] capitalize text-muted-foreground">{m.role}</span>
                    </button>
                  ))}
                </div>
                <p className="text-phi-sm text-muted-foreground">Tap someone to send them sats.</p>
              </section>

              {family.isAdmin && (
                <section className="space-y-phi-2">
                  <Button size="xl" variant="outline" className="w-full" onClick={shareInvite}>
                    {copied ? <Check className="mr-2 h-4 w-4" /> : canShare ? <Share2 className="mr-2 h-4 w-4" /> : <Copy className="mr-2 h-4 w-4" />}
                    {copied ? "Link copied" : "Invite a parent"}
                  </Button>
                  {family.pendingCount > 0 && (
                    <Link href={`/groups/${family.id}`} className="flex items-center justify-center gap-2 text-phi-sm font-medium text-primary">
                      <UserPlus className="h-4 w-4" />
                      {family.pendingCount} waiting for your approval
                    </Link>
                  )}
                </section>
              )}

              {/* Each kid: jobs done and sats earned */}
              {kids.length > 0 && (
                <section className="space-y-phi-2">
                  <h3 className="text-sm font-semibold">Kids</h3>
                  {kids.map((k) => (
                    <button
                      key={k.id}
                      type="button"
                      onClick={() => sendTo(k)}
                      className="flex w-full items-center gap-3 rounded-[13px] border p-3 text-left transition-colors hover:border-muted-foreground/40"
                    >
                      <Avatar className="h-10 w-10">
                        <AvatarImage src={k.avatarUrl || undefined} alt="" />
                        <AvatarFallback>{firstName(k.name).charAt(0)}</AvatarFallback>
                      </Avatar>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{k.name}</p>
                        <p className="text-phi-sm text-muted-foreground">
                          {k.jobsCompleted} {k.jobsCompleted === 1 ? "job" : "jobs"} done · <Sats value={k.satsEarned || 0} /> earned
                        </p>
                      </div>
                      <div className="text-right">
                        <Sats value={k.balance || 0} className="text-sm font-semibold" />
                        <p className="text-[11px] text-muted-foreground">balance</p>
                      </div>
                    </button>
                  ))}
                </section>
              )}

              {/* The family's jobs and recent rewards */}
              <section className="space-y-phi-2">
                <div role="tablist" aria-label="Family history" className="grid grid-cols-2 rounded-full bg-muted p-1">
                  {(["jobs", "rewards"] as const).map((t) => (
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

                {tab === "jobs" &&
                  (family.posts.length === 0 ? (
                    <p className="py-phi-4 text-center text-phi-sm text-muted-foreground">
                      No family jobs yet. Post one and pick {family.name} as its group.
                    </p>
                  ) : (
                    <ul className="divide-y">
                      {family.posts.map((p) => (
                        <li key={p.id}>
                          <Link href={`/post/${p.id}`} className="flex items-center gap-3 py-3">
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-medium">{p.title}</p>
                              <p className="text-phi-sm text-muted-foreground">
                                {p.status === "fixed" ? `Done${p.fixedBy ? ` by ${firstName(p.fixedBy)}` : ""}` : p.status === "review" ? "Waiting for review" : "Open"} ·{" "}
                                {formatTimeAgo(new Date(p.createdAt))}
                              </p>
                            </div>
                            <Sats value={p.reward} className="text-sm font-medium" />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ))}

                {tab === "rewards" &&
                  (family.rewards.length === 0 ? (
                    <p className="py-phi-4 text-center text-phi-sm text-muted-foreground">No rewards earned yet.</p>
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
                            <Sats value={r.reward} className="text-sm font-medium text-emerald-600 dark:text-emerald-400" />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ))}
              </section>
            </>
          )}
        </div>
      </BottomSheetContent>
    </BottomSheet>
  )
}
