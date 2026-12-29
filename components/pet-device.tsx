"use client"

/**
 * The pet in the pet sheet, as the device: its 128x64 screen in a thin
 * outline of the case, with the one button at the left end, like the real
 * thing, or at the right end for a right-handed case ("Button on the right").
 * That case is the same case turned round and the pet flips its screen to
 * match, so the picture reads the same way up either way: only the button
 * moves. A quick press shows the next view (home, best scores, latest job);
 * a press held for HOLD_MS opens what the view is about. Keyboard: Enter or
 * Space, held the same way. Everything shown is app-side data, so the button
 * works when the pet is offline too (the screen is dimmed: its last known
 * state).
 */
import { useEffect, useRef, useState } from "react"
import { Zap } from "lucide-react"
import {
  describePetScreen,
  drawPetScreen,
  nextView,
  OLED_H,
  OLED_W,
  type PetScreenData,
  type PetScreenView,
} from "@/lib/pet-screen/oled"
import type { PetStatus } from "@/lib/pet-device-status"
import { cn } from "@/lib/utils"

export const HOLD_MS = 700
/** A lit pixel: the panel's cool white */
const LIT = [214, 238, 255]

const BUTTON_LABEL: Record<PetScreenView, string> = {
  home: "Pet button: next screen",
  scores: "Pet button: next screen, hold to open the leaderboard",
  job: "Pet button: next screen, hold to open the job",
}

export function PetDevice({
  data,
  status,
  onHold,
  canHold,
  buttonRight = false,
}: {
  data: PetScreenData
  status: PetStatus
  /** A long press on a view (the parent opens what it's about) */
  onHold: (view: PetScreenView) => void
  /** Whether a hold on this view opens something */
  canHold?: (view: PetScreenView) => boolean
  /** Right-handed case: the button at the right end */
  buttonRight?: boolean
}) {
  const [view, setView] = useState<PetScreenView>("home")
  const [pressed, setPressed] = useState(false)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const screenRef = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const held = useRef(false)
  const viewRef = useRef(view)
  viewRef.current = view

  // Draw the screen
  useEffect(() => {
    let ctx: CanvasRenderingContext2D | null = null
    try {
      ctx = canvasRef.current?.getContext("2d") ?? null
    } catch {
      ctx = null
    }
    if (!ctx) return
    const { buf } = drawPetScreen(view, data)
    const img = ctx.createImageData(OLED_W, OLED_H)
    for (let i = 0; i < buf.length; i++) {
      const o = i * 4
      if (buf[i]) {
        img.data[o] = LIT[0]
        img.data[o + 1] = LIT[1]
        img.data[o + 2] = LIT[2]
      }
      img.data[o + 3] = 255
    }
    ctx.putImageData(img, 0, 0)
  }, [view, data])

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  const wiggle = () => {
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    if (reduce) return
    screenRef.current?.animate?.(
      [
        { transform: "translateX(0)" },
        { transform: "translateX(-2px)" },
        { transform: "translateX(2px)" },
        { transform: "translateX(0)" },
      ],
      { duration: 280, easing: "ease-in-out" },
    )
  }

  const hold = () => {
    const v = viewRef.current
    if (v === "home" || (canHold && !canHold(v))) wiggle()
    else onHold(v)
  }

  const start = () => {
    if (timer.current) return
    held.current = false
    setPressed(true)
    timer.current = setTimeout(() => {
      timer.current = null
      held.current = true
      hold()
    }, HOLD_MS)
  }

  /** commit: the press ended normally (a tap counts); false: cancelled */
  const end = (commit: boolean) => {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
      if (commit && !held.current) setView((v) => nextView(v))
    }
    setPressed(false)
  }

  const isPressKey = (k: string) => k === "Enter" || k === " " || k === "Spacebar"

  return (
    <div className="flex flex-col items-center gap-phi-3">
      <div
        data-testid="pet-device"
        data-button={buttonRight ? "right" : "left"}
        className={cn(
          // A slim case: the screen fills it but for a narrow end for the button
          "relative flex w-full max-w-[340px] items-center rounded-[20px] border-[1.5px] border-[#d9d3f0] bg-purple-500/[0.03] py-2 dark:border-[#3b3560]",
          buttonRight ? "pl-2.5" : "flex-row-reverse pr-2.5",
        )}
      >
        <div
          ref={screenRef}
          className="min-w-0 flex-1 rounded-md border-[1.5px] border-[#d9d3f0] p-[2px] dark:border-[#3b3560]"
        >
          {/* Black inset inside the bezel, so lit pixels never touch its edge */}
          <div className="overflow-hidden rounded-[3px] bg-black px-[7px] py-[6px]">
            <canvas
              ref={canvasRef}
              width={OLED_W}
              height={OLED_H}
              role="img"
              aria-label={describePetScreen(view, data)}
              data-view={view}
              className={cn(
                "block aspect-[2/1] w-full [image-rendering:pixelated]",
                status.online
                  ? "[filter:drop-shadow(0_0_2px_rgba(150,210,255,.55))]"
                  : "opacity-[.38]",
              )}
            />
          </div>
        </div>
        <div className="flex w-[52px] shrink-0 justify-center">
          <button
            type="button"
            aria-label={BUTTON_LABEL[view]}
            data-pressed={pressed || undefined}
            className="flex h-11 w-11 shrink-0 touch-manipulation select-none items-center justify-center rounded-full outline-none [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent] focus-visible:ring-2 focus-visible:ring-purple-500"
            onPointerDown={(e) => {
              if (e.pointerType === "mouse" && e.button !== 0) return
              ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
              start()
            }}
            onPointerUp={() => end(true)}
            onPointerCancel={() => end(false)}
            onContextMenu={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              if (!isPressKey(e.key)) return
              e.preventDefault()
              if (!e.repeat) start()
            }}
            onKeyUp={(e) => {
              if (!isPressKey(e.key)) return
              e.preventDefault()
              end(true)
            }}
            onBlur={() => end(false)}
            onClick={(e) => {
              // An assistive-technology activation (no pointer or key press): a tap
              if (e.detail === 0 && !timer.current) setView((v) => nextView(v))
            }}
          >
            <span
              aria-hidden="true"
              className={cn(
                "h-[30px] w-[30px] rounded-full border-[1.5px] motion-safe:transition-[background-color,box-shadow] motion-safe:duration-100",
                pressed
                  ? "border-[#a855f7] bg-[rgba(168,85,247,.35)] shadow-[0_0_14px_rgba(168,85,247,.45)]"
                  : "border-[#a79fd6] dark:border-[#5b5390]",
              )}
            />
          </button>
        </div>
      </div>
      <PetStatusLine status={status} />
    </div>
  )
}

export function PetStatusLine({ status }: { status: PetStatus }) {
  const parts: React.ReactNode[] = []
  if (status.online) {
    parts.push(
      <span key="on" className="inline-flex items-center gap-1.5">
        <span className="h-2 w-2 rounded-full bg-green-500" aria-hidden="true" />
        Online
      </span>,
    )
  } else {
    parts.push(
      <span key="off" className="text-amber-600 dark:text-amber-400">
        {status.label}
      </span>,
    )
  }
  if (status.battery !== null) {
    parts.push(
      <span
        key="batt"
        className={cn("inline-flex items-center gap-0.5", status.batteryLow && "font-medium text-red-600 dark:text-red-400")}
      >
        {status.battery}%
        {status.charging && <Zap className="h-3.5 w-3.5 fill-yellow-400 text-yellow-400" aria-label="charging" />}
      </span>,
    )
  }
  if (status.update === "waiting") {
    parts.push(
      <span key="upd" className="text-amber-600 dark:text-amber-400">
        Update waiting
      </span>,
    )
  } else if (status.update === "up_to_date") {
    parts.push(<span key="upd">Up to date</span>)
  }
  return (
    <p data-testid="pet-status" className="flex flex-wrap items-center justify-center gap-x-1.5 text-phi-sm text-muted-foreground">
      {parts.map((p, i) => (
        <span key={i} className="inline-flex items-center gap-1.5">
          {i > 0 && <span aria-hidden="true">·</span>}
          {p}
        </span>
      ))}
    </p>
  )
}
