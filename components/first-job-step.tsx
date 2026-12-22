"use client"

/**
 * The first job, right after a kid's pet is paired (the last step of
 * PetSetupSheet): pick a chore and a reward, and it's posted to the kid.
 * The reward starts at what the parent can already cover (up to 1,000 sats).
 * A parent whose balance is short pays a Lightning invoice for exactly the
 * difference (a deposit to their own wallet, as on the wallet page), only
 * once they choose to; once it is paid the job posts by itself. "Later"
 * leaves it for now. Nothing else is shown on the way: no
 * location, group or photo.
 */

import { useEffect, useRef, useState } from "react"
import { Check, Copy, Loader2, Pencil } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import QRCode from "@/components/qr-code"
import { PayWithWalletSheet } from "@/components/pay-with-wallet-sheet"
import { useAuth } from "@/components/auth-provider"
import { createDepositInvoice, checkDepositStatus } from "@/app/actions/lightning-actions"
import { checkPostSafetyCapsAction, createPostWithRewardAction } from "@/app/actions/post-actions"
import { cn } from "@/lib/utils"
import { RewardStepper } from "@/components/reward-stepper"

export const STARTER_CHORES = ["Make your bed", "Feed the dog", "Empty the dishwasher", "Tidy your room", "Help cook dinner"]

/** "$0.50", "$1", "$12.40" from sats and a BTC price in dollars */
function usd(sats: number, price: number | null) {
  if (!price) return null
  const v = (sats / 1e8) * price
  return v >= 10 ? `$${Math.round(v)}` : `$${v.toFixed(2).replace(/\.00$/, "")}`
}

type Stage = "pick" | "fund" | "posting" | "posted"

// Invoices last an hour (lib/lightning.ts); checked every 3 s until then
const INVOICE_CHECKS = 1200
const DEFAULT_REWARD = 1000

export function FirstJobStep({
  kidId,
  kidName,
  petName,
  onDone,
  onLater,
  onAnother,
}: {
  kidId: string
  /** First name */
  kidName: string
  petName: string
  onDone: () => void
  /** "Later": no job for now (closes the setup) */
  onLater?: () => void
  /** "Create another job": back to picking one (the sheet's title follows) */
  onAnother?: () => void
}) {
  const { user, profile, refreshProfile } = useAuth()
  const [stage, setStage] = useState<Stage>("pick")
  const [chore, setChore] = useState(STARTER_CHORES[0])
  // "Make your own": the field to type a job opens (starts empty)
  const [ownJob, setOwnJob] = useState(false)
  const [ownText, setOwnText] = useState("")
  // The job just posted, for "View job"
  const [postedId, setPostedId] = useState<string | null>(null)
  const [reward, setReward] = useState(DEFAULT_REWARD)
  // Changed the reward themselves: the balance loading later doesn't move it
  const rewardTouched = useRef(false)
  const [price, setPrice] = useState<number | null>(null)
  const [invoice, setInvoice] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const poll = useRef<ReturnType<typeof setInterval> | null>(null)
  // Each invoice gets a number; leaving the funding screen bumps it, so a
  // check still in flight for an abandoned invoice can't post the job
  const fundRun = useRef(0)
  const [expired, setExpired] = useState(false)
  const [payWithOpen, setPayWithOpen] = useState(false)
  const posting = useRef(false)

  useEffect(() => {
    let live = true
    fetch("/api/bitcoin-price")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (live && typeof d?.price === "number") setPrice(d.price)
      })
      .catch(() => {})
    return () => {
      live = false
      if (poll.current) clearInterval(poll.current)
    }
  }, [])

  const title = (ownJob ? ownText : chore).trim()
  const balance = profile?.balance ?? 0

  // Start at what they can already pay, so the first job needn't need a
  // top-up; with nothing in the wallet it stays at the usual amount
  useEffect(() => {
    if (rewardTouched.current || stage !== "pick") return
    setReward(balance > 0 ? Math.min(DEFAULT_REWARD, balance) : DEFAULT_REWARD)
  }, [balance, stage])
  const short = Math.max(0, reward - balance)

  const post = async () => {
    if (!user || posting.current) return
    posting.current = true
    setStage("posting")
    try {
      const caps = await checkPostSafetyCapsAction({ userId: user.id, reward })
      if (!caps.allowed) throw new Error(caps.error || "Can't post a job right now.")
      const postId = crypto.randomUUID()
      const result = await createPostWithRewardAction({
        postId,
        userId: user.id,
        title: title.substring(0, 50),
        description: title,
        reward,
        assignedTo: kidId,
        createdBy: profile?.name || null,
        createdByAvatar: profile?.avatar_url || null,
        memo: `Post reward for: ${title.substring(0, 50)}`,
      })
      if (!result.success) throw new Error(result.error || "The job wasn't posted.")
      setPostedId(postId)
      setStage("posted")
      void refreshProfile?.()
      // The kid gets the usual "new job" email; their pet announces it on its next check-in
      fetch("/api/email/job-assigned", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          postId,
          assignedToUserId: kidId,
          assignerUserId: user.id,
          jobTitle: title.substring(0, 50),
          jobDescription: title,
          reward,
        }),
      }).catch(() => {})
    } catch (e) {
      toast.error("Couldn't post the job", { description: e instanceof Error ? e.message : "Please try again." })
      setStage("pick")
    } finally {
      posting.current = false
    }
  }

  // Short: an invoice for the difference into the parent's own wallet; when
  // it's paid (the server credits the balance) the job posts
  const fund = async () => {
    if (!user) return
    const run = ++fundRun.current
    setStage("fund")
    setInvoice(null)
    setExpired(false)
    const res = await createDepositInvoice(short, user.id)
    if (run !== fundRun.current) return
    if (!res?.success || !res.paymentRequest || !res.rHash) {
      toast.error("Couldn't make the invoice", { description: res?.error || "Please try again." })
      setStage("pick")
      return
    }
    setInvoice(res.paymentRequest)
    const rHash = res.rHash
    let tries = 0
    if (poll.current) clearInterval(poll.current)
    poll.current = setInterval(async () => {
      tries++
      const status = await checkDepositStatus(rHash).catch(() => null)
      if (run !== fundRun.current) return
      if ((status as { blocked?: boolean } | null)?.blocked) {
        // Paid, but held back (over the balance limit): not added, so don't
        // post, and don't offer another invoice to pay
        if (poll.current) clearInterval(poll.current)
        poll.current = null
        toast.error("Payment not added yet", { description: status?.error || "Please contact support." })
        setStage("pick")
        return
      }
      if (status?.settled) {
        if (poll.current) clearInterval(poll.current)
        poll.current = null
        await refreshProfile?.()
        void post()
      } else if (tries >= INVOICE_CHECKS) {
        // The invoice has expired (it lasts an hour): offer a fresh one
        if (poll.current) clearInterval(poll.current)
        poll.current = null
        setExpired(true)
      }
    }, 3000)
  }

  const submit = () => {
    if (!title) return
    if (short > 0) void fund()
    else void post()
  }

  if (stage === "posted" || stage === "posting") {
    return (
      <div className="my-auto space-y-phi-3 py-phi-3 text-center" aria-live="polite">
        <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-green-600 text-white">
          {stage === "posting" ? <Loader2 className="h-8 w-8 animate-spin" /> : <Check className="h-8 w-8" />}
        </span>
        <p className="text-xl font-semibold">{stage === "posting" ? "Posting the job..." : `Job sent to ${kidName}!`}</p>
        {stage === "posted" && (
          <>
            <p className="text-phi-sm text-muted-foreground">
              {petName} will tell {kidName}, and you&apos;ll approve and pay once it&apos;s done.
            </p>
            <div className="space-y-phi-3 pt-phi-2">
              {postedId ? (
                <Button asChild size="xl" className="w-full text-white">
                  <a href={`/post/${postedId}`} onClick={onDone}>
                    View job
                  </a>
                </Button>
              ) : (
                <Button size="xl" className="w-full text-white" onClick={onDone}>
                  Done
                </Button>
              )}
              <Button
                size="xl"
                variant="outline"
                className="w-full"
                onClick={() => {
                  setOwnJob(false)
                  setOwnText("")
                  setPostedId(null)
                  setStage("pick")
                  onAnother?.()
                }}
              >
                Create another job
              </Button>
            </div>
          </>
        )}
      </div>
    )
  }

  if (stage === "fund") {
    return (
      <div className="space-y-phi-3 text-center">
        <div>
          <p className="text-2xl font-semibold">{short.toLocaleString()} sats</p>
          {usd(short, price) && <p className="text-phi-sm text-muted-foreground">about {usd(short, price)}</p>}
        </div>
        <div className="mx-auto w-fit rounded-xl bg-white p-4" data-testid="first-job-invoice">
          {invoice ? (
            <QRCode data={invoice} size={200} color="#000000" backgroundColor="#ffffff" cornerColor="#10b981" />
          ) : (
            <div className="flex h-[200px] w-[200px] items-center justify-center">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          )}
        </div>
        {invoice && (
          <div className="space-y-phi-2">
            <Button size="xl" className="w-full text-white" onClick={() => setPayWithOpen(true)}>
              Pay with River, Cash App...
            </Button>
            <Button
              size="xl"
              variant="outline"
              className="w-full"
              onClick={() => {
                navigator.clipboard?.writeText(invoice).then(
                  () => setCopied(true),
                  () => {},
                )
              }}
            >
              {copied ? <Check className="mr-2 h-5 w-5" /> : <Copy className="mr-2 h-5 w-5" />}
              {copied ? "Copied" : "Copy invoice"}
            </Button>
          </div>
        )}
        <p className="text-phi-sm text-muted-foreground">
          It goes into your Ganamos wallet, and the job posts as soon as it arrives.
        </p>
        {invoice && (
          <PayWithWalletSheet
            open={payWithOpen}
            onOpenChange={setPayWithOpen}
            invoice={invoice}
            amountLabel={`${short.toLocaleString()} sats${usd(short, price) ? ` (about ${usd(short, price)})` : ""}`}
          />
        )}
        {expired ? (
          <div className="space-y-phi-2">
            <p className="text-phi-sm text-muted-foreground">This invoice expired.</p>
            <Button size="xl" variant="outline" className="w-full" onClick={() => void fund()}>
              Make a new invoice
            </Button>
          </div>
        ) : (
          <p className="flex items-center justify-center gap-2 text-phi-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Waiting for payment...
          </p>
        )}
        <button
          type="button"
          className="text-phi-sm underline"
          onClick={() => {
            // Drop this invoice's checks: paying it later only tops up the wallet
            fundRun.current++
            if (poll.current) clearInterval(poll.current)
            poll.current = null
            setStage("pick")
          }}
        >
          Change the job
        </button>
      </div>
    )
  }

  return (
    <form
      className="space-y-phi-3"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <div className="flex flex-wrap gap-2" role="group" aria-label="Pick a job">
        {STARTER_CHORES.map((c) => {
          const on = !ownJob && chore === c
          return (
            <button
              key={c}
              type="button"
              aria-pressed={on}
              onClick={() => {
                setOwnJob(false)
                setChore(c)
              }}
              className={cn(
                "rounded-full border px-4 py-2 text-base transition-colors",
                on ? "border-green-600 bg-green-50 font-medium dark:bg-green-950" : "border-border",
              )}
            >
              {c}
            </button>
          )
        })}
        <button
          type="button"
          aria-pressed={ownJob}
          onClick={() => setOwnJob(true)}
          className={cn(
            "flex w-full items-center justify-center gap-2 rounded-full border-2 border-dashed px-4 py-3 text-lg font-semibold transition-colors",
            ownJob
              ? "border-purple-500 bg-purple-50 text-purple-700 dark:bg-purple-950 dark:text-purple-300"
              : "border-purple-400/70 text-purple-600 dark:text-purple-300",
          )}
        >
          <Pencil className="h-5 w-5" aria-hidden="true" />
          Make your own
        </button>
      </div>
      {ownJob && (
        <Input
          value={ownText}
          onChange={(e) => setOwnText(e.target.value)}
          placeholder={`A job for ${kidName}`}
          aria-label="Your job"
          className="h-12 text-lg"
          maxLength={120}
          autoComplete="off"
          autoFocus
          enterKeyHint="done"
        />
      )}
      {/* Room between the job picks and the reward, so they don't run together */}
      <div className="pt-phi-4">
        <RewardStepper
          value={reward}
          onChange={(v) => {
            rewardTouched.current = true
            setReward(v)
          }}
          usd={usd(reward, price)}
        />
      </div>
      <Button type="submit" size="xl" className="w-full text-white" disabled={!title}>
        {short > 0 ? "Add sats and post job" : "Post job"}
      </Button>
      {short > 0 && (
        <p className="text-center text-phi-sm text-muted-foreground">
          You have {balance.toLocaleString()} sats. You&apos;ll add {short.toLocaleString()} to post it.
        </p>
      )}
      {onLater && (
        <Button type="button" size="xl" variant="outline" className="w-full" onClick={onLater}>
          Later
        </Button>
      )}
    </form>
  )
}
