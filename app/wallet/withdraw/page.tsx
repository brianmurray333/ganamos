"use client"

/**
 * /wallet/withdraw: Send sats as a page, for direct links (?to=<username> or
 * ?recipient=<id>). In the app, sending opens as a sheet (openSendSats).
 */
import { Suspense } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { LoadingSpinner } from "@/components/loading-spinner"
import { SendSatsFlow } from "@/components/send-sats-flow"

function WithdrawPageContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const back = () => {
    if (typeof window !== "undefined" && window.history.length > 1) router.back()
    else router.push("/wallet")
  }
  return (
    <SendSatsFlow
      variant="page"
      to={searchParams.get("to")}
      recipientId={searchParams.get("recipient")}
      onClose={back}
      onSent={() => router.push("/wallet")}
    />
  )
}

export default function WithdrawPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center">
          <LoadingSpinner />
        </div>
      }
    >
      <WithdrawPageContent />
    </Suspense>
  )
}
