"use client"

/**
 * Connect your own Lightning wallet (NWC) as a sheet: one sentence on why,
 * a name for the wallet and its connection string, then a short "connected"
 * screen. Opened from the Wallet's connect card.
 */

import { useState } from "react"
import { BottomSheet, BottomSheetContent, BottomSheetDescription } from "@/components/ui/bottom-sheet"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { toast } from "@/components/ui/toast"
import { Check, Loader2 } from "lucide-react"
import { SheetHeader } from "@/components/profile-sheets/sheet-header"

interface WalletConnectionModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConnected?: () => void
}

type Step = "connect" | "success"

export function WalletConnectionModal({ open, onOpenChange, onConnected }: WalletConnectionModalProps) {
  const [step, setStep] = useState<Step>("connect")
  const [connectionString, setConnectionString] = useState("")
  const [walletName, setWalletName] = useState("")
  const [isConnecting, setIsConnecting] = useState(false)
  const [connectedWallet, setConnectedWallet] = useState<{ name: string; balance?: number } | null>(null)

  const resetModal = () => {
    setStep("connect")
    setConnectionString("")
    setWalletName("")
    setIsConnecting(false)
    setConnectedWallet(null)
  }

  const handleClose = () => {
    if (isConnecting) return
    resetModal()
    onOpenChange(false)
  }

  const handleConnect = async () => {
    const value = connectionString.trim()
    if (!value) return
    if (!value.startsWith("nostr+walletconnect://")) {
      toast.error("That's not a connection string", {
        description: "It starts with nostr+walletconnect://",
      })
      return
    }

    setIsConnecting(true)
    try {
      const response = await fetch("/api/wallet/nwc/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          connectionString: value,
          walletName: walletName.trim() || "My Lightning Wallet",
        }),
      })
      const result = await response.json()
      if (result.success) {
        setConnectedWallet({ name: result.wallet.name, balance: result.wallet.balance })
        setStep("success")
        onConnected?.()
      } else {
        toast.error("Couldn't connect", { description: result.error || "Please try again." })
      }
    } catch {
      toast.error("Couldn't connect", { description: "Please try again." })
    } finally {
      setIsConnecting(false)
    }
  }

  return (
    <BottomSheet open={open} onOpenChange={(o) => !o && handleClose()}>
      <BottomSheetContent
        onDismiss={handleClose}
        dismissible={!isConnecting}
        className="h-[calc(var(--sheet-vh,100dvh)*0.75)]"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          ;(e.currentTarget as HTMLElement | null)?.focus()
        }}
        header={<SheetHeader title={step === "success" ? "Wallet connected" : "Connect wallet"} />}
      >
        {step === "connect" ? (
          <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(e) => {
              e.preventDefault()
              handleConnect()
            }}
          >
            <div className="flex min-h-0 flex-1 flex-col gap-phi-5 overflow-y-auto overscroll-contain px-5 pb-phi-4 pt-phi-2">
              <BottomSheetDescription className="text-center text-muted-foreground">
                Pay and get paid straight from your own Lightning wallet. Ganamos never holds your sats.
              </BottomSheetDescription>

              <div className="space-y-phi-2">
                <Label htmlFor="wallet-name">Wallet name</Label>
                <Input
                  id="wallet-name"
                  placeholder="My Lightning Wallet"
                  value={walletName}
                  onChange={(e) => setWalletName(e.target.value)}
                  className="h-12 text-base"
                  maxLength={40}
                  autoComplete="off"
                />
              </div>

              <div className="space-y-phi-2">
                <Label htmlFor="connection-string">Connection string</Label>
                <Input
                  id="connection-string"
                  type="password"
                  placeholder="nostr+walletconnect://..."
                  value={connectionString}
                  onChange={(e) => setConnectionString(e.target.value)}
                  className="h-12 font-mono text-base"
                  autoComplete="off"
                />
                <p className="text-phi-sm text-muted-foreground">
                  In your wallet app, look for Nostr Wallet Connect (NWC). Keep it secret: anyone with it can spend
                  from your wallet.
                </p>
              </div>
            </div>

            {/* Docked: always in reach */}
            <div className="shrink-0 bg-background px-5 pb-phi-2 pt-phi-3">
              <Button type="submit" size="xl" className="w-full" disabled={isConnecting || !connectionString.trim()}>
                {isConnecting ? (
                  <>
                    <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                    Connecting...
                  </>
                ) : (
                  "Connect"
                )}
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-phi-4 overflow-y-auto px-5 pb-phi-4 pt-phi-2 text-center">
              <span className="flex h-16 w-16 items-center justify-center rounded-full bg-primary text-primary-foreground">
                <Check className="h-8 w-8" />
              </span>
              <div>
                <p className="text-lg font-semibold">{connectedWallet?.name}</p>
                {connectedWallet?.balance !== undefined && (
                  <p className="text-muted-foreground">{connectedWallet.balance.toLocaleString()} sats</p>
                )}
              </div>
              <BottomSheetDescription className="max-w-xs text-muted-foreground">
                Payments now come from this wallet, and rewards go to it. You can disconnect it any time.
              </BottomSheetDescription>
            </div>
            <div className="shrink-0 bg-background px-5 pb-phi-2 pt-phi-3">
              <Button size="xl" className="w-full" onClick={handleClose}>
                Done
              </Button>
            </div>
          </>
        )}
      </BottomSheetContent>
    </BottomSheet>
  )
}
