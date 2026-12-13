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

function travel(el: Element, root: Element, from: Shift, duration: number, easing: string) {
  const restore = unclip(el, root)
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
    if (travelling.get(el) === animation) travelling.delete(el)
  }
  animation.addEventListener('finish', done)
  animation.addEventListener('cancel', done)
}

/**
 * Makes the elements of a list travel when their order changes: the cards of a board, the rows of a list.
 *
 * `root` holds the elements; each one that takes part carries `data-flip="<its id>"`. `order` is the list as
 * a string (the ids in order, with whatever groups them): the elements travel when it changes, whoever
 * changed it (the person, or data that arrived). Every render measures where the elements are; when `order`
 * has changed, each one that moved is put back where it was with a `transform` and released over
 * --motion-slow on the move curve. The one in `dropped` (what the person just let go of) starts from where
 * they let go and settles on the spring.
 *
 * Nothing waits for it: the elements are already in their new places and take input there. A travel cut
 * short by the next change starts from where the element is. No travel under reduced motion, for an element
 * whose new place is outside the window, after the list was scrolled or resized without a render (the
 * measures are then stale), or when more than FLIP_MAX would move at once.
 */
export function useFlip(
  root: RefObject<HTMLElement | null>,
  order: string,
  dropped?: RefObject<Dropped | null>,
): void {
  const seen = useRef<{ order: string; boxes: Map<string, Box> } | null>(null)
  const stale = useRef(false)
  const watching = useRef<{ el: HTMLElement; stop: () => void } | null>(null)

  useLayoutEffect(() => {
    const el = root.current
    // A scroll inside the list, or a new size, moves its elements without a render: what was measured is
    // then wrong. Nothing travels from it while that goes on, and the places are measured again once it
    // stops. The list may be drawn only later (it has no rows yet), so it is watched from the render it is in.
    if (watching.current?.el !== el) {
      watching.current?.stop()
      watching.current = el
        ? {
            el,
            stop: watchLayout(el, stale, () => {
              if (seen.current) seen.current = { order: seen.current.order, boxes: measure(el).placed }
            }),
          }
        : null
    }
    if (!el) {
      seen.current = null
      return
    }
    const now = measure(el)
    const before = seen.current
    const released = dropped?.current
    if (before && before.order !== order) {
      if (dropped) dropped.current = null
      if (!stale.current && !prefersReducedMotion()) {
        // Where each element was, had the list itself not moved on the page since (a scroll of the page).
        const prev = new Map<string, Box>()
        for (const [id, box] of before.boxes)
          prev.set(id, { ...box, left: box.left + now.origin.left, top: box.top + now.origin.top })
        const held = released ? prev.get(released.id) : undefined
        if (released?.at && held) {
          prev.set(released.id, { ...held, left: released.at.x, top: released.at.y })
          now.offsets.delete(released.id)
        }
        const viewport = { width: window.innerWidth, height: window.innerHeight }
        const plan = planFlip(prev, now.boxes, viewport, now.offsets)
        const slow = motionMs('--motion-slow')
        const move = readMotionToken('--motion-ease-move') || 'ease-in-out'
        const spring = readMotionToken('--motion-ease-spring') || 'ease-out'
        for (const [id, from] of plan) {
          const item = now.elements.get(id)
          if (!item) continue
          travelling.get(item)?.cancel()
          travel(item, el, from, slow, id === released?.id ? spring : move)
        }
      }
    }
    seen.current = { order, boxes: now.placed }
    stale.current = false
  })

  // Stop watching when the list goes.
  useEffect(
    () => () => {
      watching.current?.stop()
      watching.current = null
    },
    [],
  )
}

/** How long after the last scroll or resize of a list its elements are measured again (not an animation). */
const SETTLE_MS = 100

/**
 * Marks `stale` from the first scroll inside `el` or change of its size until SETTLE_MS after the last one,
 * then calls `settled`. Gives back what stops it.
 */
function watchLayout(el: HTMLElement, stale: { current: boolean }, settled: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const moved = () => {
    stale.current = true
    clearTimeout(timer)
    timer = setTimeout(() => {
      settled()
      stale.current = false
    }, SETTLE_MS)
  }
  el.addEventListener('scroll', moved, { capture: true, passive: true })
  let first = true
  const resize =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => {
          // It reports once as it starts watching: that is not a change.
          if (first) first = false
          else moved()
        })
  resize?.observe(el)
  return () => {
    clearTimeout(timer)
    el.removeEventListener('scroll', moved, { capture: true })
    resize?.disconnect()
  }
}

/**
 * Where each `[data-flip]` element of `el` is laid out now, without the travel it may be in the middle of
 * (`boxes`, in the window; `placed`, from the list's own corner, which a scroll of the page does not
 * change), with how far each is drawn from there (`offsets`).
 */
function measure(el: HTMLElement) {
  const origin = el.getBoundingClientRect()
  const elements = new Map<string, HTMLElement>()
  const boxes = new Map<string, Box>()
  const placed = new Map<string, Box>()
  const offsets = new Map<string, Shift>()
  for (const item of el.querySelectorAll<HTMLElement>('[data-flip]')) {
    const id = item.dataset.flip
    if (!id) continue
    const rect = item.getBoundingClientRect()
    const offset = travelling.has(item) ? currentShift(item) : NO_SHIFT
    const box = {
      left: rect.left - offset.x,
      top: rect.top - offset.y,
      width: rect.width,
      height: rect.height,
    }
    elements.set(id, item)
    offsets.set(id, offset)
    boxes.set(id, box)
    placed.set(id, { ...box, left: box.left - origin.left, top: box.top - origin.top })
  }
  return { origin, elements, boxes, placed, offsets }
}

/**
 * Whether a list is at its first paint, for `data-motion-stagger` on it: true from the first render with
 * `ready` (its items are there) until the items have arrived, then false for as long as the list stays
 * mounted. A refetch or a filter that changes the items later never staggers them again.
 */
export function useStagger(ready = true): boolean {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!ready || done) return
    const wait = motionMs('--motion-base') + motionMs('--motion-stagger') * staggerStep(STAGGER_MAX)
    const timer = setTimeout(() => setDone(true), wait + 50)
    return () => clearTimeout(timer)
  }, [ready, done])
  return ready && !done
}

/**
 * Plays an arrival on `el` from script: a fade in, with a rise by --motion-shift when `rise` is asked for
 * and motion is not reduced. Over --motion-base on the enter curve, as the page has them now.
 */
export function arrive(el: Element, rise = false): void {
  if (typeof el.animate !== 'function') return
  const shift = rise && !prefersReducedMotion() ? readMotionToken('--motion-shift') : ''
  const frames =
    shift && parseFloat(shift) !== 0
      ? [
          { opacity: 0, transform: `translateY(${shift})` },
          { opacity: 1, transform: 'translateY(0px)' },
        ]
      : [{ opacity: 0 }, { opacity: 1 }]
  const duration = motionMs('--motion-base')
  try {
    el.animate(frames, { duration, easing: readMotionToken('--motion-ease-enter') })
  } catch {
    // A curve this browser does not know, or none at all: the arrival still plays.
    el.animate(frames, { duration, easing: 'ease-out' })
  }
}

/**
 * Makes a page's content arrive when the page changes: `key` is what tells one page from the next (the
 * path, never the search). The element fades in and rises by --motion-shift over --motion-base on the
 * enter curve; under reduced motion it only fades. There is no leaving animation, so navigation never
 * waits, and nothing is remounted: the element is animated where it is. The first page does not arrive.
 */
export function usePageArrive(ref: RefObject<HTMLElement | null>, key: string): void {
  const shown = useRef(key)
  useLayoutEffect(() => {
    if (shown.current === key) return
    shown.current = key
    if (ref.current) arrive(ref.current, true)
  }, [ref, key])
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
        for (const child of parent.children) if (!before.has(child)) arrive(child)
      })
    }
  }, [ref])
}
