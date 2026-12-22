/**
 * @vitest-environment jsdom
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { BottomSheet, BottomSheetContent, BottomSheetTitle } from '@/components/ui/bottom-sheet'

// jsdom has no PointerEvent; without it clientY/pointerType are dropped
if (typeof (window as any).PointerEvent === 'undefined') {
  class PointerEventPolyfill extends MouseEvent {
    pointerId: number
    pointerType: string
    constructor(type: string, init: any = {}) {
      super(type, init)
      this.pointerId = init.pointerId ?? 0
      this.pointerType = init.pointerType ?? 'mouse'
    }
  }
  ;(window as any).PointerEvent = PointerEventPolyfill
}

beforeEach(() => {
  // Phone width: drag-to-dismiss is on
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as any
})

function Sheet({ dismissible, onOpenChange }: { dismissible?: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <BottomSheet open onOpenChange={onOpenChange}>
      <BottomSheetContent
        dismissible={dismissible}
        onDismiss={() => onOpenChange(false)}
        aria-describedby={undefined}
        header={
          <div data-testid="header">
            <BottomSheetTitle>Title</BottomSheetTitle>
          </div>
        }
      >
        <div data-testid="body">
          <div data-testid="map" style={{ height: 200 }} />
        </div>
      </BottomSheetContent>
    </BottomSheet>
  )
}

function drag(el: Element, distance: number) {
  fireEvent.pointerDown(el, { clientY: 100, pointerType: 'touch', button: 0, pointerId: 1 })
  fireEvent.pointerMove(el, { clientY: 100 + distance, pointerType: 'touch', pointerId: 1 })
  fireEvent.pointerUp(el, { clientY: 100 + distance, pointerType: 'touch', pointerId: 1 })
}

describe('BottomSheet', () => {
  it('dismisses by default via the X, Escape and a drag on the header', () => {
    const onOpenChange = vi.fn()
    render(<Sheet onOpenChange={onOpenChange} />)

    drag(screen.getByTestId('header'), 150)
    expect(onOpenChange).toHaveBeenCalledWith(false)

    onOpenChange.mockClear()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)

    onOpenChange.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('dismisses by default on an outside tap', async () => {
    const onOpenChange = vi.fn()
    render(<Sheet onOpenChange={onOpenChange} />)
    // Radix registers its outside-pointer listener on the next tick
    await new Promise((r) => setTimeout(r, 0))
    fireEvent.pointerDown(document.body)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('ignores a short drag', () => {
    const onOpenChange = vi.fn()
    render(<Sheet onOpenChange={onOpenChange} />)
    drag(screen.getByTestId('header'), 30)
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('never drags from the body (e.g. panning a map inside it)', () => {
    const onOpenChange = vi.fn()
    render(<Sheet onOpenChange={onOpenChange} />)
    drag(screen.getByTestId('map'), 300)
    drag(screen.getByTestId('body'), 300)
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog').style.transform).toBe('')
  })

  it('dismissible={false} blocks the X, drag, Escape and outside tap', async () => {
    const onOpenChange = vi.fn()
    render(<Sheet dismissible={false} onOpenChange={onOpenChange} />)
    await new Promise((r) => setTimeout(r, 0))

    const close = screen.getByRole('button', { name: 'Close' })
    expect(close).toBeDisabled()
    fireEvent.click(close)

    drag(screen.getByTestId('header'), 300)
    expect(screen.getByRole('dialog').style.transform).toBe('')

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    fireEvent.pointerDown(document.body)

    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('becomes dismissible again when the flag flips back', () => {
    const onOpenChange = vi.fn()
    const { rerender } = render(<Sheet dismissible={false} onOpenChange={onOpenChange} />)
    rerender(<Sheet dismissible onOpenChange={onOpenChange} />)
    expect(screen.getByRole('button', { name: 'Close' })).not.toBeDisabled()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('rests on the on-screen keyboard and fits in what is still visible', async () => {
    const listeners: Record<string, () => void> = {}
    const vv = {
      height: 800,
      offsetTop: 0,
      addEventListener: (t: string, f: () => void) => { listeners[t] = f },
      removeEventListener: vi.fn(),
    }
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true })
    Object.defineProperty(document.documentElement, 'clientHeight', { value: 800, configurable: true })
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: any) => { cb(0); return 0 })

    render(<Sheet onOpenChange={() => {}} />)
    const content = screen.getByRole('dialog')
    expect(content.style.getPropertyValue('--sheet-kb')).toBe('')

    // Keyboard opens: 340 px of the screen is covered
    vv.height = 460
    listeners.resize()
    expect(content.style.getPropertyValue('--sheet-kb')).toBe('340px')
    expect(content.style.getPropertyValue('--sheet-vh')).toBe('460px')
    expect(content.className).toContain('bottom-[var(--sheet-kb,0px)]')

    // Keyboard closes
    vv.height = 800
    listeners.resize()
    expect(content.style.getPropertyValue('--sheet-kb')).toBe('')

    raf.mockRestore()
    delete (window as any).visualViewport
  })
})

describe('BottomSheet opening focus', () => {
  it('focuses the sheet, not the X, so no focus ring shows on open', async () => {
    render(<Sheet onOpenChange={() => {}} />)
    await new Promise((r) => setTimeout(r, 0))
    const dialog = screen.getByRole('dialog')
    expect(document.activeElement).toBe(dialog)
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Close' }))
  })

  it("leaves a sheet's own opening focus alone", async () => {
    function Own() {
      const ref = React.useRef<HTMLInputElement>(null)
      return (
        <BottomSheet open onOpenChange={() => {}}>
          <BottomSheetContent
            aria-describedby={undefined}
            header={<BottomSheetTitle>Title</BottomSheetTitle>}
            onOpenAutoFocus={(e) => {
              e.preventDefault()
              ref.current?.focus()
            }}
          >
            <input ref={ref} aria-label="code" />
          </BottomSheetContent>
        </BottomSheet>
      )
    }
    render(<Own />)
    await new Promise((r) => setTimeout(r, 0))
    expect(document.activeElement).toBe(screen.getByLabelText('code'))
  })
})
