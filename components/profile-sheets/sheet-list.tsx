"use client"

/**
 * Building blocks for the Family and Group sheets, styled like the profile
 * menu: one rounded block with hairline dividers between rows (no gaps or
 * per-row cards), and a segmented tab bar for the sheet's sections.
 */

import type { ReactNode } from "react"
import Image from "next/image"
import Link from "next/link"
import type { ListItemState } from "@/lib/use-animated-list"
import { Plus } from "lucide-react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { cn, formatSatsValue } from "@/lib/utils"

export const LIST_BLOCK_CLASS =
  // shrink-0: a direct child of a sheet's flex scroll area must not be squeezed
  // to fit (overflow-hidden would then clip it and nothing would scroll)
  "shrink-0 overflow-hidden rounded-2xl border border-gray-100 bg-white dark:border-gray-700/50 dark:bg-card"

const ROW_CLASS =
  "group flex w-full items-center gap-3.5 pl-4 text-left transition-colors duration-100 [-webkit-tap-highlight-color:transparent]"
const ROW_TAPPABLE = "active:bg-gray-100 dark:active:bg-white/[0.06] focus-visible:outline-none focus-visible:bg-gray-50 dark:focus-visible:bg-white/[0.04]"
const ROW_BODY_CLASS =
  "flex min-h-[64px] min-w-0 flex-1 items-center justify-between gap-3 self-stretch border-b border-gray-100 py-2.5 pr-4 group-last:border-b-0 dark:border-gray-800"

/** The rows' block. Children are ListRows (or anything using the same classes). */
export function ListBlock({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn(LIST_BLOCK_CLASS, className)}>{children}</div>
}

/**
 * A row: something on the left (avatar or icon), a title and subtitle, and
 * something on the right. With onClick or href it's tappable.
 */
export function ListRow({
  leading,
  title,
  meta,
  aside,
  subtitle,
  trailing,
  onClick,
  href,
  muted,
  anim,
}: {
  leading: ReactNode
  title: ReactNode
  /** Small and muted, right after the title (e.g. "2d ago") */
  meta?: ReactNode
  /** At the end of the title line (e.g. an amount), so the subtitle gets the full width */
  aside?: ReactNode
  subtitle?: ReactNode
  trailing?: ReactNode
  onClick?: () => void
  href?: string
  /** A dashed-looking row, e.g. a request waiting for approval */
  muted?: boolean
  /** From useAnimatedList: fades (and folds) in when added, out when removed */
  anim?: ListItemState
}) {
  const body = (
    <>
      <span className="shrink-0">{leading}</span>
      <span className={ROW_BODY_CLASS}>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className={cn("min-w-0 truncate text-base font-medium leading-tight", muted && "text-muted-foreground")}>{title}</span>
            {meta && <span className="shrink-0 whitespace-nowrap text-phi-sm text-muted-foreground">{meta}</span>}
            {aside && <span className="ml-auto shrink-0 pl-2">{aside}</span>}
          </span>
          {subtitle && <span className="mt-1 block truncate text-phi-sm text-muted-foreground">{subtitle}</span>}
        </span>
        {trailing}
      </span>
    </>
  )
  // Fading rows fold their height too, so the rows below glide into place
  const animClass =
    anim &&
    cn(
      "overflow-hidden transition-[opacity,max-height] duration-300 ease-out motion-reduce:transition-none",
      anim === "idle" ? "max-h-40 opacity-100" : "max-h-0 opacity-0",
      anim === "leave" && "pointer-events-none",
    )
  if (href) {
    return (
      <Link href={href} className={cn(ROW_CLASS, ROW_TAPPABLE, animClass)} aria-hidden={anim === "leave" || undefined}>
        {body}
      </Link>
    )
  }
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={cn(ROW_CLASS, ROW_TAPPABLE, animClass)}
        aria-hidden={anim === "leave" || undefined}
        tabIndex={anim === "leave" ? -1 : undefined}
      >
        {body}
      </button>
    )
  }
  return (
    <div className={cn(ROW_CLASS, animClass)} aria-hidden={anim === "leave" || undefined}>
      {body}
    </div>
  )
}

export function PersonAvatar({ name, url }: { name: string | null; url: string | null }) {
  return (
    <Avatar className="h-10 w-10">
      <AvatarImage src={url || undefined} alt="" />
      <AvatarFallback>{((name || "").trim().charAt(0) || "?").toUpperCase()}</AvatarFallback>
    </Avatar>
  )
}

export function BalanceSats({ value }: { value: number }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-sm font-semibold">
      <Image src="/images/bitcoin-logo.png" alt="" width={14} height={14} className="h-3.5 w-3.5 object-contain" />
      {formatSatsValue(value)}
    </span>
  )
}

/** A section's title, with + Add on the right when there's something to add */
export function SectionTitle({ title, onAdd, addLabel }: { title: string; onAdd?: () => void; addLabel?: string }) {
  return (
    <div className="flex min-h-9 items-center justify-between">
      <h3 className="text-lg font-semibold">{title}</h3>
      {onAdd && (
        <button
          type="button"
          onClick={onAdd}
          aria-label={addLabel}
          className="flex h-9 items-center gap-1 rounded-full bg-muted px-3 text-sm font-medium transition-colors hover:bg-muted/70"
        >
          <Plus className="h-4 w-4" />
          Add
        </button>
      )}
    </div>
  )
}

/** Segmented tabs for a sheet's sections */
export function SheetTabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: { id: T; label: string }[]
  value: T
  onChange: (tab: T) => void
  label: string
}) {
  return (
    <div role="tablist" aria-label={label} className="flex rounded-full bg-muted p-1">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cn(
            "h-9 flex-1 rounded-full text-sm font-medium transition-colors",
            value === t.id ? "bg-background text-foreground shadow-sm" : "text-muted-foreground",
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  )
}

/** A settings row: an icon tile, a label and an optional detail on the right */
export function ActionRow({
  icon,
  label,
  onClick,
  destructive,
  detail,
}: {
  icon: ReactNode
  label: string
  onClick: () => void
  destructive?: boolean
  detail?: string
}) {
  return (
    <button type="button" onClick={onClick} className={cn(ROW_CLASS, ROW_TAPPABLE)}>
      <span
        className={cn(
          "flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]",
          destructive ? "bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400" : "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-200",
        )}
      >
        {icon}
      </span>
      <span className="flex min-h-[56px] flex-1 items-center justify-between gap-3 self-stretch border-b border-gray-100 pr-4 group-last:border-b-0 dark:border-gray-800">
        <span className={cn("text-base font-medium", destructive && "text-red-600 dark:text-red-400")}>{label}</span>
        {detail && <span className="font-mono text-sm font-semibold text-muted-foreground">{detail}</span>}
      </span>
    </button>
  )
}
