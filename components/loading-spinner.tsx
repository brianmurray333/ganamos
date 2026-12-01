import { BreathingLoader } from "@/components/breathing-loader"

export function LoadingSpinner({ message = "Loading" }: { message?: string }) {
  return (
    <div className="fixed inset-0 flex flex-col items-center justify-center">
      <BreathingLoader message={message.replace(/\.{3}|…$/, "")} />
    </div>
  )
}
