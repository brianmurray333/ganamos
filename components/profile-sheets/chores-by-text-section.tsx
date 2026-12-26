"use client"

/**
 * Account settings: verify a phone number so a parent can text chores in
 * (app/api/user/phone). Hidden while viewing as a kid; the API refuses kid
 * accounts regardless.
 */

import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useAuth } from "@/components/auth-provider"
import { toast } from "@/components/ui/toast"

type Status = { eligible: boolean; phone: string | null; textNumber: string | null; choresEmail: string | null }

export function ChoresByTextSection({ open }: { open: boolean }) {
  const { user, activeUserId } = useAuth()
  const viewingAsSomeoneElse = !!activeUserId && activeUserId !== user?.id
  const [status, setStatus] = useState<Status | null>(null)
  const [phone, setPhone] = useState("")
  const [code, setCode] = useState("")
  const [codeSent, setCodeSent] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/user/phone", { cache: "no-store" })
      if (res.ok) setStatus(await res.json())
    } catch {}
  }, [])

  useEffect(() => {
    if (!open || viewingAsSomeoneElse || !user) return
    setCode("")
    setCodeSent(false)
    load()
  }, [open, viewingAsSomeoneElse, user, load])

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
      load()
    } else {
      setCodeSent(true)
      toast.success("Code sent", { description: "Check your texts for a 6-digit code." })
    }
  }

  const confirm = async () => {
    const data = await call("POST", { action: "confirm", code })
    if (!data) return
    toast.success("Phone verified", { description: "You can now text chores to Ganamos." })
    setCodeSent(false)
    setCode("")
    setPhone("")
    load()
  }

  const remove = async () => {
    if (await call("DELETE")) {
      toast.success("Phone removed")
      load()
    }
  }

  return (
    <section className="space-y-phi-2">
      <Label>Text or email a chore</Label>
      <p className="text-phi-sm text-muted-foreground">
        Send a chore like &ldquo;Clean your room&rdquo; or &ldquo;Ava: feed the dog&rdquo; and it posts to your family, paid from your
        balance.
        {status.textNumber && (
          <>
            {" "}Text it to <span className="font-medium text-foreground">{status.textNumber}</span>; we&rsquo;ll ask how many sats, and you
            reply 1, 2, 3 or 4.
          </>
        )}
        {status.choresEmail && (
          <>
            {" "}Or email it from your account email to <span className="font-medium text-foreground">{status.choresEmail}</span> to post it
            right away with the default reward.
          </>
        )}
      </p>

      {status.phone && !codeSent ? (
        <div className="flex h-12 items-center justify-between rounded-[13px] bg-muted px-4">
          <span className="font-medium">{status.phone}</span>
          <Button variant="ghost" size="sm" onClick={remove} disabled={busy}>
            Remove
          </Button>
        </div>
      ) : null}

      {!codeSent ? (
        <div className="flex gap-phi-2">
          <Input
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder={status.phone ? "Use a different number" : "Your mobile number"}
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
      )}
    </section>
  )
}
