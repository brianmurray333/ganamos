"use client"

/**
 * The sats reward picker from the new-post page: minus and plus buttons
 * either side of the amount, "sats reward" with the bitcoin logo under it,
 * and the dollar value under that. Steps of 500.
 */
import Image from "next/image"
import { Minus, Plus } from "lucide-react"
import { formatSatsValue } from "@/lib/utils"

export function RewardStepper({
  value,
  onChange,
  min = 500,
  step = 500,
  usd,
}: {
  value: number
  onChange: (sats: number) => void
  min?: number
  step?: number
  /** The amount in dollars, e.g. "$0.47" (left out while the price loads) */
  usd?: string | null
}) {
  const round = "flex h-12 w-12 items-center justify-center rounded-full bg-gray-100 transition-colors hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-gray-800 dark:hover:bg-gray-700"
  return (
    <div className="flex flex-col items-center space-y-4 py-2">
      <div className="flex w-full max-w-xs items-center justify-between">
        <button
          type="button"
          aria-label={`${step.toLocaleString()} sats less`}
          onClick={() => onChange(Math.max(min, value - step))}
          disabled={value <= min}
          className={round}
        >
          <Minus className="h-5 w-5 text-gray-600 dark:text-gray-300" strokeWidth={3} />
        </button>
        <span className="w-32 text-center text-5xl font-light text-gray-900 dark:text-white" aria-live="polite">
          {formatSatsValue(value).replace(" sats", "").replace(".0", "")}
        </span>
        <button
          type="button"
          aria-label={`${step.toLocaleString()} sats more`}
          onClick={() => onChange(value + step)}
          className={round}
        >
          <Plus className="h-5 w-5 text-gray-600 dark:text-gray-300" strokeWidth={3} />
        </button>
      </div>
      <div className="flex items-center space-x-2 text-base text-gray-500 dark:text-gray-400">
        <Image src="/images/bitcoin-logo.png" alt="" width={20} height={20} className="h-5 w-5 object-contain" />
        <span>sats reward</span>
      </div>
      <p className={`h-5 text-sm text-gray-400 transition-opacity dark:text-gray-500 ${usd ? "opacity-100" : "opacity-0"}`}>
        {usd ? `${usd} USD` : "$0.00 USD"}
      </p>
    </div>
  )
}
