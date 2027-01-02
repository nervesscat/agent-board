import * as React from 'react'
import type { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip'
import { flushSync } from 'react-dom'
import { cn } from 'cn'
import { followsPointer, holdSide, openAt, pointerAnchor, type Side } from './tooltipPlacement'

/** A bubble's height before its popup is measured: one line of text with its padding. */
const BUBBLE_ESTIMATE = 28

function TooltipProvider({ delay = 0, ...props }: TooltipPrimitive.Provider.Props) {
  return <TooltipPrimitive.Provider data-slot="tooltip-provider" delay={delay} {...props} />
}

/** How far the page may settle under an open tooltip without closing it, in px. */
const SETTLED_PX = 8

/**
 * Whether something is being dragged. The browser sends no pointer events meanwhile, so an element the pointer
 * entered just before is never left: its bubble would open in the middle of the drag and stay until the drop.
 * The first pointer event says that the drag is over, also where the dragged element is gone by then.
 */
let dragging = false
if (typeof window !== 'undefined') {
  const options = { capture: true, passive: true }
  window.addEventListener('dragstart', () => (dragging = true), options)
  for (const over of ['dragend', 'pointermove', 'pointerdown'])
    window.addEventListener(over, () => (dragging = false), options)
}

/**
 * A tooltip that closes as soon as anything scrolls while it is open (a board column, a list, the
 * page), the way a native title does: its trigger has moved from under it, and the bubble would float
 * where the trigger was. The next hover or focus opens it again. `onScrollClose` tells the caller that
 * it was a scroll that closed it, for a tooltip that must come back while the pointer rests.
 */
function Tooltip({
  actionsRef,
  onOpenChange,
  onScrollClose,
  ...props
}: TooltipPrimitive.Root.Props & { onScrollClose?: () => void }) {
  const ownActions = React.useRef<TooltipPrimitive.Root.Actions | null>(null)
  const actions = actionsRef ?? ownActions
  const [opened, setOpen] = React.useState(false)
  // Held open from outside, it opens without a change event: that counts too.
  const open = props.open ?? opened
  const scrollClose = React.useRef(onScrollClose)
  scrollClose.current = onScrollClose
  React.useEffect(() => {
    if (!open) return
    // The page as it is once the tooltip is open, a focus's own scroll done. A page that settles by a few pixels
    // after it (a card or a bar above that has loaded) leaves the trigger under its bubble.
    const at = { x: window.scrollX, y: window.scrollY }
    const close = (event: Event) => {
      const moved = Math.max(Math.abs(window.scrollX - at.x), Math.abs(window.scrollY - at.y))
      if (event.target === document && moved < SETTLED_PX) return
      actions.current?.close()
      scrollClose.current?.()
    }
    // From the next frame on: focus scrolls its element into view, and that scroll, which comes as the
    // tooltip opens, is not one to close it for. In the capture phase, a scroll of any element reaches
    // the window, not only the page's own.
    const frame = requestAnimationFrame(() =>
      window.addEventListener('scroll', close, { capture: true, passive: true }),
    )
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', close, { capture: true })
    }
  }, [open, actions])
  return (
    <TooltipPrimitive.Root
      data-slot="tooltip"
      actionsRef={actions}
      onOpenChange={(next, details) => {
        setOpen(next)
        onOpenChange?.(next, details)
      }}
      {...props}
    />
  )
}

function TooltipTrigger({ ...props }: TooltipPrimitive.Trigger.Props) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

function TooltipContent({
  className,
  side = 'top',
  sideOffset = 4,
  align = 'center',
  alignOffset = 0,
  arrow = true,
  anchor,
  passThrough = false,
  popupRef,
  children,
  ...props
}: TooltipPrimitive.Popup.Props &
  Pick<TooltipPrimitive.Positioner.Props, 'align' | 'alignOffset' | 'side' | 'sideOffset'> & {
    /** The little pointer toward the anchor: off where the anchor is the mouse pointer itself. */
    arrow?: boolean
    /** What the bubble sits against: its element by default, or a point given as a virtual element. */
    anchor?: TooltipPrimitive.Positioner.Props['anchor']
    /** The pointer goes through the bubble, so it never takes the hover from the trigger under it. */
    passThrough?: boolean
    /** The popup's element, when it mounts (a callback, so the caller measures it as it is drawn). */
    popupRef?: React.Ref<HTMLDivElement>
  }) {
  return (
    <TooltipPrimitive.Portal>
      {/* Fixed, so an open tooltip near an edge never makes the page longer or scroll it. */}
      <TooltipPrimitive.Positioner
        positionMethod="fixed"
        anchor={anchor}
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className={cn('isolate z-50', passThrough && 'pointer-events-none')}
      >
        <TooltipPrimitive.Popup
          ref={popupRef}
          data-slot="tooltip-content"
          className={cn(
            'z-50 inline-flex w-fit max-w-xs origin-(--transform-origin) motion-tooltip items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs text-background has-data-[slot=kbd]:pr-1.5 data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95',
            // On the bubble's own colour, where the page's line under a link and its focus mark are not seen.
            '[&_a]:decoration-current [&_a]:outline-current [&_a:hover]:decoration-current',
            passThrough && 'pointer-events-none',
            className,
          )}
          {...props}
        >
          {children}
          {arrow && (
            <TooltipPrimitive.Arrow className="z-50 size-2.5 translate-y-[calc(-50%-2px)] rotate-45 rounded-[2px] bg-foreground fill-foreground data-[side=bottom]:top-1 data-[side=inline-end]:top-1/2! data-[side=inline-end]:-left-1 data-[side=inline-end]:-translate-y-1/2 data-[side=inline-start]:top-1/2! data-[side=inline-start]:-right-1 data-[side=inline-start]:-translate-y-1/2 data-[side=left]:top-1/2! data-[side=left]:-right-1 data-[side=left]:-translate-y-1/2 data-[side=right]:top-1/2! data-[side=right]:-left-1 data-[side=right]:-translate-y-1/2 data-[side=top]:-bottom-2.5" />
          )}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  )
}

/**
 * Where a bubble sits against the pointer: above it and centred on it, clear of the cursor. Its side is
 * overridden to below once base-ui has flipped it there, and it stays below for the rest of the hover, so
 * it does not swing back above the pointer as the pointer moves down.
 */
const POINTER_PLACEMENT = {
  side: 'top',
  align: 'center',
  sideOffset: 16,
  arrow: false,
} as const

type Point = { x: number; y: number }

/** How long a finger rests on a button before its tooltip shows, as long as the browser's own long press. */
const LONG_PRESS_MS = 500
/**
 * How long a bubble that can be used waits for a pointer that left its element. Without it only a quick, straight move
 * arrives: base-ui closes the bubble as soon as the pointer slows down on its way or strays from it.
 */
const REACH_MS = 400
/** How far the finger may slip meanwhile: further, it scrolls or drags. */
const PRESS_SLOP_PX = 10
/** How long the tooltip stays once the finger is gone. */
const AFTER_PRESS_MS = 1500

/** What a finger presses for what it does. Anything else with a tooltip is a mark: a state's icon, a time, a name. */
const CONTROL =
  'a[href], button, input, textarea, select, summary, label, [contenteditable="true"], [role="button"], [role="link"], [role="tab"], [role="option"], [role="menuitem"], [role="switch"], [role="checkbox"], [role="radio"], [role="combobox"]'

type Press = { x: number; y: number; timer: number; shown: boolean; mark: boolean }

/**
 * A finger on something with a tooltip: a touch screen has no hover, and an icon alone has no other name a person can
 * see. Resting on a button shows it, and that press is not one on the button: the click it may end in is swallowed. On
 * a link a long press is the browser's. A mark, which does nothing by itself, shows it on a tap, until the next one.
 */
function useFinger(on: boolean, show: (shown: boolean) => void) {
  const press = React.useRef<Press | null>(null)
  const hide = React.useRef(0)
  // Stops listening for the tap elsewhere that closes a mark's tooltip.
  const away = React.useRef<(() => void) | null>(null)
  const release = React.useCallback(() => {
    window.clearTimeout(press.current?.timer)
    window.clearTimeout(hide.current)
    away.current?.()
    away.current = null
    press.current = null
  }, [])
  // The tooltip is closed: nothing is left of the press that showed it. A press that has only begun stays: as a
  // finger comes down again, base-ui closes the tooltip of the press before.
  const closed = React.useCallback(() => {
    if (press.current?.shown) release()
  }, [release])
  React.useEffect(() => release, [release])
  const end = () => {
    const p = press.current
    if (!p) return
    window.clearTimeout(p.timer)
    if (!p.shown) press.current = null
    else if (!p.mark)
      hide.current = window.setTimeout(() => {
        press.current = null
        show(false)
      }, AFTER_PRESS_MS)
  }
  return {
    /** Whether the tooltip is a finger's: the finger going away is not a pointer that left. */
    holds: () => press.current?.shown === true,
    closed,
    handlers: {
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        const again = press.current?.mark && press.current.shown
        release()
        if (!on || e.pointerType !== 'touch') return
        // A second tap on a mark closes it.
        if (again) return show(false)
        // A button that is off has its tooltip on a span around it.
        const button = e.currentTarget.matches('button, span:has(> button)')
        // On a mark the nearest answers, as it does to a mouse: a control in it, or another tooltip.
        const touched = e.target as Element
        if (!button && (touched.closest(CONTROL) || touched.closest('[data-tip]') !== e.currentTarget)) return
        const p = { x: e.clientX, y: e.clientY, timer: 0, shown: false, mark: !button }
        if (button)
          p.timer = window.setTimeout(() => {
            p.shown = true
            show(true)
          }, LONG_PRESS_MS)
        press.current = p
      },
      onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
        const p = press.current
        if (!p?.mark || p.shown) return end()
        const trigger = e.currentTarget
        const close = (event: PointerEvent) => {
          const at = event.target instanceof Element ? event.target : null
          if (trigger.contains(at) || at?.closest('[data-slot="tooltip-content"]')) return
          release()
          show(false)
        }
        document.addEventListener('pointerdown', close, true)
        away.current = () => document.removeEventListener('pointerdown', close, true)
        p.shown = true
        show(true)
      },
      onPointerCancel: end,
      onContextMenu: (e: React.MouseEvent) => {
        if (press.current && !press.current.mark) e.preventDefault()
      },
      onClickCapture: (e: React.MouseEvent) => {
        if (!press.current?.shown || press.current.mark) return
        e.preventDefault()
        e.stopPropagation()
      },
    },
    moved: (e: React.PointerEvent) => {
      const p = press.current
      if (p && !p.shown && Math.hypot(e.clientX - p.x, e.clientY - p.y) > PRESS_SLOP_PX) end()
    },
  }
}

/** A zero-size box at a point on the screen, for a bubble to be placed against. */
function atPoint(p: Point) {
  const rect = { x: p.x, y: p.y, left: p.x, right: p.x, top: p.y, bottom: p.y, width: 0, height: 0 }
  return { getBoundingClientRect: () => rect as DOMRect }
}

/**
 * The app's tooltip on one element, where a `title` would go: it shows `content` on hover, on
 * keyboard focus, while a finger rests on a button, and on a tap on what is no control (`useFinger`). The element stays
 * what it is (a span stays a span, a link a link, a button is not wrapped in another): it becomes the trigger through
 * `render`, so it must take a ref and spread the props it is given. With no `content` the tooltip is off and nothing shows. Like a native title it
 * closes as the pointer leaves the element, and never catches the pointer itself, unless it is `interactive`. Line breaks in the
 * text are kept, and a long path or URL wraps inside the bubble. `open` and `onOpenChange` hold it open
 * from outside, for a surface that opens it on a tap.
 *
 * On a wide element (`WIDE_TRIGGER_PX` or more) a hover by mouse or pen opens the bubble at the pointer
 * instead of at the element's edge: above the pointer, following it along the element, so a wide card's
 * tooltip is never far from where the pointer is. Keyboard focus has no pointer and opens it at the
 * element. The bubble flips and shifts to stay in the window.
 */
function Tip({
  content,
  children,
  open,
  onOpenChange,
  keepOnClick = false,
  hoverOnly = false,
  interactive = false,
  side,
}: {
  content: React.ReactNode
  children: React.ReactElement
  /** Held by the caller when it opens the tip itself (a touch tap); uncontrolled otherwise. */
  open?: boolean
  onOpenChange?: (open: boolean, details: { reason: string }) => void
  /** A click (the one a tap sends) leaves the tip open: the caller opened it, so the click does not dismiss it. */
  keepOnClick?: boolean
  /**
   * Only a pointer opens the tip: keyboard focus does not. For a control whose Escape must reach its
   * dialog (a close button), where a focus-opened tip would take the first Escape.
   */
  hoverOnly?: boolean
  /**
   * Content that can be hovered and used (links): the bubble stays open while the pointer is over it or on its way
   * there, and Tab goes from the element into it.
   */
  interactive?: boolean
  /** Which side of its element the bubble opens on, for one whose top must stay in view. Above it when left out. */
  side?: Side
}) {
  const off = content === undefined || content === null || content === false || content === ''
  // The trigger takes the element's own id if it has one: base-ui tells its triggers apart by it.
  const { id } = children.props as { id?: string }
  const tipId = React.useId()
  // Held here, always, so a bubble that sits at the pointer can open again by itself after a scroll.
  const [shown, setShown] = React.useState(false)
  const [scrolledAway, setScrolledAway] = React.useState(false)
  // Where the bubble sits while it is anchored to the pointer. Null while it sits at its element. It is
  // kept when the bubble closes, so that its exit does not jump to the element.
  const [point, setPoint] = React.useState<Point | null>(null)
  const anchor = React.useMemo(() => (point ? atPoint(point) : undefined), [point])
  // The hover in progress: its pointer type, its trigger, and the y it started at.
  const hover = React.useRef<{ pointerType: string; trigger: HTMLElement; startY: number } | null>(null)
  // Where a mouse or pen pointer was last over the trigger.
  const pointer = React.useRef<Point | null>(null)
  // Whether the last hover opened the bubble at the pointer: then the pointer's moves carry it along.
  const following = React.useRef(false)
  const startY = React.useRef(0)
  // The side the bubble is held on. The requested side (state) and the anchor rule (ref) read the same value.
  const [held, setHeld] = React.useState<Side>('top')
  const heldRef = React.useRef<Side>('top')
  // The anchor y the bubble has reached: the ratchet it moves along, only ever away from the pointer.
  const reached = React.useRef(0)
  // The bubble's height: a one-line estimate until its popup is measured as it mounts.
  const height = React.useRef(BUBBLE_ESTIMATE)
  // Whether the popup has been measured for this hover (it is measured once, before it is painted).
  const measured = React.useRef(false)

  // The popup on screen, mounted or still fading out, by its element.
  const popup = React.useRef<HTMLDivElement | null>(null)

  // A tip whose open state the caller holds is opened by the caller.
  const press = useFinger(!off && open === undefined && !hoverOnly, (next) => {
    following.current = false
    setPoint(null)
    setShown(next)
  })
  const { closed } = press

  const inside = useTabInside(interactive && (open ?? shown), popup)

  // An open tip closes first on Escape: the surface it sits in (a popover, say) reads its open tips when it
  // handles the same key, and would stay open for it. Synchronous, so the tip is closed by then. A tip whose
  // open state the caller holds is left to the caller.
  React.useEffect(() => {
    if (open !== undefined || !shown) return
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      closed()
      flushSync(() => setShown(false))
    }
    window.addEventListener('keydown', onEscape, { capture: true })
    return () => window.removeEventListener('keydown', onEscape, { capture: true })
  }, [open, shown, closed])

  // Places the bubble for the pointer now: the side and anchor it fits with, from the hover's start and the
  // pointer's current place.
  const placeBubble = (start: number, at: Point, rect: DOMRect) => {
    const opened = openAt({
      start,
      pointerY: at.y,
      height: height.current,
      viewportHeight: window.innerHeight,
    })
    heldRef.current = opened.side
    setHeld(opened.side)
    reached.current = opened.anchorY
    const x = pointerAnchor({ rect, pointer: at, startY: start, below: opened.side === 'bottom' }).x
    setPoint({ x, y: opened.anchorY })
  }

  // Starts a hover from `start` (where the pointer entered, or where a scroll let it come back).
  const startHover = (start: number, at: Point, rect: DOMRect) => {
    following.current = true
    startY.current = start
    measured.current = false
    placeBubble(start, at, rect)
    // A popup already on screen (opened by focus, or still fading out after a quick leave) is not attached again.
    if (popup.current) watch(popup.current)
  }

  // A pointer move over the trigger. The held side stays while it fits at its anchor; when it stops fitting
  // the bubble takes the other side, anchored at the pointer, if that fits. Base-ui keeps the bubble inside
  // the window on the side it is placed on.
  const moveTo = (at: Point, rect: DOMRect) => {
    const next = holdSide({
      held: heldRef.current,
      reached: reached.current,
      pointerY: at.y,
      height: height.current,
      viewportHeight: window.innerHeight,
    })
    heldRef.current = next.held
    reached.current = next.reached
    setHeld(next.held)
    const moved = pointerAnchor({ rect, pointer: at, startY: next.reached, below: next.held === 'bottom' })
    setPoint((prev) => (prev && prev.x === moved.x && prev.y === moved.y ? prev : moved))
  }

  // The popup's size is watched while it is open: its height places the bubble of this hover, and a change
  // (its content grew while the pointer rested) is handled by the same rule as a pointer move. Each popup
  // owns its observer, made when it is watched and disconnected with that popup only.
  const latest = React.useRef({ place: placeBubble, move: moveTo })
  latest.current = { place: placeBubble, move: moveTo }
  const observers = React.useRef(new WeakMap<HTMLDivElement, ResizeObserver>())
  // The popup whose size drives this hover: the one watched last.
  const active = React.useRef<HTMLDivElement | null>(null)
  // Measures the popup for this hover (once) and watches its size from now on, replacing only its own observer.
  const watch = (el: HTMLDivElement) => {
    observers.current.get(el)?.disconnect()
    observers.current.delete(el)
    active.current = el
    if (!following.current) return
    if (!measured.current) {
      measured.current = true
      height.current = el.offsetHeight
      const h = hover.current
      const at = pointer.current
      if (h && at) latest.current.place(startY.current, at, h.trigger.getBoundingClientRect())
    }
    const observer = new ResizeObserver(() => {
      if (active.current !== el || el.offsetHeight === height.current) return
      height.current = el.offsetHeight
      const h = hover.current
      const at = pointer.current
      if (following.current && h && at) latest.current.move(at, h.trigger.getBoundingClientRect())
    })
    observer.observe(el)
    observers.current.set(el, observer)
  }
  // Attached as a popup mounts (measured before it is painted, so the first frame is on the right side), and
  // detached as it unmounts: React runs the cleanup of the popup it was returned for. Stable, so it is not
  // called again on each render.
  const popupRef = React.useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    popup.current = el
    watch(el)
    return () => {
      observers.current.get(el)?.disconnect()
      observers.current.delete(el)
      if (popup.current === el) popup.current = null
      if (active.current === el) active.current = null
    }
  }, [])
  // Disconnected on unmount.
  React.useEffect(
    () => () => {
      if (active.current) observers.current.get(active.current)?.disconnect()
    },
    [],
  )

  useReopenAfterScroll(scrolledAway, tipId, pointer, (at, trigger) => {
    startHover(at.y, at, trigger.getBoundingClientRect())
    setScrolledAway(false)
    setShown(true)
  })
  return (
    <Tooltip
      disabled={off}
      disableHoverablePopup={!interactive}
      trackCursorAxis="none"
      open={open ?? shown}
      onOpenChange={(next, details) => {
        // Refused here, the bubble stays shut: it is held by `shown`.
        if (next && dragging) return
        // Hover only: not on keyboard focus.
        if (next && hoverOnly && details.reason === 'trigger-focus') return
        // The finger that opened it is gone: the tooltip stays, a moment after a press, until the next tap after a tap.
        if (!next && press.holds() && ['trigger-hover', 'trigger-press'].includes(details.reason)) return
        if (next) {
          const h = hover.current
          const at = pointer.current
          const openedBy =
            details.reason === 'trigger-hover'
              ? 'hover'
              : details.reason === 'trigger-focus'
                ? 'focus'
                : 'other'
          const rect = h?.trigger.getBoundingClientRect()
          if (
            !interactive &&
            h &&
            at &&
            rect &&
            followsPointer({ width: rect.width, pointerType: h.pointerType, openedBy })
          ) {
            startHover(h.startY, at, rect)
          } else {
            following.current = false
            setPoint(null)
          }
          setScrolledAway(false)
        }
        if (!next) {
          closed()
          if (active.current) observers.current.get(active.current)?.disconnect()
          active.current = null
        }
        setShown(next)
        onOpenChange?.(next, details)
      }}
      onScrollClose={() => {
        if (following.current) setScrolledAway(true)
      }}
    >
      <TooltipTrigger
        id={id}
        data-tip={off ? undefined : ''}
        data-tip-id={tipId}
        data-tip-hover-only={hoverOnly && !off ? '' : undefined}
        closeOnClick={!keepOnClick}
        closeDelay={interactive ? REACH_MS : undefined}
        {...press.handlers}
        onKeyDown={inside.enter}
        onPointerEnter={(e) => {
          hover.current = { pointerType: e.pointerType, trigger: e.currentTarget, startY: e.clientY }
          pointer.current = e.pointerType === 'touch' ? null : { x: e.clientX, y: e.clientY }
          // The bubble is open from keyboard focus, and a pointer now enters the trigger: the hover takes it over,
          // anchored at the pointer, if the trigger is one a hover follows.
          if ((open ?? shown) && !following.current && e.pointerType !== 'touch') {
            const rect = e.currentTarget.getBoundingClientRect()
            if (
              !interactive &&
              followsPointer({ width: rect.width, pointerType: e.pointerType, openedBy: 'hover' })
            ) {
              startHover(e.clientY, { x: e.clientX, y: e.clientY }, rect)
            }
          }
        }}
        onPointerMove={(e) => {
          if (e.pointerType === 'touch') return press.moved(e)
          const at = { x: e.clientX, y: e.clientY }
          pointer.current = at
          if (interactive || !following.current) return
          moveTo(at, e.currentTarget.getBoundingClientRect())
        }}
        onPointerLeave={() => {
          hover.current = null
          pointer.current = null
        }}
        render={children}
      />
      {!off && (
        <TooltipContent
          className="whitespace-pre-line wrap-anywhere"
          anchor={anchor}
          popupRef={popupRef}
          onKeyDown={inside.leave}
          passThrough={!interactive && point !== null}
          side={side}
          {...(point !== null && { ...POINTER_PLACEMENT, side: held })}
        >
          {content}
        </TooltipContent>
      )}
    </Tooltip>
  )
}

/**
 * The keyboard's way into an open bubble with links and out of it. The bubble is drawn at the end of the page, far from
 * its element in the order of Tab: so Tab on the element goes to the bubble's first link, Tab after its last link goes
 * on behind the element, and Shift+Tab before its first goes back to the element. Escape closes it from inside, with
 * the focus back on the element.
 */
function useTabInside(on: boolean, popup: React.RefObject<HTMLDivElement | null>) {
  const from = React.useRef<HTMLElement | null>(null)
  // Before the handlers that close the bubble on the same key: closed first, it would take the focus with it, and the
  // focus coming back would open it again.
  React.useEffect(() => {
    if (!on) return
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && popup.current?.contains(document.activeElement))
        from.current?.focus({ preventScroll: true })
    }
    window.addEventListener('keydown', onEscape, { capture: true })
    return () => window.removeEventListener('keydown', onEscape, { capture: true })
  }, [on, popup])
  return {
    enter: (e: React.KeyboardEvent<HTMLElement>) => {
      if (!on || e.key !== 'Tab' || e.shiftKey || e.target !== e.currentTarget || !popup.current) return
      const first = tabbables(popup.current)[0]
      // An element with controls of its own keeps its order: they come before the bubble's.
      if (!first || tabbables(e.currentTarget).length > 0) return
      e.preventDefault()
      from.current = e.currentTarget
      first.focus({ preventScroll: true })
    },
    leave: (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.key !== 'Tab' || !from.current) return
      const stops = tabbables(e.currentTarget)
      if (document.activeElement !== (e.shiftKey ? stops[0] : stops.at(-1))) return
      // Going on, the browser itself takes the step from the element to what comes after it.
      if (e.shiftKey) e.preventDefault()
      from.current.focus({ preventScroll: true })
    },
  }
}

/** How long after the last scroll it counts as stopped. */
const SCROLL_STOPPED_MS = 120

/**
 * A scroll closed a pointer-anchored tip, and the pointer has not left the element: the browser sends
 * no new enter, so nothing would open it until the pointer left and came back. While `waiting`, it
 * opens again (`reopen`, with the pointer's place and the trigger) on the next pointer move over the
 * element, or once the scrolling has stopped, whichever comes first, at the pointer's place then; and
 * not at all when the scroll took the element from under the pointer, so no tip is left floating.
 */
function useReopenAfterScroll(
  waiting: boolean,
  tipId: string,
  pointer: React.RefObject<Point | null>,
  reopen: (at: Point, trigger: Element) => void,
) {
  const reopenRef = React.useRef(reopen)
  reopenRef.current = reopen
  React.useEffect(() => {
    if (!waiting) return
    let lastScroll = performance.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    // The trigger must still be under the pointer's place for the tip to open again.
    const settle = (at: Point | null) => {
      const el = at && document.elementFromPoint(at.x, at.y)
      const trigger = el?.closest(`[data-tip-id="${tipId}"]`)
      if (at && trigger) reopenRef.current(at, trigger)
    }
    const onScroll = () => {
      lastScroll = performance.now()
      clearTimeout(timer)
      timer = setTimeout(() => settle(pointer.current), SCROLL_STOPPED_MS)
    }
    // Mid-scroll the next scroll would close it again: the end of the scroll opens it.
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' && performance.now() - lastScroll >= SCROLL_STOPPED_MS)
        settle({ x: e.clientX, y: e.clientY })
    }
    const options = { capture: true, passive: true } as const
    window.addEventListener('scroll', onScroll, options)
    window.addEventListener('pointermove', onMove, options)
    // The scroll that closed it may be the last one: settle after it if no other comes.
    timer = setTimeout(() => settle(pointer.current), SCROLL_STOPPED_MS)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('scroll', onScroll, options)
      window.removeEventListener('pointermove', onMove, options)
    }
  }, [waiting, tipId, pointer])
}

// What the browser would stop at on Tab, before the checks on each element below.
const TABBABLE =
  'a[href], button, input, select, textarea, summary, audio[controls], video[controls], [contenteditable]:not([contenteditable="false"]), [tabindex]'

/** What Tab stops at inside an element, in order. */
const tabbables = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (c) =>
      Number(c.getAttribute('tabindex') ?? 0) >= 0 &&
      !c.matches(':disabled') &&
      !c.closest('[inert]') &&
      c.checkVisibility({ visibilityProperty: true }),
  )

type InitialFocus = DialogPrimitive.Popup.Props['initialFocus']
type OpenType = Parameters<Extract<InitialFocus, (...args: never[]) => unknown>>[0]

/**
 * Keeps a dialog or popover from opening onto a `Tip`. base-ui focuses the popup's first tabbable
 * control as it opens; opened from the keyboard that focus is focus-visible, so the control's tooltip
 * would open with it, unasked, and the first Escape would close only that tooltip, not the popup.
 * When that control is a `Tip` that opens on focus, focus goes to the popup itself, as base-ui does on
 * touch: not to a control further down, which could scroll the popup away from its top or raise a
 * phone's keyboard. A `hoverOnly` Tip does not open on focus, so its control keeps the focus as it
 * would without a tooltip. Tab from there reaches the first control. Returns the `ref` and
 * `initialFocus` to give the popup; an `initialFocus` of the caller's wins.
 */
function useFocusPastTips<T extends HTMLElement>(ref: React.Ref<T> | undefined, initialFocus?: InitialFocus) {
  const popup = React.useRef<T | null>(null)
  const setRef = React.useCallback(
    (el: T | null) => {
      popup.current = el
      if (typeof ref === 'function') ref(el)
      else if (ref) ref.current = el
    },
    [ref],
  )
  const pastTips = React.useCallback((openType: OpenType) => {
    const el = popup.current
    // base-ui's own choice on touch, kept: the popup itself (and nothing is focus-visible on touch).
    if (openType === 'touch') return el
    if (!el) return true
    const tabbable = tabbables(el)
    // A Tip that opens on keyboard focus: a hover-only one does not, so focusing it is harmless.
    const isTip = (c: HTMLElement) => {
      const tip = c.closest('[data-tip]')
      return tip !== null && !tip.hasAttribute('data-tip-hover-only')
    }
    if (!tabbable[0] || !isTip(tabbable[0])) return true
    return el
  }, [])
  return { ref: setRef, initialFocus: initialFocus ?? pastTips }
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider, Tip, useFocusPastTips }
