import { type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'

/**
 * The JavaScript side of the motion language (src/styles/motion.css holds the tokens and the classes):
 * reading a token as the page has it now (a look or reduced motion may have changed it), knowing whether
 * the person asked for reduced motion, and making things travel from where they were to where they are
 * (FLIP: measure, move, then play the difference back with `transform` alone).
 */

/** Every token of src/styles/motion.css. A look sets any of them; reduced motion changes the ones in `REDUCED_TOKENS`. */
export const MOTION_TOKENS = [
  '--motion-instant',
  '--motion-fast',
  '--motion-base',
  '--motion-slow',
  '--motion-stagger',
  '--motion-loop',
  '--motion-ease-enter',
  '--motion-ease-exit',
  '--motion-ease-move',
  '--motion-ease-standard',
  '--motion-ease-spring',
  '--motion-shift',
  '--motion-scale-from',
  '--motion-press',
] as const
export type MotionToken = (typeof MOTION_TOKENS)[number]

/** The tokens reduced motion changes: no travel, no scale, no spring, no stagger, and a short fade. */
export const REDUCED_TOKENS = [
  '--motion-base',
  '--motion-slow',
  '--motion-stagger',
  '--motion-ease-enter',
  '--motion-ease-spring',
  '--motion-shift',
  '--motion-scale-from',
  '--motion-press',
] as const satisfies readonly MotionToken[]

/** How many items of a list arrive one after the other; the ones after arrive with the last of them. */
export const STAGGER_MAX = 8

/** More elements than this moving at once are not animated: they are simply in their new places. */
export const FLIP_MAX = 40

/** A token's value where `el` stands (the page by default), as written: `200ms`, `cubic-bezier(…)`, `8px`. */
export function readMotionToken(name: MotionToken, el?: Element): string {
  if (typeof document === 'undefined') return ''
  return getComputedStyle(el ?? document.documentElement)
    .getPropertyValue(name)
    .replace(/\s+/g, ' ')
    .trim()
}

/** A CSS time in milliseconds: `200ms` is 200, `0.2s` is 200. Anything else is 0. */
export function parseTime(value: string): number {
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(ms|s)$/.exec(value.trim())
  if (!match) return 0
  return Number(match[1]) * (match[2] === 's' ? 1000 : 1)
}

/** A duration token in milliseconds, as the page has it now. */
export function motionMs(name: MotionToken, el?: Element): number {
  return parseTime(readMotionToken(name, el))
}

/** The delay step of the item at `index` (from 0) of a list arriving: it grows up to the eighth item, then holds. */
export function staggerStep(index: number): number {
  return Math.max(0, Math.min(index, STAGGER_MAX - 1))
}

const REDUCED_QUERY = '(prefers-reduced-motion: reduce)'

/** Whether the person asked for reduced motion, read now. */
export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(REDUCED_QUERY).matches
}

function watchReducedMotion(changed: () => void) {
  const query = window.matchMedia(REDUCED_QUERY)
  query.addEventListener('change', changed)
  return () => query.removeEventListener('change', changed)
}

/** Whether the person asked for reduced motion; it follows the setting when it changes. False on the server. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(watchReducedMotion, prefersReducedMotion, () => false)
}

/** Where something is drawn: its top left corner and its size, in the window's coordinates. */
export interface Box {
  left: number
  top: number
  width: number
  height: number
}

/** A distance on the screen, in pixels. */
export interface Shift {
  x: number
  y: number
}

const NO_SHIFT: Shift = { x: 0, y: 0 }

/**
 * The transform that puts an element, already laid out at `next`, back where it was seen last: at `prev`,
 * plus `offset` when it was still travelling there (so an interrupted move starts from where it is, not
 * from where it was heading). Null when that is less than half a pixel away: nothing to play.
 */
export function flipInverse(prev: Box, next: Box, offset: Shift = NO_SHIFT): Shift | null {
  const x = prev.left + offset.x - next.left
  const y = prev.top + offset.y - next.top
  if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) return null
  return { x, y }
}

/** Whether any part of the box is inside a window of that size. */
export function inViewport(box: Box, viewport: { width: number; height: number }): boolean {
  return (
    box.left < viewport.width &&
    box.left + box.width > 0 &&
    box.top < viewport.height &&
    box.top + box.height > 0
  )
}

const drawn = (box: Box) => box.width > 0 && box.height > 0

/**
 * Which elements travel, and from how far: the ones drawn before and now (an element that was hidden, or is
 * new, has no place to come from), whose new place is in the window, and that moved. None at all when more
 * than `max` would move at once: that many moving together is noise, and costs frames.
 */
export function planFlip<K>(
  prev: ReadonlyMap<K, Box>,
  next: ReadonlyMap<K, Box>,
  viewport: { width: number; height: number },
  offsets: ReadonlyMap<K, Shift> = new Map(),
  max = FLIP_MAX,
): Map<K, Shift> {
  const plan = new Map<K, Shift>()
  for (const [key, box] of next) {
    const from = prev.get(key)
    if (!from || !drawn(from) || !drawn(box) || !inViewport(box, viewport)) continue
    const shift = flipInverse(from, box, offsets.get(key))
    if (shift) plan.set(key, shift)
  }
  return plan.size > max ? new Map() : plan
}

/** The card (or row) the person just let go of, by its id, and where they let go of it. */
export interface Dropped {
  id: string
  /** The top left corner of what they were dragging, in the window, when they let go. */
  at?: Shift
}

/** How far an element is drawn from its laid out place right now (a running travel, or none). */
function currentShift(el: Element): Shift {
  const transform = getComputedStyle(el).transform
  if (!transform || transform === 'none') return NO_SHIFT
  const matrix = new DOMMatrixReadOnly(transform)
  return { x: matrix.m41, y: matrix.m42 }
}

/** The travels running now, so the next one starts from where the element is. */
const travelling = new WeakMap<Element, Animation>()
/** The ancestors a travel has stopped from clipping, with how many travels need each. */
const unclipped = new Map<HTMLElement, { count: number; overflow: string }>()

/**
 * The ancestors of `el` up to `root` that would cut a travelling element off at their edge, and that hold
 * no more than fits in them (so letting their content show changes nothing else): they stop clipping until
 * the travel ends. One that scrolls its content keeps clipping; the element then slides in from its edge.
 */
function unclip(el: Element, root: Element): () => void {
  const lifted: HTMLElement[] = []
  for (let up = el.parentElement; up && up !== root.parentElement; up = up.parentElement) {
    const style = getComputedStyle(up)
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue
    if (up.scrollHeight > up.clientHeight || up.scrollWidth > up.clientWidth) continue
    const held = unclipped.get(up)
    if (held) held.count += 1
    else {
      unclipped.set(up, { count: 1, overflow: up.style.overflow })
      up.style.overflow = 'visible'
    }
    lifted.push(up)
  }
  return () => {
    for (const up of lifted) {
      const held = unclipped.get(up)
      if (!held) continue
      held.count -= 1
      if (held.count > 0) continue
      up.style.overflow = held.overflow
      unclipped.delete(up)
    }
  }
}

/**
 * How many layers travelling elements are spread over: they stay under what a page keeps on top of its
 * content (a sticky header).
 */
export const FLIP_LAYERS = 9

/**
 * Which travelling element is drawn over which, as a `z-index` from 1 to FLIP_LAYERS: the one that was
 * moved passes over the ones that only make room for it, for the whole flight, wherever each stands in the
 * page. What the person dropped is on top; then the farther an element travels the higher it is drawn (the
 * card that changed column, the row that jumped several places), and the ones that travel as far as each
 * other share a layer. With more distances than layers, the nearest ones share the lowest.
 */
export function flipLayers<K>(plan: ReadonlyMap<K, Shift>, dropped?: K): Map<K, number> {
  const far = (shift: Shift) => Math.round(Math.hypot(shift.x, shift.y))
  const distances = new Set<number>()
  for (const [key, shift] of plan) if (key !== dropped) distances.add(far(shift))
  const farthestFirst = [...distances].sort((a, b) => b - a)
  const top = plan.has(dropped as K) ? FLIP_LAYERS - 1 : FLIP_LAYERS
  const layers = new Map<K, number>()
  for (const [key, shift] of plan)
    layers.set(key, key === dropped ? FLIP_LAYERS : Math.max(1, top - farthestFirst.indexOf(far(shift))))
  return layers
}

/** What a travelling element had as its own `position` and `z-index`, to give back when it arrives. */
const lifted = new WeakMap<Element, { position: string; zIndex: string }>()

function travel(
  el: HTMLElement,
  root: Element,
  from: Shift,
  duration: number,
  easing: string,
  layer: number,
) {
  const restore = unclip(el, root)
  // It passes over what it crosses, not under it. Set, not animated; given back when it arrives.
  if (!lifted.has(el)) {
    lifted.set(el, { position: el.style.position, zIndex: el.style.zIndex })
    if (getComputedStyle(el).position === 'static') el.style.position = 'relative'
  }
  // Its layer is this travel's: one cut short and sent elsewhere may now be the one that was moved.
  el.style.zIndex = String(layer)
  const frames = [{ transform: `translate(${from.x}px, ${from.y}px)` }, { transform: 'translate(0px, 0px)' }]
  let animation: Animation
  try {
    animation = el.animate(frames, { duration, easing })
  } catch {
    // A curve this browser does not know (a `linear()` spring on an old one): the travel still plays.
    animation = el.animate(frames, { duration, easing: 'ease-out' })
  }
  travelling.set(el, animation)
  const done = () => {
    restore()
    // Cut short by a new travel: that one gives the element back.
    if (travelling.get(el) !== animation) return
    travelling.delete(el)
    const own = lifted.get(el)
    if (own) {
      el.style.position = own.position
      el.style.zIndex = own.zIndex
      lifted.delete(el)
    }
  }
  animation.addEventListener('finish', done)
  animation.addEventListener('cancel', done)
}

/**
 * Makes the elements of a list travel when their order changes: the cards of a board, the rows of a list.
 *
 * `root` holds the elements; each one that takes part carries `data-flip="<its id>"`. `order` is the list as
 * a string (the ids in order, with whatever groups them): the elements travel when it changes, whoever
 * changed it (the person, or data that arrived). In the render that brings a new `order`, before the page
 * is touched, the elements are measured where they are drawn; once the page has its new order they are
 * measured again, and each one that moved is put back where it was with a `transform` and released over
 * --motion-slow on the move curve. The one in `dropped` (what the person just let go of) starts from where
 * they let go and settles on the spring. The one that was moved is drawn over the ones that make room for
 * it (flipLayers).
 *
 * Nothing waits for it: the elements are already in their new places and take input there. A travel cut
 * short by the next change starts from where the element is. Nothing is measured in a render that keeps
 * the order, so a page that draws often pays nothing. No travel under reduced motion, for an element
 * whose new place is outside the window, or when more than FLIP_MAX would move at once.
 */
export function useFlip(
  root: RefObject<HTMLElement | null>,
  order: string,
  dropped?: RefObject<Dropped | null>,
): void {
  /** The order the page shows now. */
  const shown = useRef(order)
  /** Where the elements were, measured in the render that changes the order. */
  const before = useRef<{ order: string; places: Places } | null>(null)

  // The one moment the old places can be read: the page still shows the old order, and nothing has been
  // written to it, so reading costs no layout. A render that is thrown away just measures again next time.
  if (order !== shown.current && root.current && !prefersReducedMotion())
    before.current = { order, places: measure(root.current) }

  useLayoutEffect(() => {
    if (shown.current === order) return
    shown.current = order
    const was = before.current?.order === order ? before.current.places : null
    before.current = null
    const released = dropped?.current
    if (dropped) dropped.current = null
    const el = root.current
    if (!el || !was || prefersReducedMotion()) return
    const now = measure(el)
    // A travel whose element is gone from the list (a card is drawn anew in the column it moves to) ends
    // here, not when its time is up: it gives back what it held, and the new element starts from its place.
    for (const [id, item] of was.elements) if (now.elements.get(id) !== item) travelling.get(item)?.cancel()
    const held = released ? was.boxes.get(released.id) : undefined
    if (released?.at && held) {
      was.boxes.set(released.id, { ...held, left: released.at.x, top: released.at.y })
      was.offsets.delete(released.id)
    }
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const plan = planFlip(was.boxes, now.boxes, viewport, was.offsets)
    const slow = motionMs('--motion-slow')
    const move = readMotionToken('--motion-ease-move') || 'ease-in-out'
    const spring = readMotionToken('--motion-ease-spring') || 'ease-out'
    const layers = flipLayers(plan, released?.id)
    for (const [id, from] of plan) {
      const item = now.elements.get(id)
      if (!item) continue
      travelling.get(item)?.cancel()
      travel(item, el, from, slow, id === released?.id ? spring : move, layers.get(id) ?? 1)
    }
  }, [root, order, dropped])
}

/** Where each element of a list is laid out, and how far each is drawn from there. */
interface Places {
  elements: Map<string, HTMLElement>
  boxes: Map<string, Box>
  offsets: Map<string, Shift>
}

/**
 * Where each `[data-flip]` element of `el` is laid out now, in the window, without the travel it may be in
 * the middle of (`boxes`), with how far each is drawn from there (`offsets`).
 */
function measure(el: HTMLElement): Places {
  const elements = new Map<string, HTMLElement>()
  const boxes = new Map<string, Box>()
  const offsets = new Map<string, Shift>()
  for (const item of el.querySelectorAll<HTMLElement>('[data-flip]')) {
    const id = item.dataset.flip
    if (!id) continue
    const rect = item.getBoundingClientRect()
    const offset = travelling.has(item) ? currentShift(item) : NO_SHIFT
    elements.set(id, item)
    offsets.set(id, offset)
    boxes.set(id, {
      left: rect.left - offset.x,
      top: rect.top - offset.y,
      width: rect.width,
      height: rect.height,
    })
  }
  return { elements, boxes, offsets }
}

/**
 * Whether a list is at its first paint, for `data-motion-stagger` on it: true from the first render with
 * `ready` (its items are there) until the items have arrived. When they have, the attribute is taken off
 * `root` itself, with no state update, so the list is not rendered again when the stagger ends. A refetch
 * or a filter that changes the items later never staggers them again.
 */
export function useStagger(root: RefObject<HTMLElement | null>, ready = true): boolean {
  const played = useRef(false)
  useEffect(() => {
    const el = root.current
    if (!ready || played.current || !el) return
    const wait = motionMs('--motion-base') + motionMs('--motion-stagger') * staggerStep(STAGGER_MAX)
    const timer = setTimeout(() => {
      played.current = true
      el.removeAttribute('data-motion-stagger')
    }, wait + 50)
    return () => clearTimeout(timer)
  }, [root, ready])
  return ready && !played.current
}

/**
 * How long a page, a view or a tab's panel takes to arrive, in milliseconds: --motion-fast, since going
 * somewhere is what a person does most and must not wait, and never longer than --motion-base (reduced
 * motion shortens that one, and a page is not slower there than anything else that appears).
 */
export function pageArriveMs(el?: Element): number {
  return Math.min(motionMs('--motion-fast', el), motionMs('--motion-base', el))
}

/**
 * Fades `el` in from script, with opacity alone, on the enter curve, over --motion-base or over
 * `duration` (milliseconds) when given, as the page has them now (a look's own, or the short one of
 * reduced motion).
 */
export function fadeIn(el: Element, duration = motionMs('--motion-base')): void {
  if (typeof el.animate !== 'function') return
  const frames = [{ opacity: 0 }, { opacity: 1 }]
  try {
    el.animate(frames, { duration, easing: readMotionToken('--motion-ease-enter') })
  } catch {
    // A curve this browser does not know, or none at all: the fade still plays.
    el.animate(frames, { duration, easing: 'ease-out' })
  }
}

/**
 * Makes a page's content arrive when the page changes, or a view's when the view does: `key` is what
 * tells one from the next (the path, or the view picked; never a search or a filter). The element fades
 * in over --motion-fast (pageArriveMs) on the enter curve, with opacity alone: a page measures itself as
 * it is drawn (the board's height, the place a link lands on, a sticky header), and a transform on it
 * would shift what it measures. There is no leaving animation, so navigation never waits, and nothing is
 * remounted: the element is animated where it is. The first page does not arrive, and neither does data
 * read again.
 * `quiet`: the change is noted and nothing fades (what is shown now arrives by itself, like a list whose
 * rows come in one after the other).
 */
export function usePageArrive(ref: RefObject<HTMLElement | null>, key: string, quiet = false): void {
  const shown = useRef(key)
  useLayoutEffect(() => {
    if (shown.current === key) return
    shown.current = key
    if (ref.current && !quiet) fadeIn(ref.current, pageArriveMs())
  }, [ref, key, quiet])
}

function boxOf(el: Element): Box {
  const rect = el.getBoundingClientRect()
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

/**
 * The transform that draws a marker laid out at `next` back at `prev`: the old place, and the old size by
 * scaling from the top left corner. Null when the marker did not move or change size by half a pixel or
 * half a percent. Transform alone: animating width or height would lay the page out on every frame.
 */
export function markerInverse(prev: Box, next: Box): string | null {
  if (!prev.width || !prev.height || !next.width || !next.height) return null
  const x = prev.left - next.left
  const y = prev.top - next.top
  const scaleX = prev.width / next.width
  const scaleY = prev.height / next.height
  if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && Math.abs(scaleX - 1) < 0.005 && Math.abs(scaleY - 1) < 0.005)
    return null
  return `translate(${x}px, ${y}px) scale(${scaleX}, ${scaleY})`
}

/**
 * Whether a marker may slide now, for `data-motion-travel` on it: true from the render in which `active`
 * (what it marks: the active tab's value) changes until the marker has arrived, so the marker is placed at
 * the new tab with the attribute in one go. Its slide is a transform-only animation (markerInverse) from the
 * old place and size to the new one, over --motion-base on the move curve: it never animates its width or
 * height, which would reflow the page on every frame. Anything else that moves the marker (the first paint, a
 * window resized, a label that grows) finds it false, and the marker is simply in its new place. The first
 * thing to be active did not come from anywhere.
 */
export function useMarkerTravel(marker: RefObject<HTMLElement | null>, active: unknown): boolean {
  const [shown, setShown] = useState(active)
  const [travel, setTravel] = useState(false)
  /** Where the marker was drawn before the active tab changed, measured before the page is touched. */
  const before = useRef<Box | null>(null)
  /** The slide running now, cancelled when the next one starts. */
  const running = useRef<Animation | null>(null)
  if (shown !== active) {
    setShown(active)
    const slides = shown != null && active != null && !prefersReducedMotion()
    setTravel(slides)
    before.current = slides && marker.current && !marker.current.hidden ? boxOf(marker.current) : null
  }
  useLayoutEffect(() => {
    if (!travel) return
    const el = marker.current
    const was = before.current
    before.current = null
    running.current?.cancel()
    running.current = null
    if (!el || !was || prefersReducedMotion()) return
    const start = markerInverse(was, boxOf(el))
    if (!start) return
    const frames = [{ transform: start }, { transform: 'none' }]
    const duration = motionMs('--motion-base')
    const easing = readMotionToken('--motion-ease-move') || 'ease-in-out'
    let animation: Animation
    try {
      animation = el.animate(frames, { duration, easing })
    } catch {
      // A curve this browser does not know: the slide still plays.
      animation = el.animate(frames, { duration, easing: 'ease-out' })
    }
    running.current = animation
    animation.finished
      .then(() => {
        if (running.current === animation) running.current = null
      })
      .catch(() => {})
  }, [marker, travel, active])
  useEffect(() => {
    if (!travel) return
    const el = marker.current
    if (!el) return
    let timer: ReturnType<typeof setTimeout>
    const wait = motionMs('--motion-base') + 50
    const arrived = () => {
      // Still on its way (a slow frame): ask again, so the slide is not cut.
      if (el.getAnimations().length) timer = setTimeout(arrived, wait)
      else setTravel(false)
    }
    timer = setTimeout(arrived, wait)
    return () => clearTimeout(timer)
  }, [marker, travel, active])
  return travel
}

/**
 * Makes what replaces a placeholder fade in. `ref` is the placeholder (a loading region that was drawn):
 * when it goes, whatever was put beside it in the same commit, where it stood, fades in with opacity
 * alone, so nothing jumps. Content that never had a placeholder (a fast load) is simply there.
 */
export function useFadeInAfter(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const parent = ref.current?.parentElement
    if (!parent) return
    return () => {
      // Still in place as this runs: what the parent holds now is what was there with the placeholder.
      const before = new Set<Element>(parent.children)
      queueMicrotask(() => {
        if (!parent.isConnected) return
        for (const child of parent.children) if (!before.has(child)) fadeIn(child)
      })
    }
  }, [ref])
}
