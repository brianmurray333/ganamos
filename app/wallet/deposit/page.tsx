"use client"

/**
 * /wallet/deposit: Receive sats as a page, for direct links. In the app,
 * receiving opens as a sheet (openReceiveSats).
 */
import { useRouter } from "next/navigation"
import { ReceiveSatsFlow } from "@/components/receive-sats-flow"

export default function DepositPage() {
  const router = useRouter()
  const back = () => {
    if (typeof window !== "undefined" && window.history.length > 1) router.back()
    else router.push("/wallet")
  }
  return <ReceiveSatsFlow variant="page" onClose={back} onReceived={() => router.push("/profile")} />
}
