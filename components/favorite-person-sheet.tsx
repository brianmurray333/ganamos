"use client"

import { useEffect, useState } from "react"
import Image from "next/image"
import { ArrowLeftRight, Send, UserMinus } from "lucide-react"
import { BottomSheet, BottomSheetContent, BottomSheetTitle } from "@/components/ui/bottom-sheet"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { ActionRow, ListBlock } from "@/components/profile-sheets/sheet-list"
import { openSendSats } from "@/components/send-sats-sheet"
import { useAuth } from "@/components/auth-provider"
import { formatSatsValue } from "@/lib/utils"

export type FavoritePerson = {
  id: string
  name: string | null
  username: string | null
  avatar_url: string | null
  /** -1 when it isn't shown (not loaded, or a parent's when viewing as a kid) */
  balance: number
}

/**
 * A favorite's mini profile, opened by tapping their tile: who they are, and
 * what you can do — send them sats, switch to their account (your child
 * accounts only), or take them off your favorites (people you added; your
 * own kids are here because they're your kids, so they aren't removed here).
 */
export function FavoritePersonSheet({
  person,
  onOpenChange,
  canSwitch,
  isSwitchBack = false,
  canRemove,
  onRemove,
}: {
  person: FavoritePerson | null
  onOpenChange: (open: boolean) => void
  canSwitch: boolean
  /** This is the signed-in parent, seen while viewing as a kid: switching goes back to them */
  isSwitchBack?: boolean
  canRemove: boolean
  onRemove: (person: FavoritePerson) => Promise<boolean>
}) {
  const { switchToAccount, switchingAccount, switchingToUserId } = useAuth()
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [switchStarted, setSwitchStarted] = useState(false)
  // Keep the last person on screen while the sheet slides away
  const [shown, setShown] = useState<FavoritePerson | null>(person)
  useEffect(() => {
    if (person) setShown(person)
    setConfirmRemove(false)
    setSwitchStarted(false)
  }, [person])

  // Close once the switch this sheet started has finished
  useEffect(() => {
    if (switchStarted && !switchingAccount) {
      setSwitchStarted(false)
      onOpenChange(false)
    }
  }, [switchStarted, switchingAccount, onOpenChange])

  const p = shown
  const firstName = p?.name?.split(" ")[0] || p?.username || "them"
  const switching = !!p && switchingToUserId === p.id

  return (
    <BottomSheet open={!!person} onOpenChange={(o) => !o && !switching && onOpenChange(false)}>
      <BottomSheetContent
        onDismiss={() => !switching && onOpenChange(false)}
        aria-describedby={undefined}
        header={
          <div className="flex flex-col items-center gap-2 px-5 pb-4 pt-6 text-center">
            <Avatar className="h-20 w-20">
              <AvatarImage src={p?.avatar_url ?? undefined} alt={p?.name || "Favorite"} className="object-cover" />
              <AvatarFallback>{(p?.name || "?").charAt(0)}</AvatarFallback>
            </Avatar>
            <BottomSheetTitle className="text-xl font-bold">{p?.name || p?.username || "Favorite"}</BottomSheetTitle>
            {p?.username && <p className="-mt-1.5 text-sm text-muted-foreground">@{p.username}</p>}
            {p && p.balance >= 0 && (
              <p className="flex items-center gap-1.5 text-base font-semibold">
                <span className="relative h-4 w-4">
                  <Image src="/images/bitcoin-logo.png" alt="" fill className="object-contain" />
                </span>
                {formatSatsValue(p.balance)}
              </p>
            )}
          </div>
        }
      >
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-6">
          {p && !confirmRemove && (
            <ListBlock>
              <ActionRow
                icon={<Send className="h-[18px] w-[18px]" />}
                label="Send sats"
                onClick={() => {
                  onOpenChange(false)
                  openSendSats(p.username ? { to: p.username } : { recipientId: p.id })
                }}
              />
              {canSwitch && (
                <ActionRow
                  icon={
                    switching ? (
                      <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                    ) : (
                      <ArrowLeftRight className="h-[18px] w-[18px]" />
                    )
                  }
                  label={
                    isSwitchBack
                      ? switching ? "Switching back..." : "Switch back to your account"
                      : switching ? `Switching to ${firstName}...` : `Switch to ${firstName}'s account`
                  }
                  onClick={() => {
                    if (switchingAccount) return
                    setSwitchStarted(true)
                    switchToAccount(p.id)
                  }}
                />
              )}
              {canRemove && (
                <ActionRow
                  icon={<UserMinus className="h-[18px] w-[18px]" />}
                  label="Remove from favorites"
                  destructive
                  onClick={() => setConfirmRemove(true)}
                />
              )}
            </ListBlock>
          )}
          {p && confirmRemove && (
            <div className="space-y-3 pt-1 text-center">
              <p className="text-base">Remove {firstName} from your favorites?</p>
              <Button
                size="xl"
                variant="outline"
                className="w-full border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive"
                disabled={removing}
                onClick={async () => {
                  setRemoving(true)
                  const ok = await onRemove(p)
                  setRemoving(false)
                  if (ok) onOpenChange(false)
                }}
              >
                {removing ? "Removing..." : "Remove"}
              </Button>
              <Button size="xl" variant="ghost" className="w-full" disabled={removing} onClick={() => setConfirmRemove(false)}>
                Cancel
              </Button>
            </div>
          )}
        </div>
      </BottomSheetContent>
    </BottomSheet>
  )
}
