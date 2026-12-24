"use client"

/**
 * One group as a bottom sheet, laid out like the Family sheet, in three tabs:
 * - Members: the members, and for admins requests to join and open invites.
 *   + Add (admins, not while viewing as a kid) opens AddMembersSheet. Tap a member for their card: send sats, and for an admin,
 *   make them an admin or remove them.
 * - Activity: the group's jobs.
 * - Settings: the description (the creator edits it) and the group's
 *   actions: share, code, rename, delete or leave.
 * It opens over the Groups sheet; closing it goes back there.
 */

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Check, Copy, LogOut, Pencil, Share2, Trash2, X } from "lucide-react"
import { BottomSheet, BottomSheetContent, BottomSheetTitle } from "@/components/ui/bottom-sheet"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { ActivityIcon } from "@/components/activity-feed"
import { openSendSats } from "@/components/send-sats-sheet"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import { useAuth } from "@/components/auth-provider"
import { createBrowserSupabaseClient } from "@/lib/supabase"
import { formatSatsValue, formatShortAgo } from "@/lib/utils"
import { SheetHeader } from "./sheet-header"
import { ActionRow, ListBlock, ListRow, PersonAvatar, SectionTitle, SheetTabs } from "./sheet-list"
import { AddMembersSheet, type AddPerson } from "./add-members-sheet"
import { useJoinRequestOpens } from "@/lib/join-request-link"

type Member = { rowId: string; userId: string; role: string; name: string | null; username: string | null; avatarUrl: string | null }
type Post = { id: string; title: string; reward: number; fixed: boolean; under_review: boolean | null; created_at: string }
type GroupInfo = { id: string; name: string; description: string | null; invite_code: string; group_code: string; created_by: string }

const firstName = (name: string | null) => (name || "").split(" ")[0] || "Someone"

/** How often an open Members tab checks for new members (and, for admins, requests) */
export const PENDING_POLL_MS = 10_000

const toMember = (r: any): Member => ({
  rowId: r.id,
  userId: r.user_id,
  role: r.role,
  name: r.profile?.name ?? null,
  username: r.profile?.username ?? null,
  avatarUrl: r.profile?.avatar_url ?? null,
})

/** Admins first, then by name */
const toMembers = (rows: any[] | null): Member[] =>
  (rows || [])
    .map(toMember)
    .sort((a, b) => (a.role === b.role ? (a.name || "").localeCompare(b.name || "") : a.role === "admin" ? -1 : 1))

export function GroupSheet({
  open,
  onOpenChange,
  groupId,
  initialName,
  onFamily,
  onChanged,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  groupId: string | null
  /** The name from the list, so the title doesn't change once loaded */
  initialName?: string
  /** The group was renamed, deleted or left: the list below should reload */
  onChanged?: () => void
  /** The family has its own sheet; a link to it opens that instead */
  onFamily?: () => void
}) {
  const router = useRouter()
  const { user, activeUserId, isConnectedAccount } = useAuth()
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
  const [tab, setTab] = useState<"members" | "activity" | "settings">("members")
  const [description, setDescription] = useState("")
  const [addOpen, setAddOpen] = useState(false)
  const [invited, setInvited] = useState<AddPerson[]>([])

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
      setGroup(g.data as GroupInfo)
      setDescription((g.data as GroupInfo).description ?? "")
      setMyRole(mine.data.role)
      setMembers(toMembers(approved.data))
      setPosts((postRows.data as Post[]) || [])
      if (mine.data.role === "admin") {
        const { data } = await supabase
          .from("group_members")
          .select("id, user_id, role, profile:user_id(name, username, avatar_url)")
          .eq("group_id", groupId)
          .eq("status", "pending")
        if (!cancelled) setPending(((data as any[]) || []).map(toMember))
        // Open invites (server-only table)
        const res = await fetch(`/api/groups/add-member?groupId=${encodeURIComponent(groupId)}`).catch(() => null)
        const body = res?.ok ? await res.json().catch(() => null) : null
        if (!cancelled) setInvited(body?.invited || [])
      } else {
        setPending([])
        setInvited([])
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
    setTab("members")
  }, [groupId])

  const isAdmin = myRole === "admin"
  // Kids don't add people: never while viewing as one
  const canAdd = isAdmin && !isConnectedAccount && (!activeUserId || activeUserId === user?.id)

  // Members, and an admin's requests to join, stay current while Members is open
  const watchedGroup = useRef<string | null>(null)
  watchedGroup.current = open && state === "ready" ? groupId : null
  const refreshSeq = useRef(0)
  const refreshMembers = async () => {
    if (!groupId) return
    const seq = ++refreshSeq.current
    const { data, error } = await supabase
      .from("group_members")
      .select("id, user_id, role, status, profile:user_id(name, username, avatar_url)")
      .eq("group_id", groupId)
      .in("status", isAdmin ? ["approved", "pending"] : ["approved"])
    if (error || !data || watchedGroup.current !== groupId || seq !== refreshSeq.current) return
    const rows = data as any[]
    setMembers(toMembers(rows.filter((r) => r.status === "approved")))
    if (isAdmin) setPending(rows.filter((r) => r.status === "pending").map(toMember))
  }
  const watchMembers = open && state === "ready" && tab === "members"
  useEffect(() => {
    if (!watchMembers) return
    const refresh = () => {
      if (document.visibilityState !== "hidden") refreshMembers()
    }
    const timer = setInterval(refresh, PENDING_POLL_MS)
    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", refresh)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchMembers, isAdmin, groupId])
  // Review on a join-request toast for this group: Members, fresh
  useJoinRequestOpens((t) => {
    if (t.family || t.groupId !== groupId) return
    setTab("members")
    if (open && state === "ready") setReloadKey((k) => k + 1)
  })
  const isCreator = !!group && group.created_by === me
  const inviteUrl = group ? `https://www.ganamos.earth/groups/join/${group.invite_code}` : ""
  const reload = () => {
    refreshSeq.current++ // a check already under way would bring back the old list
    setReloadKey((k) => k + 1)
  }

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

  const cancelInvite = (p: AddPerson) =>
    run(async () => {
      const res = await fetch(
        `/api/groups/add-member?groupId=${encodeURIComponent(groupId!)}&userId=${encodeURIComponent(p.id)}`,
        { method: "DELETE" },
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error)
    }, "Invite canceled")

  const rename = () =>
    run(async () => {
      const name = newName.trim()
      if (!name) throw new Error("Enter a name")
      const { error } = await supabase.from("groups").update({ name, updated_at: new Date().toISOString() }).eq("id", groupId!)
      if (error) throw error
      setRenaming(false)
      onChanged?.()
    }, "Group renamed")

  const saveDescription = () =>
    run(async () => {
      const value = description.trim()
      const { error } = await supabase.from("groups").update({ description: value || null, updated_at: new Date().toISOString() }).eq("id", groupId!)
      if (error) throw error
    }, "Description saved")

  const leave = async () => {
    const mine = members.find((m) => m.userId === me)
    if (!mine) return
    setBusy(true)
    try {
      const { error } = await supabase.from("group_members").delete().eq("id", mine.rowId)
      if (error) throw error
      toast.success(`You left ${group?.name}`)
      onChanged?.()
      onOpenChange(false)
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
      onChanged?.()
      onOpenChange(false)
    } catch (e: any) {
      toast.error("Couldn't delete the group", { description: e?.message })
    } finally {
      setBusy(false)
      setConfirm(null)
    }
  }

  return (
    <>
      <BottomSheet open={open} onOpenChange={onOpenChange}>
        <BottomSheetContent
          onDismiss={() => onOpenChange(false)}
          className="h-[calc(var(--sheet-vh,100dvh)*0.88)]"
          header={<SheetHeader title={initialName || group?.name || "Group"} />}
        >
          {state === "ready" && group && (
            <div className="shrink-0 px-5 pb-phi-2">
              <SheetTabs
                label="Group"
                tabs={[
                  { id: "members", label: "Members" },
                  { id: "activity", label: "Activity" },
                  { id: "settings", label: "Settings" },
                ]}
                value={tab}
                onChange={setTab}
              />
            </div>
          )}
          <div className="flex min-h-0 flex-1 flex-col gap-phi-5 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-2">
            {state === "loading" && (
              <div className="space-y-phi-3">
                <Skeleton className="h-11 w-full rounded-full" />
                <Skeleton className="h-6 w-28" />
                <Skeleton className="h-[195px] w-full rounded-2xl" />
                <Skeleton className="h-6 w-20" />
                <Skeleton className="h-[170px] w-full rounded-2xl" />
              </div>
            )}
            {state === "error" && <p className="py-phi-5 text-center text-muted-foreground">Couldn&apos;t open this group.</p>}

            {state === "ready" && group && tab === "members" && (
              <>
                <section className="space-y-phi-2">
                  <SectionTitle title="Members" addLabel="Add people" onAdd={canAdd ? () => setAddOpen(true) : undefined} />
                  <ListBlock>
                    {members.map((m) => (
                      <ListRow
                        key={m.rowId}
                        onClick={() => {
                          setConfirm(null)
                          setSelected(m)
                        }}
                        leading={<PersonAvatar name={m.name} url={m.avatarUrl} />}
                        title={
                          <>
                            {m.name}
                            {m.userId === me && <span className="font-normal text-muted-foreground"> (you)</span>}
                          </>
                        }
                        subtitle={m.role === "admin" ? "Admin" : "Member"}
                      />
                    ))}
                    {pending.map((p) => (
                      <ListRow
                        key={p.rowId}
                        muted
                        leading={<PersonAvatar name={p.name} url={p.avatarUrl} />}
                        title={p.name}
                        subtitle="Wants to join"
                        trailing={
                          <span className="flex shrink-0 gap-2">
                            <button type="button" disabled={busy} onClick={() => answer(p, "reject")} aria-label={`Decline ${p.name}`} className="flex h-10 w-10 items-center justify-center rounded-full bg-muted">
                              <X className="h-5 w-5" />
                            </button>
                            <button type="button" disabled={busy} onClick={() => answer(p, "approve")} aria-label={`Approve ${p.name}`} className="flex h-10 w-10 items-center justify-center rounded-full bg-primary text-primary-foreground">
                              <Check className="h-5 w-5" />
                            </button>
                          </span>
                        }
                      />
                    ))}
                    {canAdd &&
                      invited.map((p) => (
                        <ListRow
                          key={`invite-${p.id}`}
                          muted
                          leading={<PersonAvatar name={p.name} url={p.avatarUrl} />}
                          title={p.name || p.username}
                          subtitle="Invited"
                          trailing={
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => cancelInvite(p)}
                              aria-label={`Cancel invite for ${p.name || p.username}`}
                              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted"
                            >
                              <X className="h-5 w-5" />
                            </button>
                          }
                        />
                      ))}
                  </ListBlock>
                </section>

              </>
            )}

            {state === "ready" && group && tab === "settings" && (
              <>
                <section className="space-y-phi-2">
                  <SectionTitle title="Description" />
                  {isCreator ? (
                    <>
                      <Textarea
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="What's this group for?"
                        maxLength={280}
                        rows={3}
                        className="text-base"
                      />
                      {description.trim() !== (group.description ?? "").trim() && (
                        <Button size="xl" variant="outline" className="w-full" disabled={busy} onClick={saveDescription}>
                          Save description
                        </Button>
                      )}
                    </>
                  ) : (
                    <p className="text-muted-foreground">{group.description || "No description."}</p>
                  )}
                </section>

                <section className="space-y-phi-2">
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
                    <ListBlock>
                      {isAdmin && <ActionRow icon={<Share2 className="h-5 w-5" />} label="Share invite link" onClick={share} />}
                      {isAdmin && <ActionRow icon={<Copy className="h-5 w-5" />} label="Copy group code" onClick={() => copy(group.group_code, "Group code copied")} detail={group.group_code} />}
                      {isCreator &&
                        <ActionRow
                          icon={<Pencil className="h-5 w-5" />}
                          label="Rename group"
                          onClick={() => {
                            setNewName(group.name)
                            setRenaming(true)
                          }}
                        />}
                      {isCreator
                        ? <ActionRow icon={<Trash2 className="h-5 w-5" />} label="Delete group" onClick={() => setConfirm("delete")} destructive />
                        : <ActionRow icon={<LogOut className="h-5 w-5" />} label="Leave group" onClick={() => setConfirm("leave")} destructive />}
                    </ListBlock>
                  )}
                </section>
              </>
            )}

            {state === "ready" && group && tab === "activity" &&
              (posts.length === 0 ? (
                <p className="py-phi-4 text-center text-phi-sm text-muted-foreground">No jobs in this group yet. When you post one, pick this group to share it here.</p>
              ) : (
                <ListBlock>
                  {posts.map((p) => (
                    <ListRow
                      key={p.id}
                      onClick={() => {
                        onOpenChange(false)
                        router.push(`/post/${p.id}`)
                      }}
                      leading={<ActivityIcon type={p.fixed ? "fix" : p.under_review ? "fix_submitted" : "post"} />}
                      title={p.title}
                      meta={formatShortAgo(new Date(p.created_at))}
                      aside={<span className="whitespace-nowrap text-sm font-semibold">{formatSatsValue(p.reward)}</span>}
                      subtitle={p.fixed ? "Done" : p.under_review ? "Waiting for review" : "Open"}
                    />
                  ))}
                </ListBlock>
              ))}
          </div>
        </BottomSheetContent>
      </BottomSheet>

      {group && canAdd && (
        <AddMembersSheet
          open={addOpen}
          onOpenChange={setAddOpen}
          groupId={group.id}
          onShareLink={share}
          onChanged={reload}
        />
      )}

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
                        // Opens over the group, so closing it comes back here
                        openSendSats(selected.username ? { to: selected.username } : { recipientId: selected.userId })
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
