import { cn } from "@/lib/utils"
import { renderTextWithLinks } from "@/lib/linkify"

/**
 * A job without a photo: its words, in the frame a photo would fill. The home
 * feed and the job's own page both use it, so the card is the same size in
 * each. The feed cuts a long one at five lines; the job's page passes `full`,
 * and the frame grows if the words need more room.
 */
export function JobTextPanel({ text, full = false, className }: { text: string; full?: boolean; className?: string }) {
  return (
    <div className={cn("w-full bg-gray-900 p-5", full ? "aspect-golden" : "h-full", className)}>
      {/* Breaks inside a word only when it can't fit on a line, like a long link */}
      <p
        className={cn(
          "text-base leading-relaxed text-white [overflow-wrap:anywhere]",
          full ? "whitespace-pre-line" : "line-clamp-5",
        )}
      >
        {renderTextWithLinks(text)}
      </p>
    </div>
  )
}
