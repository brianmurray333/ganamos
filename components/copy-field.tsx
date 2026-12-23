"use client"

import { useEffect, useRef, useState } from "react"
import { Check, Copy } from "lucide-react"
import { toast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"

interface CopyFieldProps {
  value: string
  /** Accessible name, e.g. "Copy invite link" */
  label: string
  /** Classes for the value text (font, size, alignment) */
  valueClassName?: string
  className?: string
}

/**
 * A read-only value that copies itself when tapped. The copy icon sits inside
 * the field on the right and turns into a check for a moment after copying.
 */
export function CopyField({ value, label, valueClassName, className }: CopyFieldProps) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>()

  useEffect(() => () => clearTimeout(timer.current), [])

  const copy = async () => {
    if (!value) return
    try {
      await navigator.clipboard.writeText(value)
    } catch (error) {
      console.error("Failed to copy:", error)
      toast.error("Couldn't copy")
      return
    }
    setCopied(true)
    toast.success("Copied")
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), 1500)
  }

  const Icon = copied ? Check : Copy

  return (
    <button
      type="button"
      onClick={copy}
      aria-label={`${label}: ${value}`}
      title={label}
      className={cn(
        "relative flex h-11 w-full min-w-0 flex-1 items-center rounded-md border border-input bg-muted/60 pl-3 pr-11 text-left",
        "transition-colors hover:bg-muted active:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      <span className={cn("block min-w-0 flex-1 truncate", valueClassName)}>{value}</span>
      <span
        aria-hidden="true"
        data-copied={copied ? "true" : undefined}
        className="pointer-events-none absolute inset-y-0 right-0 flex w-11 items-center justify-center text-muted-foreground"
      >
        <Icon className={cn("h-4 w-4", copied && "text-green-500")} />
      </span>
    </button>
  )
}
