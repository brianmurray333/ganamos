"use client"

/**
 * Send sats as a sheet, over whatever is showing (e.g. the Family sheet, so
 * closing it goes back there). Mounted once in the app layout; anything
 * opens it with openSendSats({ to }) or openSendSats({ recipientId }).
 */

import { useEffect, useState } from "react"
import { BottomSheet, BottomSheetContent } from "@/components/ui/bottom-sheet"
import { SendSatsFlow } from "@/components/send-sats-flow"
import { SheetHeader } from "@/components/profile-sheets/sheet-header"

const EVENT = "ganamos:send-sats"
/** Fired after a send, so open screens can reload balances and activity */
export const SATS_SENT_EVENT = "ganamos:sats-sent"

type Target = { to?: string | null; recipientId?: string | null }

export function openSendSats(target: Target = {}) {
  window.dispatchEvent(new CustomEvent<Target>(EVENT, { detail: target }))
}

export function SendSatsSheetHost() {
  const [open, setOpen] = useState(false)
  const [target, setTarget] = useState<Target>({})
  // A fresh flow each time it opens
  const [key, setKey] = useState(0)

  useEffect(() => {
    const onOpen = (e: Event) => {
      setTarget((e as CustomEvent<Target>).detail || {})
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
        header={<SheetHeader title="Send sats" />}
      >
        {open && (
          <SendSatsFlow
            key={key}
            variant="sheet"
            to={target.to}
            recipientId={target.recipientId}
            onClose={() => setOpen(false)}
            onSent={() => {
              setOpen(false)
              window.dispatchEvent(new Event(SATS_SENT_EVENT))
            }}
          />
        )}
      </BottomSheetContent>
    </BottomSheet>
  )
}
