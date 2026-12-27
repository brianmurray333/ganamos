"use client"

/**
 * Account settings: "Text a job". A parent verifies their phone number
 * (app/api/user/phone) so chores they text to the Ganamos number post to
 * their family. Shows the Ganamos number as a sms: link plus a small
 * save-to-contacts icon (a vCard with the Ganamos name and icon,
 * /api/contact/ganamos).
 * Hidden while viewing as a kid; the API refuses kid accounts regardless.
 *
 * The keyboard covering the inputs on iOS is handled by the bottom sheet
 * (components/ui/bottom-sheet.tsx), which scrolls a focused field into view.
 */

import { useCallback, useEffect, useState } from "react"
import { UserPlus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useAuth } from "@/components/auth-provider"
import { toast } from "@/components/ui/toast"
import { formatPhoneForDisplay, smsHref } from "@/lib/phone-display"

type Status = { eligible: boolean; phone: string | null; textNumber: string | null }

export const GANAMOS_CONTACT_CARD_URL = "/api/contact/ganamos"

// The last status per user, so the section renders with the rest of the sheet
// instead of popping in after its fetch. The profile page warms it with
// prefetchTextAJobStatus before the sheet is ever opened.
const statusCache = new Map<string, Status>()
const inflight = new Map<string, Promise<Status | null>>()
// Newest request number per user: a response older than the newest request
// (e.g. a background refresh that started before a phone change) is dropped,
// so it can't overwrite the updated status.
const latestRequest = new Map<string, number>()
let requestCounter = 0

/**
 * Fetches the status. Joins a request already in flight unless `fresh` (used
 * after a phone change, so the result reflects it). Resolves to null when the
 * fetch fails or a newer request has superseded this one.
 */
async function fetchStatus(userId: string, { fresh = false } = {}): Promise<Status | null> {
  const pending = inflight.get(userId)
  if (pending && !fresh) return pending
  const seq = ++requestCounter
  latestRequest.set(userId, seq)
  const p = (async () => {
    try {
      const res = await fetch("/api/user/phone", { cache: "no-store" })
      if (!res.ok) return null
      const data = (await res.json()) as Status
      if (latestRequest.get(userId) !== seq) return null
      statusCache.set(userId, data)
      return data
    } catch {
      return null
    } finally {
      if (latestRequest.get(userId) === seq) inflight.delete(userId)
    }
  })()
  inflight.set(userId, p)
  return p
}

/** Warms the status cache so the section is ready when the Account sheet opens. */
export function prefetchTextAJobStatus(userId: string | undefined) {
  if (userId && !statusCache.has(userId)) void fetchStatus(userId)
}

/** Test hook: forget cached statuses. */
export function __resetTextAJobStatusCache() {
  statusCache.clear()
  inflight.clear()
  latestRequest.clear()
}

export function ChoresByTextSection({ open }: { open: boolean }) {
  const { user, activeUserId } = useAuth()
  const userId = user?.id
  const viewingAsSomeoneElse = !!activeUserId && activeUserId !== userId
  const [status, setStatus] = useState<Status | null>(() => (userId ? statusCache.get(userId) ?? null : null))
  const [phone, setPhone] = useState("")
  const [code, setCode] = useState("")
  const [codeSent, setCodeSent] = useState(false)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(
    async (fresh = false) => {
      if (!userId) return
      const data = await fetchStatus(userId, { fresh })
      if (data) setStatus(data)
    },
    [userId],
  )

  useEffect(() => {
    if (!open || viewingAsSomeoneElse || !userId) return
    setCode("")
    setCodeSent(false)
    setEditing(false)
    setPhone("")
    // Show the cached status at once, then refresh it quietly
    const cached = statusCache.get(userId)
    if (cached) setStatus(cached)
    load()
  }, [open, viewingAsSomeoneElse, userId, load])

  if (viewingAsSomeoneElse || !status?.eligible) return null

  const call = async (method: "POST" | "DELETE", body?: unknown) => {
    setBusy(true)
    try {
      const res = await fetch("/api/user/phone", {
        method,
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error || "Something went wrong")
        return null
      }
      return data
    } finally {
      setBusy(false)
    }
  }

  const sendCode = async () => {
    const data = await call("POST", { action: "start", phone })
    if (!data) return
    if (data.alreadyVerified) {
      toast.success("That number is already verified")
      setEditing(false)
      setPhone("")
      load(true)
    } else {
      setCodeSent(true)
      toast.success("Code sent", { description: "Check your texts for a 6-digit code." })
    }
  }

  const confirm = async () => {
    const data = await call("POST", { action: "confirm", code })
    if (!data) return
    toast.success("Phone verified", { description: "You can now text jobs to Ganamos." })
    setCodeSent(false)
    setEditing(false)
    setCode("")
    setPhone("")
    load(true)
  }

  const remove = async () => {
    if (await call("DELETE")) {
      toast.success("Phone removed")
      setEditing(false)
      setCodeSent(false)
      setPhone("")
      load(true)
    }
  }

  const cancelEdit = () => {
    setEditing(false)
    setCodeSent(false)
    setCode("")
    setPhone("")
  }

  const verified = !!status.phone
  const showVerifyFlow = !verified || editing
  const textNumber = status.textNumber

  return (
    <section className="space-y-phi-2" aria-labelledby="text-a-job-label">
      <Label id="text-a-job-label">Text a job</Label>

      {textNumber && (
        <div className="flex items-center gap-2">
          <p className="text-phi-sm text-muted-foreground">
            Text{" "}
            <a href={smsHref(textNumber)} className="whitespace-nowrap font-medium text-foreground underline-offset-2 hover:underline">
              {formatPhoneForDisplay(textNumber)}
            </a>{" "}
            to post jobs via text.
          </p>
          {/* No download attribute: iOS then opens the card itself (avatar,
              "Create New Contact") instead of saving a file */}
          <a
            href={GANAMOS_CONTACT_CARD_URL}
            aria-label="Save Ganamos to contacts"
            title="Save to contacts"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground hover:text-foreground"
          >
            <UserPlus className="h-4 w-4" aria-hidden="true" />
          </a>
        </div>
      )}

      {!verified && <p className="text-phi-sm text-muted-foreground">Confirm your number to enable.</p>}

      {verified && !editing ? (
        <div className="flex h-12 items-center justify-between rounded-[13px] bg-muted px-4">
          <span className="min-w-0 truncate">
            <span className="sr-only">Your number: </span>
            <span className="font-medium">{formatPhoneForDisplay(status.phone)}</span>
          </span>
          <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
            Edit
          </Button>
        </div>
      ) : null}

      {showVerifyFlow &&
        (!codeSent ? (
          <div className="flex gap-phi-2">
            <Input
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder={verified ? "New mobile number" : "Your mobile number"}
              className="h-12 text-base"
              aria-label="Mobile number"
            />
            <Button className="h-12" onClick={sendCode} disabled={busy || phone.trim().length < 10}>
              Send code
            </Button>
          </div>
        ) : (
          <div className="flex gap-phi-2">
            <Input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              placeholder="6-digit code"
              className="h-12 text-base tracking-widest"
              aria-label="Verification code"
            />
            <Button className="h-12" onClick={confirm} disabled={busy || code.length !== 6}>
              Verify
            </Button>
          </div>
        ))}

      {verified && editing && (
        <div className="flex justify-between">
          <Button variant="ghost" size="sm" onClick={cancelEdit} disabled={busy}>
            Cancel
          </Button>
          <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={remove} disabled={busy}>
            Remove number
          </Button>
        </div>
      )}
    </section>
  )
}
