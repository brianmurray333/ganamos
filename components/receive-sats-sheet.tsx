"use client"

/**
 * Receive sats as a sheet over whatever is showing. Mounted once in the app
 * layout; anything opens it with openReceiveSats(). The invoice is made when
 * it opens and stops being watched when it closes.
 */

import { useEffect, useState } from "react"
import { BottomSheet, BottomSheetContent } from "@/components/ui/bottom-sheet"
import { ReceiveSatsFlow } from "@/components/receive-sats-flow"
import { SheetHeader } from "@/components/profile-sheets/sheet-header"

const EVENT = "ganamos:receive-sats"
/** Fired when a payment came in, so open screens can reload balances */
export const SATS_RECEIVED_EVENT = "ganamos:sats-received"

export function openReceiveSats() {
  window.dispatchEvent(new Event(EVENT))
}

export function ReceiveSatsSheetHost() {
  const [open, setOpen] = useState(false)
  // A fresh invoice each time it opens
  const [key, setKey] = useState(0)

  useEffect(() => {
    const onOpen = () => {
      setKey((k) => k + 1)
      setOpen(true)
    }
    window.addEventListener(EVENT, onOpen)
    return () => window.removeEventListener(EVENT, onOpen)
  }, [])

  return (
    <BottomSheet open={open} onOpenChange={setOpen}>
      <BottomSheetContent
        onDismiss={() => setOpen(false)}
        className="h-[calc(var(--sheet-vh,100dvh)*0.92)]"
        header={<SheetHeader title="Receive Bitcoin" />}
      >
        {open && (
          <ReceiveSatsFlow
            key={key}
            variant="sheet"
            onClose={() => setOpen(false)}
            onReceived={() => {
              setOpen(false)
              window.dispatchEvent(new Event(SATS_RECEIVED_EVENT))
            }}
          />
        )}
      </BottomSheetContent>
    </BottomSheet>
  )
}
