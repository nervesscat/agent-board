/**
 * Work that would hold the server's only thread, given back to it a turn at a time: while a stretch runs
 * nothing else is answered, so a long one is cut into slices with a turn of the event loop between them.
 */

// The real one, whatever a test does to the clock later.
const immediate = setImmediate

/** How long a slice of work runs before the event loop gets its turn. */
const SLICE_MS = 50

/**
 * Resolves on the event loop's next turn, once the timers and requests waiting for it were served. Twice
 * around: what a request or a finished read starts runs before the loop's own immediates, so the first of
 * them still comes in the same turn, with nothing served in between.
 */
export const nextTurn = () => new Promise<void>((resolve) => void immediate(() => immediate(resolve)))

/** A pause to await between the steps of a long job: it gives a turn away once `ms` have run since the last. */
export function slices(ms = SLICE_MS) {
  let since = performance.now()
  return async () => {
    if (performance.now() - since < ms) return
    await nextTurn()
    since = performance.now()
  }
}
