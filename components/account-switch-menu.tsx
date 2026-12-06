"use client"

import { useEffect, useRef, useState } from "react"
import { Check, Loader2 } from "lucide-react"
import { useAuth } from "@/components/auth-provider"
import { cn } from "@/lib/utils"

/**
 * State for an account-switcher dropdown: choosing a row starts the switch and
 * keeps the menu open (rows locked, a spinner on the chosen one) until it
 * settles, then closes it. Use with a controlled Radix DropdownMenu:
 *
 *   const menu = useAccountSwitchMenu()
 *   <DropdownMenu open={menu.open} onOpenChange={menu.onOpenChange}>
 *     <DropdownMenuItem disabled={menu.locked} onSelect={(e) => menu.choose(e, account.id)}>
 *
 * `choose(e, null)` switches back to the signed-in user's own account.
 */
export function useAccountSwitchMenu(onOpenChangeExtra?: (open: boolean) => void) {
  const { user, switchingAccount, switchingToUserId, switchToAccount, resetToMainAccount } = useAuth()
  const [open, setOpen] = useState(false)
  const waitingForSwitch = useRef(false)

  // Close once the switch this menu started has settled
  useEffect(() => {
    if (!switchingAccount && waitingForSwitch.current) {
      waitingForSwitch.current = false
      setOpen(false)
      onOpenChangeExtra?.(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [switchingAccount])

  const onOpenChange = (next: boolean) => {
    // Stay open (and locked) while a switch is in flight
    if (!next && switchingAccount) return
    setOpen(next)
    onOpenChangeExtra?.(next)
  }

  const choose = (e: Event | React.SyntheticEvent, accountId: string | null) => {
    e.preventDefault()
    if (switchingAccount || !user) return
    waitingForSwitch.current = true
    if (accountId && accountId !== user.id) switchToAccount(accountId)
    else resetToMainAccount()
  }

  /** Extra classes for a row: the one being switched to isn't dimmed with the rest */
  const rowClassName = (accountId: string | null | undefined) =>
    accountId && switchingToUserId === accountId ? "data-[disabled]:opacity-100" : ""

  return { open, onOpenChange, choose, locked: switchingAccount, rowClassName }
}

/** Trailing marker for a switcher row: spinner while switching to it, else a check when selected. */
export function AccountSwitchRowStatus({
  accountId,
  selected,
  className,
  checkClassName,
}: {
  /** The row's account id (the signed-in user's id for their own account) */
  accountId: string | null | undefined
  selected: boolean
  className?: string
  checkClassName?: string
}) {
  const { switchingToUserId } = useAuth()
  if (accountId && switchingToUserId === accountId) {
    return <Loader2 className={cn("h-4 w-4 animate-spin text-muted-foreground", className)} aria-label="Switching" />
  }
  if (selected) {
    return <Check className={cn("h-4 w-4 text-primary", className, checkClassName)} aria-label="Current account" />
  }
  return null
}
