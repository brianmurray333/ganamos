import type { CSSProperties } from "react"
import { cn } from "@/lib/utils"
import { renderTextWithLinks } from "@/lib/linkify"

/**
 * Block colours for a feed card with no photo: the app's three brand colours
 * (green Earn, purple Play, orange Care). Light theme uses the brand shades,
 * dark theme a step deeper; white text is at least 5:1 on every one.
 */
export const BIG_WORDS_PALETTE = [
  { name: "green", light: "#15803D", dark: "#166534" },
  { name: "purple", light: "#6D28D9", dark: "#5B21B6" },
  { name: "orange", light: "#A35400", dark: "#8A4500" },
] as const

export type BigWordsColor = (typeof BIG_WORDS_PALETTE)[number]
export type BigWordsColorName = BigWordsColor["name"]

/** A post with no photo, which the feed shows as big words on colour */
export function isPhotoless(post: { imageUrl?: string | null; image_url?: string | null; has_image?: boolean | null }): boolean {
  return !post.imageUrl && !post.image_url && post.has_image === false
}

/** A post's own colour, the same every render: FNV-1a hash of its id, into the palette */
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
 * Colours for a list of cards, top to bottom, so two photo-less cards next to
 * each other never match: a card that would match the one above it moves to
 * the next colour. A photo card in between breaks the run. Returns a colour
 * for each photo-less post, by id.
 */
export function assignBigWordsColors(
  posts: Array<{ id: string | number; imageUrl?: string | null; image_url?: string | null; has_image?: boolean | null }>,
): Map<string, BigWordsColorName> {
  const out = new Map<string, BigWordsColorName>()
  let above: number | null = null
  for (const post of posts) {
    if (!isPhotoless(post)) {
      above = null
      continue
    }
    let i = BIG_WORDS_PALETTE.indexOf(bigWordsColor(post.id))
    if (i === above) i = (i + 1) % BIG_WORDS_PALETTE.length
    out.set(String(post.id), BIG_WORDS_PALETTE[i].name)
    above = i
  }
  return out
}

/**
 * Short jobs get bigger words. Each size caps the lines so the words fit the
 * photo-sized frame, and a long job ends in an ellipsis.
 */
export function bigWordsSize(text: string): "xl" | "lg" | "md" {
  const n = text.trim().length
  if (n <= 22) return "xl"
  if (n <= 60) return "lg"
  return "md"
}

const sizeClass = {
  xl: "text-[44px] leading-[52px]",
  lg: "text-[32px] leading-[38px]",
  md: "text-[26px] leading-[32px]",
} as const

// A badge laid over the top of the frame takes about a line's worth of room
const clampClass = {
  xl: ["line-clamp-3", "line-clamp-2"],
  lg: ["line-clamp-4", "line-clamp-3"],
  md: ["line-clamp-5", "line-clamp-4"],
} as const

/**
 * A job with no photo: its words, big and bold, on a block of colour that
 * fills the frame a photo would.
 */
const COLOR_KEY = (id: string) => `bigwords:${id}`

/** The colour a card showed (the feed may move it off the post's own), so the job's page matches */
export function rememberBigWordsColor(id: string, name: BigWordsColorName | undefined) {
  if (!name) return
  try {
    sessionStorage.setItem(COLOR_KEY(id), name)
  } catch {}
}

export function rememberedBigWordsColor(id: string): BigWordsColorName | undefined {
  try {
    const v = sessionStorage.getItem(COLOR_KEY(id))
    return BIG_WORDS_PALETTE.some((c) => c.name === v) ? (v as BigWordsColorName) : undefined
  } catch {
    return undefined
  }
}

export function BigWordsPanel({
  id,
  color: colorName,
  text,
  inset = false,
  full = false,
  className,
}: {
  id: string
  /** Overrides the post's own colour (the feed's pick, so neighbours differ) */
  color?: BigWordsColorName
  text: string
  /** Leave room at the top for a badge laid over the frame */
  inset?: boolean
  /** The job's own page: every word, and the frame grows if they need more room */
  full?: boolean
  className?: string
}) {
  const color = BIG_WORDS_PALETTE.find((c) => c.name === colorName) ?? bigWordsColor(id)
  const size = bigWordsSize(text)
  return (
    <div
      data-testid="big-words-panel"
      data-color={color.name}
      style={{ "--bw-light": color.light, "--bw-dark": color.dark } as CSSProperties}
      className={cn(
        full ? "aspect-golden w-full p-5 text-white" : "h-full w-full overflow-hidden p-5 text-white",
        inset && "pt-11",
        "bg-[var(--bw-light)] dark:bg-[var(--bw-dark)]",
        className,
      )}
    >
      <p
        className={cn(
          "m-0 font-extrabold tracking-[-0.02em] [text-wrap:balance] [overflow-wrap:anywhere]",
          sizeClass[size],
          full ? "whitespace-pre-line" : clampClass[size][inset ? 1 : 0],
        )}
      >
        {renderTextWithLinks(text)}
      </p>
    </div>
  )
}
