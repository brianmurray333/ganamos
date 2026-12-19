"use client"

/**
 * "Pay with…": a sheet of wallet apps a parent can pay a Lightning invoice
 * from, River first. Tapping one copies the invoice and opens the app:
 *  - Cash App has a link that opens it with the invoice ready to pay (it can
 *    pay from a dollar balance),
 *  - River, Coinbase and Strike have no documented invoice link: the invoice
 *    is copied and the sheet says where to paste it (Send, then paste), with
 *    a link to get the app,
 *  - "Another wallet" hands the invoice to whatever wallet the phone has for
 *    lightning: links (Phoenix, Wallet of Satoshi, ...).
 * Robinhood isn't here: it can't pay Lightning invoices.
 */

import { useState } from "react"
import { Check, Zap } from "lucide-react"
import { BottomSheet, BottomSheetContent, BottomSheetDescription, BottomSheetTitle } from "@/components/ui/bottom-sheet"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export type WalletApp = {
  id: string
  name: string
  /** The app's own icon (public/images/wallets) */
  icon?: string
  /** A badge in the app's colours, where there's no icon */
  badge: { bg: string; fg: string; mark: string }
  /** A link that opens the app with the invoice, if the app has one */
  payLink?: (invoice: string) => string
  /** Where to paste it in the app, when there's no link */
  howTo?: string
  /** The app's site, for people who don't have it */
  site?: string
  note?: string
}

export const WALLET_APPS: WalletApp[] = [
  {
    id: "river",
    name: "River",
    icon: "/images/wallets/river.png",
    badge: { bg: "#0f1e3d", fg: "#ffffff", mark: "R" },
    howTo: "Open River, tap Send, and paste.",
    site: "https://river.com",
    note: "Recommended",
  },
  {
    id: "cashapp",
    name: "Cash App",
    icon: "/images/wallets/cashapp.png",
    badge: { bg: "#00d632", fg: "#ffffff", mark: "$" },
    payLink: (invoice) => `https://cash.app/launch/lightning/${encodeURIComponent(invoice)}`,
    site: "https://cash.app",
    note: "Can pay from your dollar balance",
  },
  {
    id: "coinbase",
    name: "Coinbase",
    icon: "/images/wallets/coinbase.png",
    badge: { bg: "#0052ff", fg: "#ffffff", mark: "C" },
    howTo: "Open Coinbase, tap Send, choose Bitcoin and paste. Pick Lightning if it asks.",
    site: "https://www.coinbase.com",
  },
  {
    id: "strike",
    name: "Strike",
    badge: { bg: "#111111", fg: "#ffffff", mark: "S" },
    howTo: "Open Strike, tap Send, and paste.",
    site: "https://strike.me",
  },
]

/** Copy text; false when the browser won't (no tap, no permission) */
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

function Badge({ app }: { app: WalletApp }) {
  if (app.icon) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={app.icon} alt="" aria-hidden="true" width={48} height={48} className="h-12 w-12 shrink-0 rounded-[13px]" />
  }
  return (
    <span
      aria-hidden="true"
      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[13px] text-xl font-bold"
      style={{ background: app.badge.bg, color: app.badge.fg }}
    >
      {app.badge.mark}
    </span>
  )
}

export function PayWithWalletSheet({
  open,
  onOpenChange,
  invoice,
  amountLabel,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  invoice: string
  /** e.g. "1,000 sats (about $1)" */
  amountLabel?: string
}) {
  // The app picked that needs a paste: its steps replace the list
  const [picked, setPicked] = useState<WalletApp | null>(null)
  const [copied, setCopied] = useState(false)

  const choose = async (app: WalletApp) => {
    const ok = await copy(invoice)
    setCopied(ok)
    if (app.payLink) {
      window.location.href = app.payLink(invoice)
      return
    }
    setPicked(app)
  }

  return (
    <BottomSheet
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o)
        if (!o) setPicked(null)
      }}
    >
      <BottomSheetContent onDismiss={() => onOpenChange(false)}>
        {/* Scrolls inside the sheet, so every app is reachable on a short screen */}
        <div className="min-h-0 flex-1 space-y-phi-3 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-2">
          <div>
            <BottomSheetTitle className="text-xl font-bold">{picked ? `Pay with ${picked.name}` : "Pay with"}</BottomSheetTitle>
            <BottomSheetDescription className="mt-1 text-phi-sm text-muted-foreground">
              {picked
                ? copied
                  ? "The invoice is copied."
                  : "Copy the invoice, then paste it in the app."
                : amountLabel
                  ? `Pay ${amountLabel} from any of these.`
                  : "Pay from any of these."}
            </BottomSheetDescription>
          </div>

          {picked ? (
            <div className="space-y-phi-3">
              <div className="flex items-center gap-3 rounded-[13px] border p-3">
                <Badge app={picked} />
                <p className="text-[15px]">{picked.howTo}</p>
              </div>
              {!copied && (
                <Button size="xl" variant="outline" className="w-full" onClick={async () => setCopied(await copy(invoice))}>
                  Copy invoice
                </Button>
              )}
              {copied && (
                <p className="flex items-center gap-2 text-phi-sm text-green-700 dark:text-green-400">
                  <Check className="h-4 w-4" aria-hidden="true" /> Copied. Come back here once it&apos;s paid.
                </p>
              )}
              {picked.site && (
                <a href={picked.site} target="_blank" rel="noopener noreferrer" className="block text-phi-sm underline">
                  Don&apos;t have {picked.name}? Get it
                </a>
              )}
              <button type="button" className="text-phi-sm text-muted-foreground underline" onClick={() => setPicked(null)}>
                Pick another app
              </button>
            </div>
          ) : (
            <ul className="space-y-phi-2">
              {WALLET_APPS.map((app) => (
                <li key={app.id}>
                  <button
                    type="button"
                    onClick={() => void choose(app)}
                    className="flex w-full items-center gap-3 rounded-[13px] border p-3 text-left transition-colors hover:bg-muted/60 active:bg-muted"
                  >
                    <Badge app={app} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[16px] font-semibold">{app.name}</span>
                      {app.note && (
                        <span className={cn("block text-phi-sm", app.id === "river" ? "font-medium text-green-700 dark:text-green-400" : "text-muted-foreground")}>
                          {app.note}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
              <li>
                <a
                  href={`lightning:${invoice}`}
                  onClick={() => void copy(invoice)}
                  className="flex w-full items-center gap-3 rounded-[13px] border p-3 transition-colors hover:bg-muted/60 active:bg-muted"
                >
                  <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[13px] bg-amber-400 text-amber-950">
                    <Zap className="h-6 w-6" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[16px] font-semibold">Another Lightning wallet</span>
                    <span className="block text-phi-sm text-muted-foreground">Phoenix, Wallet of Satoshi and others</span>
                  </span>
                </a>
              </li>
            </ul>
          )}
        </div>
      </BottomSheetContent>
    </BottomSheet>
  )
}
