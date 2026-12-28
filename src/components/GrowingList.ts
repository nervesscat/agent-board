import { startTransition, useEffect, useState } from 'react'

/** The rows a list draws at once: more than fill a screen. A list not much longer is drawn whole. */
const FIRST = 12
/** The rows added at a time after them. */
const STEP = 10
/** How often a list on a page put away looks whether it is shown again. */
const HIDDEN_MS = 250

/** How tall each row was when it was last on the page, by the list's name and the row's id. */
const heights = new Map<string, number>()

/** A row's height the last time it was drawn here, or a guess for one that never was. */
export const rowHeight = (row: string, guess: number) => heights.get(row) ?? guess

let watch: ResizeObserver | undefined
/** Remembers the height of a row while it is on the page; for a row's `ref`. */
export function keepHeight(el: HTMLElement | null) {
  if (!el) return
  watch ??= new ResizeObserver((rows) => {
    for (const { target, borderBoxSize } of rows) {
      const row = (target as HTMLElement).dataset.row
      if (row && borderBoxSize[0]) heights.set(row, borderBoxSize[0].blockSize)
    }
  })
  const seen = watch
  seen.observe(el)
  return () => seen.unobserve(el)
}

/**
 * Which rows of a long list are drawn: the first ones and `must` at once, and the rest a few at a time right
 * after, so the page answers a press meanwhile, however long the list is. Those nearest the window come
 * first: a reader taken back to the middle of the list sees that part before the others. In the end all are
 * on the page, for the browser's search, a link to one and the files among them.
 *
 * A row that waits keeps its place as an element with `data-waiting` and its height (`rowHeight`).
 */
export function useGrowing(
  list: string,
  ids: readonly number[],
  must: number | null,
): (id: number) => boolean {
  const short = ids.length <= FIRST + STEP
  // null: all of them, and every row that comes later.
  const [state, setState] = useState<{ list: string; drawn: ReadonlySet<number> | null }>(() => ({
    list,
    drawn: short ? null : new Set(ids.slice(0, FIRST)),
  }))
  let now = state
  if (state.list !== list) {
    now = { list, drawn: short ? null : new Set(ids.slice(0, FIRST)) }
    setState(now)
  }
  const { drawn } = now
  useEffect(() => {
    if (!drawn) return
    let timer: ReturnType<typeof setTimeout>
    const grow = () => {
      const places = [...document.querySelectorAll<HTMLElement>('[data-waiting]')]
      // Put away for the next page: that one goes first. It goes on where it was if it is shown again.
      if (places.length && !places.some((el) => el.getClientRects().length)) {
        timer = setTimeout(grow, HIDDEN_MS)
        return
      }
      const middle = window.innerHeight / 2
      const waiting = places
        .map((el) => ({ id: Number(el.dataset.waiting), at: el.getBoundingClientRect() }))
        .map(({ id, at }) => ({ id, far: Math.max(at.top - middle, middle - at.bottom, 0) }))
        .sort((a, b) => a.far - b.far)
      startTransition(() =>
        setState((s) =>
          s.drawn !== drawn
            ? s
            : {
                ...s,
                drawn:
                  waiting.length <= STEP
                    ? null
                    : new Set([...drawn, ...waiting.slice(0, STEP).map((w) => w.id)]),
              },
        ),
      )
    }
    timer = setTimeout(grow)
    return () => clearTimeout(timer)
  }, [drawn])
  return (id) => !drawn || drawn.has(id) || id === must
}
