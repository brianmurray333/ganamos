"use client"

/**
 * One group as a bottom sheet, laid out like the Family sheet: members
 * (+ Add shares the invite link), requests to join for admins, the group's
 * jobs, and the group's own actions (share, code, rename, delete or leave)
 * as full-size rows. Tap a member for their card: send sats, and for an
 * admin, make them an admin or remove them.
 */

import { useEffect, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Check, ChevronLeft, Copy, LogOut, Pencil, Plus, Share2, Trash2, X } from "lucide-react"
import { BottomSheet, BottomSheetContent, BottomSheetTitle } from "@/components/ui/bottom-sheet"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import { useAuth } from "@/components/auth-provider"
import { createBrowserSupabaseClient } from "@/lib/supabase"
import { cn, formatSatsValue, formatTimeAgo } from "@/lib/utils"
import { SheetCornerButton, SheetHeader } from "./sheet-header"

type Member = { rowId: string; userId: string; role: string; name: string | null; username: string | null; avatarUrl: string | null }
type Post = { id: string; title: string; reward: number; fixed: boolean; under_review: boolean | null; created_at: string }
type GroupInfo = { id: string; name: string; description: string | null; invite_code: string; group_code: string; created_by: string }

const firstName = (name: string | null) => (name || "").split(" ")[0] || "Someone"

export function GroupSheet({
  open,
  onOpenChange,
  groupId,
  initialName,
  onBack,
  onFamily,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  groupId: string | null
  /** The name from the list, so the title doesn't change once loaded */
  initialName?: string
  onBack?: () => void
  /** The family has its own sheet; a link to it opens that instead */
  onFamily?: () => void
}) {
  const router = useRouter()
  const { user, activeUserId } = useAuth()
  const supabase = createBrowserSupabaseClient()
  const me = activeUserId || user?.id

  const [group, setGroup] = useState<GroupInfo | null>(null)
  const [members, setMembers] = useState<Member[]>([])
  const [pending, setPending] = useState<Member[]>([])
  const [posts, setPosts] = useState<Post[]>([])
  const [myRole, setMyRole] = useState<string | null>(null)
  const [state, setState] = useState<"loading" | "ready" | "error">("loading")
  const [reloadKey, setReloadKey] = useState(0)
  const [selected, setSelected] = useState<Member | null>(null)
  const [confirm, setConfirm] = useState<null | "remove" | "delete" | "leave">(null)
  const [renaming, setRenaming] = useState(false)
  const [newName, setNewName] = useState("")
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open || !groupId || !me) return
    let cancelled = false
    if (reloadKey === 0) setState("loading")
    ;(async () => {
      const [g, mine, approved, postRows] = await Promise.all([
        supabase.from("groups").select("id, name, description, invite_code, group_code, created_by, kind").eq("id", groupId).maybeSingle(),
        supabase.from("group_members").select("role, status").eq("group_id", groupId).eq("user_id", me).maybeSingle(),
        supabase
          .from("group_members")
          .select("id, user_id, role, profile:user_id(name, username, avatar_url)")
          .eq("group_id", groupId)
          .eq("status", "approved"),
        supabase
          .from("posts")
          .select("id, title, reward, fixed, under_review, created_at")
          .eq("group_id", groupId)
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
          .limit(20),
      ])
      if (cancelled) return
      if ((g.data as any)?.kind === "family" && onFamily) {
        onFamily()
        return
      }
      if (!g.data || mine.data?.status !== "approved") {
        setState("error")
        return
      }
      const toMember = (r: any): Member => ({
        rowId: r.id,
        userId: r.user_id,
        role: r.role,
        name: r.profile?.name ?? null,
        username: r.profile?.username ?? null,
        avatarUrl: r.profile?.avatar_url ?? null,
      })
      setGroup(g.data as GroupInfo)
      setMyRole(mine.data.role)
      setMembers(
        ((approved.data as any[]) || [])
          .map(toMember)
          .sort((a, b) => (a.role === b.role ? (a.name || "").localeCompare(b.name || "") : a.role === "admin" ? -1 : 1)),
      )
      setPosts((postRows.data as Post[]) || [])
      if (mine.data.role === "admin") {
        const { data } = await supabase
          .from("group_members")
          .select("id, user_id, role, profile:user_id(name, username, avatar_url)")
          .eq("group_id", groupId)
          .eq("status", "pending")
        if (!cancelled) setPending(((data as any[]) || []).map(toMember))
      } else {
        setPending([])
      }
      setState("ready")
    })().catch(() => !cancelled && setState("error"))
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, groupId, me, reloadKey])

  // Start fresh for another group
  useEffect(() => {
    setGroup(null)
    setReloadKey(0)
  }, [groupId])

  const isAdmin = myRole === "admin"
  const isCreator = !!group && group.created_by === me
  const inviteUrl = group ? `https://www.ganamos.earth/groups/join/${group.invite_code}` : ""
  const reload = () => setReloadKey((k) => k + 1)

  const share = async () => {
    if (!group) return
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: `Join ${group.name} on Ganamos`, url: inviteUrl })
        return
      }
    } catch {
      return
    }
    copy(inviteUrl, "Invite link copied")
  }
  const copy = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(done)
    } catch {
      toast.error("Couldn't copy", { description: text })
    }
  }

  const run = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true)
    try {
      await fn()
      toast.success(ok)
      setSelected(null)
      setConfirm(null)
      reload()
    } catch (e: any) {
      toast.error("Something went wrong", { description: e?.message })
    } finally {
      setBusy(false)
    }
  }

  const answer = (m: Member, action: "approve" | "reject") =>
    run(async () => {
      const res = await fetch("/api/groups/member-action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ groupMemberId: m.rowId, action, groupId }),
      })
      const data = await res.json()
      if (!data.success) throw new Error(data.error)
    }, action === "approve" ? `${firstName(m.name)} joined` : "Request declined")

  const makeAdmin = (m: Member) =>
    run(async () => {
      const { error } = await supabase.from("group_members").update({ role: "admin", updated_at: new Date().toISOString() }).eq("id", m.rowId)
      if (error) throw error
    }, `${firstName(m.name)} is now an admin`)

  const removeMember = (m: Member) =>
    run(async () => {
      const { error } = await supabase.from("group_members").delete().eq("id", m.rowId)
      if (error) throw error
    }, `${firstName(m.name)} was removed`)

  const rename = () =>
    run(async () => {
      const name = newName.trim()
      if (!name) throw new Error("Enter a name")
      const { error } = await supabase.from("groups").update({ name, updated_at: new Date().toISOString() }).eq("id", groupId!)
      if (error) throw error
      setRenaming(false)
    }, "Group renamed")

  const leave = async () => {
    const mine = members.find((m) => m.userId === me)
    if (!mine) return
    setBusy(true)
    try {
      const { error } = await supabase.from("group_members").delete().eq("id", mine.rowId)
      if (error) throw error
      toast.success(`You left ${group?.name}`)
      onBack ? onBack() : onOpenChange(false)
    } catch (e: any) {
      toast.error("Couldn't leave the group", { description: e?.message })
    } finally {
      setBusy(false)
      setConfirm(null)
    }
  }

  const deleteGroup = async () => {
    setBusy(true)
    try {
      // Posts stay, without the group; then the members and the group go
      let { error } = await supabase.from("posts").update({ group_id: null }).eq("group_id", groupId!)
      if (error) throw error
      ;({ error } = await supabase.from("group_members").delete().eq("group_id", groupId!))
      if (error) throw error
      ;({ error } = await supabase.from("groups").delete().eq("id", groupId!))
      if (error) throw error
      toast.success("Group deleted")
      onBack ? onBack() : onOpenChange(false)
    } catch (e: any) {
      toast.error("Couldn't delete the group", { description: e?.message })
    } finally {
      setBusy(false)
      setConfirm(null)
    }
  }

  const actionRow = (icon: React.ReactNode, label: string, onClick: () => void, opts: { destructive?: boolean; detail?: string } = {}) => (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-full items-center gap-3 pl-4 text-left transition-colors active:bg-gray-50 dark:active:bg-gray-800/60"
    >
      <span
        className={cn(
          "flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]",
          opts.destructive ? "bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400" : "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-200",
        )}
      >
        {icon}
      </span>
      <span className="flex min-h-[56px] flex-1 items-center justify-between gap-3 self-stretch border-b border-gray-100 pr-4 group-last:border-b-0 dark:border-gray-800">
        <span className={cn("text-base font-medium", opts.destructive ? "text-red-600 dark:text-red-400" : "")}>{label}</span>
        {opts.detail && <span className="font-mono text-sm font-semibold text-muted-foreground">{opts.detail}</span>}
      </span>
    </button>
  )

  return (
    <>
      <BottomSheet open={open} onOpenChange={onOpenChange}>
        <BottomSheetContent
          onDismiss={() => onOpenChange(false)}
          className="h-[calc(var(--sheet-vh,100dvh)*0.88)]"
          header={<SheetHeader title={initialName || group?.name || "Group"} />}
        >
          {onBack && (
            <SheetCornerButton side="left" label="Back to groups" onClick={onBack}>
              <ChevronLeft className="h-6 w-6" />
            </SheetCornerButton>
          )}
          <div className="flex min-h-0 flex-1 flex-col gap-phi-5 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-2">
            {state === "loading" && (
              <div className="space-y-phi-3">
                <Skeleton className="h-6 w-28" />
                <Skeleton className="h-[64px] w-full rounded-[13px]" />
                <Skeleton className="h-[64px] w-full rounded-[13px]" />
                <Skeleton className="h-6 w-20" />
                <Skeleton className="h-[64px] w-full rounded-[13px]" />
              </div>
            )}
            {state === "error" && <p className="py-phi-5 text-center text-muted-foreground">Couldn&apos;t open this group.</p>}

            {state === "ready" && group && (
              <>
                {group.description && <p className="text-muted-foreground">{group.description}</p>}

                <section className="space-y-phi-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-lg font-semibold">Members</h3>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={share}
                        aria-label="Add a member"
                        className="flex h-9 items-center gap-1 rounded-full bg-muted px-3 text-sm font-medium transition-colors hover:bg-muted/70"
                      >
                        <Plus className="h-4 w-4" />
                        Add
                      </button>
                    )}
                  </div>
                  {members.map((m) => (
                    <button
                      key={m.rowId}
                      type="button"
                      onClick={() => {
                        setConfirm(null)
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
                          {m.userId === me && <span className="font-normal text-muted-foreground"> (you)</span>}
                        </p>
                        <p className="text-phi-sm text-muted-foreground">{m.role === "admin" ? "Admin" : "Member"}</p>
                      </div>
                    </button>
                  ))}
                  {pending.map((p) => (
                    <div key={p.rowId} className="flex items-center gap-3 rounded-[13px] border border-dashed p-3">
                      <Avatar className="h-11 w-11">
                        <AvatarImage src={p.avatarUrl || undefined} alt="" />
                        <AvatarFallback>{firstName(p.name).charAt(0)}</AvatarFallback>
                      </Avatar>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{p.name}</p>
                        <p className="text-phi-sm text-muted-foreground">Wants to join</p>
                      </div>
                      <button type="button" disabled={busy} onClick={() => answer(p, "reject")} aria-label={`Decline ${p.name}`} className="flex h-10 w-10 items-center justify-center rounded-full bg-muted">
                        <X className="h-5 w-5" />
                      </button>
                      <button type="button" disabled={busy} onClick={() => answer(p, "approve")} aria-label={`Approve ${p.name}`} className="flex h-10 w-10 items-center justify-center rounded-full bg-primary text-primary-foreground">
                        <Check className="h-5 w-5" />
                      </button>
                    </div>
                  ))}
                </section>

                <section className="space-y-phi-2">
                  <h3 className="text-lg font-semibold">Jobs</h3>
                  {posts.length === 0 ? (
                    <p className="text-phi-sm text-muted-foreground">No jobs in this group yet. When you post one, pick this group to share it here.</p>
                  ) : (
                    <ul className="divide-y">
                      {posts.map((p) => (
                        <li key={p.id}>
                          <Link href={`/post/${p.id}`} className="flex items-center gap-3 py-3">
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-medium">{p.title}</p>
                              <p className="text-phi-sm text-muted-foreground">
                                {p.fixed ? "Done" : p.under_review ? "Waiting for review" : "Open"} · {formatTimeAgo(new Date(p.created_at))}
                              </p>
                            </div>
                            <span className="whitespace-nowrap text-sm font-medium">{formatSatsValue(p.reward)}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="space-y-phi-2">
                  <h3 className="text-lg font-semibold">Group</h3>
                  {renaming ? (
                    <form
                      className="flex gap-2"
                      onSubmit={(e) => {
                        e.preventDefault()
                        rename()
                      }}
                    >
                      <Input value={newName} onChange={(e) => setNewName(e.target.value)} className="h-12 text-base" maxLength={60} autoFocus />
                      <Button type="submit" className="h-12" disabled={busy || !newName.trim()}>
                        Save
                      </Button>
                    </form>
                  ) : confirm === "delete" || confirm === "leave" ? (
                    <div className="space-y-phi-2 rounded-[13px] border p-4">
                      <p className="text-phi-sm text-muted-foreground">
                        {confirm === "delete"
                          ? "This deletes the group for everyone. Its jobs stay, without the group."
                          : "You'll need a new invite to join again."}
                      </p>
                      <Button size="xl" variant="destructive" className="w-full" disabled={busy} onClick={confirm === "delete" ? deleteGroup : leave}>
                        {confirm === "delete" ? "Delete group" : "Leave group"}
                      </Button>
                      <Button size="xl" variant="outline" className="w-full" disabled={busy} onClick={() => setConfirm(null)}>
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <div className="overflow-hidden rounded-2xl border border-gray-100 bg-white dark:border-gray-700/50 dark:bg-card">
                      {isAdmin && actionRow(<Share2 className="h-5 w-5" />, "Share invite link", share)}
                      {isAdmin && actionRow(<Copy className="h-5 w-5" />, "Copy group code", () => copy(group.group_code, "Group code copied"), { detail: group.group_code })}
                      {isCreator &&
                        actionRow(<Pencil className="h-5 w-5" />, "Rename group", () => {
                          setNewName(group.name)
                          setRenaming(true)
                        })}
                      {isCreator
                        ? actionRow(<Trash2 className="h-5 w-5" />, "Delete group", () => setConfirm("delete"), { destructive: true })
                        : actionRow(<LogOut className="h-5 w-5" />, "Leave group", () => setConfirm("leave"), { destructive: true })}
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        </BottomSheetContent>
      </BottomSheet>

      {/* One member's card */}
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
                <p className="mt-1 text-phi-sm text-muted-foreground">{selected.role === "admin" ? "Admin" : "Member"}</p>
              </div>
              {confirm === "remove" ? (
                <div className="w-full space-y-phi-2">
                  <p className="text-center text-phi-sm text-muted-foreground">{firstName(selected.name)} leaves the group. They can ask to join again.</p>
                  <Button size="xl" variant="destructive" className="w-full" disabled={busy} onClick={() => removeMember(selected)}>
                    Remove {firstName(selected.name)}
                  </Button>
                  <Button size="xl" variant="outline" className="w-full" disabled={busy} onClick={() => setConfirm(null)}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <div className="w-full space-y-phi-2">
                  {selected.userId !== me && (
                    <Button
                      size="xl"
                      className="w-full"
                      onClick={() => {
                        setSelected(null)
                        onOpenChange(false)
                        router.push(selected.username ? `/wallet/withdraw?to=${encodeURIComponent(selected.username)}` : `/wallet/withdraw?recipient=${selected.userId}`)
                      }}
                    >
                      Send sats
                    </Button>
                  )}
                  {isAdmin && selected.userId !== me && selected.role !== "admin" && (
                    <Button size="xl" variant="outline" className="w-full" disabled={busy} onClick={() => makeAdmin(selected)}>
                      Make admin
                    </Button>
                  )}
                  {isAdmin && selected.userId !== me && selected.userId !== group?.created_by && (
                    <Button
                      size="xl"
                      variant="outline"
                      className="w-full border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive"
                      onClick={() => setConfirm("remove")}
                    >
                      Remove from group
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
