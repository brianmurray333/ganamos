import { cn } from "@/lib/utils"

/**
 * Calm waiting state: a green circle that swells and fades once every 10 s
 * (the pace of 6 slow breaths a minute) and a status line that glimmers green
 * on the same beat. Both stop under prefers-reduced-motion.
 */
export function BreathingLoader({
  message = "Loading",
  size = "md",
  className,
}: {
  message?: string
  size?: "sm" | "md"
  className?: string
}) {
  const dot = size === "sm" ? "h-phi-5 w-phi-5" : "h-phi-6 w-phi-6"
  return (
    <div role="status" aria-live="polite" className={cn("flex flex-col items-center gap-phi-3", className)}>
      <span
        aria-hidden="true"
        className={cn(
          dot,
          "rounded-full motion-safe:animate-breathe ring-2 ring-primary/30",
          "bg-[radial-gradient(circle,hsl(var(--primary))_0_34%,hsl(var(--primary)/0.45)_35%_55%,hsl(var(--primary)/0)_72%)]"
        )}
      />
      <span
        className={cn(
          "text-phi-sm font-semibold text-muted-foreground",
          "motion-safe:bg-[linear-gradient(90deg,hsl(var(--muted-foreground))_0%,hsl(var(--muted-foreground))_35%,hsl(var(--primary))_50%,hsl(var(--muted-foreground))_65%,hsl(var(--muted-foreground))_100%)]",
          "motion-safe:bg-[length:300%_100%] motion-safe:bg-clip-text motion-safe:text-transparent motion-safe:animate-glimmer"
        )}
      >
        {message}
      </span>
    </div>
  )
}
