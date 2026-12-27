"use client"

/**
 * iOS-style bottom sheet on Radix Dialog (focus trap, Escape, outside tap,
 * screen-reader semantics come from Dialog). Edge to edge, anchored to the
 * bottom of the screen, rounded top corners, grab handle, slides up; drag the
 * handle/header down to dismiss. Pads for the home indicator.
 * On desktop (lg, where the desktop header shows) it becomes a full-height
 * drawer that slides in from the right.
 *
 * The on-screen keyboard: iOS (Safari and the home-screen PWA) doesn't shrink
 * the layout viewport when the keyboard opens, so a sheet pinned to bottom: 0
 * sits behind the keyboard, and when its content grows (search results) it
 * grows up past the top of the visible area. The sheet follows the visual
 * viewport instead: its bottom sits on top of the keyboard and its max height
 * is a share of what's still visible.
 *
 * The sheet moving up doesn't move a focused field with it: iOS decided the
 * field was visible at focus time, before the keyboard animated in, so a
 * field low in the sheet ended up under the keyboard's accessory bar. When a
 * text field gains focus, once the keyboard has settled (the visual viewport
 * stops resizing, or ~350ms if it never fires) the field is centered in its
 * scroll container inside the sheet (only that container scrolls, never the
 * page). It's redone if the keyboard changes height while the field still
 * has focus. If part of the scroll body is still behind the keyboard, it gets
 * that much bottom padding so it can scroll far enough (see revealField).
 *
 * Only the handle/header area starts a drag; the scrolling body (and anything
 * in it, e.g. a map) never moves the sheet. Pass `dismissible={false}` to
 * block every dismiss path (X, drag, Escape, outside tap) while something
 * must not be interrupted, such as a payment in flight.
 */

import * as React from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { X } from "lucide-react"
import { cn } from "@/lib/utils"

export const BottomSheet = DialogPrimitive.Root
export const BottomSheetTrigger = DialogPrimitive.Trigger
export const BottomSheetTitle = DialogPrimitive.Title
export const BottomSheetDescription = DialogPrimitive.Description

const DISMISS_DISTANCE = 90 // px dragged down to close
const KEYBOARD_SETTLE_MS = 350 // iOS keyboard slide-in is ~250-300ms

/** Inputs that bring up the on-screen keyboard */
export function isTextEntry(el: EventTarget | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false
  if (el.isContentEditable || el instanceof HTMLTextAreaElement) return true
  if (!(el instanceof HTMLInputElement)) return false
  return !["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"].includes(el.type)
}

const PAD_ATTR = "data-sheet-kb-pad" // the scroll body's own inline padding-bottom, while we add to it
const BASE_ATTR = "data-sheet-kb-base" // its computed padding-bottom before that

/**
 * Centers `field` in the visible part of its scroll container inside
 * `boundary`, like scrollIntoView({ block: "center" }) but without ever
 * scrolling the page. "Visible" stops at the top of the keyboard (the visual
 * viewport): normally the sheet already rests on the keyboard, but if part of
 * the container is still behind it, the container gets that much extra
 * bottom padding so it can scroll far enough (undone by restoreKeyboardPadding).
 */
export function revealField(field: HTMLElement, boundary: HTMLElement, behavior: ScrollBehavior = "smooth") {
  let scroller: HTMLElement | null = field.parentElement
  while (scroller && scroller !== boundary) {
    const { overflowY } = getComputedStyle(scroller)
    if (overflowY === "auto" || overflowY === "scroll") break
    scroller = scroller.parentElement
  }
  if (!scroller || scroller === boundary) return
  const vv = window.visualViewport
  const visibleBottom = vv ? vv.offsetTop + vv.height : window.innerHeight
  const box = scroller.getBoundingClientRect()
  const covered = Math.max(0, Math.round(box.bottom - visibleBottom))
  if (covered > 0) {
    if (!scroller.hasAttribute(PAD_ATTR)) {
      scroller.setAttribute(PAD_ATTR, scroller.style.paddingBottom)
      scroller.setAttribute(BASE_ATTR, getComputedStyle(scroller).paddingBottom || "0px")
    }
    scroller.style.paddingBottom = `calc(${scroller.getAttribute(BASE_ATTR) || "0px"} + ${covered}px)`
  }
  const viewTop = Math.max(box.top, vv ? vv.offsetTop : 0)
  const viewBottom = Math.min(box.bottom, visibleBottom)
  const rect = field.getBoundingClientRect()
  const delta = rect.top + rect.height / 2 - (viewTop + viewBottom) / 2
  if (Math.abs(delta) < 4) return
  scroller.scrollTo({ top: scroller.scrollTop + delta, behavior })
}

/** Puts back the scroll bodies' own bottom padding once the keyboard is gone */
export function restoreKeyboardPadding(boundary: HTMLElement) {
  boundary.querySelectorAll<HTMLElement>(`[${PAD_ATTR}]`).forEach((el) => {
    el.style.paddingBottom = el.getAttribute(PAD_ATTR) || ""
    el.removeAttribute(PAD_ATTR)
    el.removeAttribute(BASE_ATTR)
  })
}

type ContentProps = React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  /** Fixed area above the scrolling body (title etc.); also the drag area */
  header?: React.ReactNode
  onDismiss?: () => void
  /**
   * false blocks the X, drag-to-dismiss, Escape and outside tap; the handle
   * and X are dimmed. Default true.
   */
  dismissible?: boolean
}

export const BottomSheetContent = React.forwardRef<React.ElementRef<typeof DialogPrimitive.Content>, ContentProps>(
  (
    {
      className,
      children,
      header,
      onDismiss,
      dismissible = true,
      style,
      onEscapeKeyDown,
      onPointerDownOutside,
      onInteractOutside,
      onOpenAutoFocus,
      ...props
    },
    ref
  ) => {
    const [dragY, setDragY] = React.useState(0)
    const start = React.useRef<number | null>(null)
    const innerRef = React.useRef<React.ElementRef<typeof DialogPrimitive.Content> | null>(null)
    const scheduleRef = React.useRef<() => void>(() => {})
    const setRefs = React.useCallback(
      (node: React.ElementRef<typeof DialogPrimitive.Content> | null) => {
        innerRef.current = node
        if (node) scheduleRef.current()
        if (typeof ref === "function") ref(node)
        else if (ref) ref.current = node
      },
      [ref]
    )

    // Keep the sheet inside the visible area while the keyboard is open
    React.useEffect(() => {
      const vv = window.visualViewport
      if (!vv) return
      let raf = 0
      const update = () => {
        raf = 0
        const el = innerRef.current
        if (!el) return
        const layoutH = document.documentElement.clientHeight
        const kb = Math.max(0, Math.round(layoutH - vv.height - vv.offsetTop))
        if (kb > 40) {
          el.style.setProperty("--sheet-kb", `${kb}px`)
          el.style.setProperty("--sheet-vh", `${Math.round(vv.height)}px`)
          el.style.setProperty("--sheet-pb", "0px")
        } else {
          el.style.removeProperty("--sheet-kb")
          el.style.removeProperty("--sheet-vh")
          el.style.removeProperty("--sheet-pb")
        }
      }
      const schedule = () => {
        if (!raf) raf = requestAnimationFrame(update)
      }
      scheduleRef.current = schedule
      update()
      vv.addEventListener("resize", schedule)
      vv.addEventListener("scroll", schedule)
      return () => {
        scheduleRef.current = () => {}
        vv.removeEventListener("resize", schedule)
        vv.removeEventListener("scroll", schedule)
        if (raf) cancelAnimationFrame(raf)
      }
    }, [])

    // Keep a focused text field visible above the keyboard (see the top)
    React.useEffect(() => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const reveal = () => {
        clearTimeout(timer)
        // Wait until the keyboard (and the sheet riding on it) stops moving
        timer = setTimeout(() => {
          const el = innerRef.current
          const field = document.activeElement
          if (!el || !isTextEntry(field) || !el.contains(field)) return
          revealField(field, el)
        }, KEYBOARD_SETTLE_MS)
      }
      const onFocusIn = (e: FocusEvent) => {
        if (isTextEntry(e.target) && innerRef.current?.contains(e.target as Node)) reveal()
      }
      const onFocusOut = (e: FocusEvent) => {
        const el = innerRef.current
        if (!el || (isTextEntry(e.relatedTarget) && el.contains(e.relatedTarget as Node))) return
        clearTimeout(timer)
        restoreKeyboardPadding(el)
      }
      const onResize = () => {
        if (isTextEntry(document.activeElement) && innerRef.current?.contains(document.activeElement)) reveal()
      }
      document.addEventListener("focusin", onFocusIn)
      document.addEventListener("focusout", onFocusOut)
      window.visualViewport?.addEventListener("resize", onResize)
      return () => {
        clearTimeout(timer)
        document.removeEventListener("focusin", onFocusIn)
        document.removeEventListener("focusout", onFocusOut)
        window.visualViewport?.removeEventListener("resize", onResize)
      }
    }, [])

    const onPointerDown = (e: React.PointerEvent) => {
      if (!dismissible) return
      if (e.pointerType === "mouse" && e.button !== 0) return
      // Drag-to-dismiss is a bottom-sheet gesture; not for the desktop drawer
      if (window.matchMedia("(min-width: 1024px)").matches) return
      start.current = e.clientY
      ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
    }
    const onPointerMove = (e: React.PointerEvent) => {
      if (start.current === null) return
      setDragY(Math.max(0, e.clientY - start.current))
    }
    const onPointerEnd = () => {
      if (start.current === null) return
      start.current = null
      if (dragY > DISMISS_DISTANCE && dismissible) onDismiss?.()
      setDragY(0)
    }

    return (
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          ref={setRefs}
          className={cn(
            // Phone: bottom sheet, resting on the keyboard when it's open
            "fixed inset-x-0 bottom-[var(--sheet-kb,0px)] z-50 mx-auto flex max-h-[calc(var(--sheet-vh,100dvh)*0.88)] w-full flex-col rounded-t-[20px] border-t bg-background shadow-2xl outline-none sm:max-w-md sm:border-x",
            "pb-[var(--sheet-pb,env(safe-area-inset-bottom))]",
            "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:slide-in-from-bottom data-[state=closed]:slide-out-to-bottom data-[state=open]:duration-300 data-[state=closed]:duration-200 ease-out",
            // Desktop: right-hand drawer
            "lg:inset-y-0 lg:bottom-0 lg:left-auto lg:right-0 lg:mx-0 lg:h-[100dvh] lg:max-h-none lg:w-[420px] lg:max-w-[420px] lg:rounded-none lg:border-y-0 lg:border-l lg:border-r-0 lg:pb-0",
            "lg:data-[state=open]:slide-in-from-bottom-0 lg:data-[state=open]:slide-in-from-right lg:data-[state=closed]:slide-out-to-bottom-0 lg:data-[state=closed]:slide-out-to-right",
            className
          )}
          style={{
            ...style,
            transform: dragY ? `translateY(${dragY}px)` : style?.transform,
            transition: start.current === null ? "transform 200ms ease-out" : "none",
          }}
          {...props}
          onOpenAutoFocus={(e) => {
            onOpenAutoFocus?.(e)
            if (e.defaultPrevented) return
            // Radix focuses the first button, the X, and a page opened from a
            // link or the camera (no tap yet) draws it with the focus ring.
            // Focus the sheet itself instead: the focus trap stays.
            e.preventDefault()
            innerRef.current?.focus({ preventScroll: true })
          }}
          onEscapeKeyDown={(e) => {
            onEscapeKeyDown?.(e)
            if (!dismissible) e.preventDefault()
          }}
          onPointerDownOutside={(e) => {
            onPointerDownOutside?.(e)
            if (!dismissible) e.preventDefault()
          }}
          onInteractOutside={(e) => {
            onInteractOutside?.(e)
            if (!dismissible) e.preventDefault()
          }}
        >
          {/* While the keyboard is open the sheet rests on it, and the gap
              behind the keyboard and iOS's see-through bar above it showed
              the page underneath (e.g. the profile's "Log out"). This fills
              it with the sheet's background. */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-full h-[var(--sheet-kb,0px)] bg-background lg:hidden"
          />
          <div
            className="shrink-0 touch-none select-none"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd}
            onPointerCancel={onPointerEnd}
          >
            <div className="flex justify-center pb-1 pt-2 lg:hidden" aria-hidden="true" data-sheet-handle="">
              <div className={cn("h-1.5 w-10 rounded-full bg-muted-foreground/30", !dismissible && "opacity-40")} />
            </div>
            {header}
          </div>
          {children}
          <DialogPrimitive.Close
            disabled={!dismissible}
            className="absolute right-3 top-3 flex h-11 w-11 items-center justify-center rounded-full opacity-70 transition-opacity hover:bg-accent hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30"
          >
            <X className="h-5 w-5" />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    )
  }
)
BottomSheetContent.displayName = "BottomSheetContent"
