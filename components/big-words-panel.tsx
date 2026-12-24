import type { CSSProperties, ReactNode } from "react"
import { cn } from "@/lib/utils"
import { renderTextWithLinks } from "@/lib/linkify"

/**
 * Block colours for a feed card with no photo. Each pair is the light-theme
 * tone, then the dark-theme one; both keep white text readable. A post always
 * gets the same colour (see bigWordsColor), so cards don't shuffle colours as
 * the feed re-renders.
 */
export const BIG_WORDS_PALETTE = [
  { name: "teal", light: "#0E6574", dark: "#0B5563" },
  { name: "plum", light: "#7A3369", dark: "#6B2D5C" },
  { name: "rust", light: "#9A4415", dark: "#8A3B12" },
  { name: "green", light: "#236B41", dark: "#1F5F3A" },
] as const

export type BigWordsColor = (typeof BIG_WORDS_PALETTE)[number]

/** A stable colour for a post: FNV-1a hash of its id, into the palette */
export function bigWordsColor(id: string | number | null | undefined): BigWordsColor {
  const s = String(id ?? "")
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return BIG_WORDS_PALETTE[(h >>> 0) % BIG_WORDS_PALETTE.length]
}

/**
 * Short jobs get bigger words. Each size caps the lines, so a long job ends
 * in an ellipsis instead of stretching the card.
 */
export function bigWordsSize(text: string): "xl" | "lg" | "md" {
  const n = text.trim().length
  if (n <= 22) return "xl"
  if (n <= 60) return "lg"
  return "md"
}

const sizeClass = {
  xl: "text-[44px] leading-[48px] line-clamp-3",
  lg: "text-[32px] leading-[38px] line-clamp-4",
  md: "text-[26px] leading-[32px] line-clamp-5",
} as const

/**
 * A job with no photo, as a solid colour block: the job in big, bold words,
 * then the meta row and the reward along the bottom.
 */
export function BigWordsPanel({
  id,
  text,
  badge,
  meta,
  reward,
  className,
}: {
  id: string
  text: string
  /** Status badge, shown above the words */
  badge?: ReactNode
  /** Poster, time, group and the like */
  meta: ReactNode
  /** Reward label, e.g. "1.5k" */
  reward: string
  className?: string
}) {
  const color = bigWordsColor(id)
  const size = bigWordsSize(text)
  return (
    <div
      data-testid="big-words-panel"
      data-color={color.name}
      style={{ "--bw-light": color.light, "--bw-dark": color.dark } as CSSProperties}
      className={cn(
        "flex min-h-[222px] w-full flex-col justify-between gap-[18px] p-5 text-white",
        "bg-[var(--bw-light)] dark:bg-[var(--bw-dark)]",
        className,
      )}
    >
      <div className="flex flex-col items-start gap-3">
        {badge}
        <p
          className={cn(
            "m-0 font-extrabold tracking-[-0.02em] [text-wrap:balance] [overflow-wrap:anywhere]",
            sizeClass[size],
          )}
        >
          {renderTextWithLinks(text)}
        </p>
      </div>
      <div className="flex items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-3 overflow-hidden text-[13px] leading-[18px] text-slate-100">
          {meta}
        </div>
        <span
          aria-label={`${reward} sats reward`}
          className="flex flex-none items-center gap-[7px] rounded-full bg-white py-1 pl-1 pr-[13px] text-base font-bold leading-6 text-gray-900"
        >
          <span
            aria-hidden="true"
            className="flex h-[26px] w-[26px] flex-none items-center justify-center rounded-full border border-[#C5792D] bg-[#FED56B]"
          >
            <img src="/images/bitcoin-logo.png" alt="" width={23} height={23} loading="lazy" />
          </span>
          {reward}
        </span>
      </div>
    </div>
  )
}
