import { useRef } from 'react'

/**
 * How long after a control's first activation its repeats are ignored: a keyboard's second Enter, and a mouse
 * double click's second click, which the system's double-click time (up to 900 ms on Windows) can place this late.
 */
export const REPEAT_MS = 1000

/**
 * The guard of a control whose first activation must run once. The action (if any) runs for the first activation;
 * each repeat within REPEAT_MS of it is ignored, with preventDefault, so a link opens once. It is judged by time, not by
 * the click's detail count: a keyboard's Enter is a click with detail 0, so a count cannot see it. Each mounted
 * control keeps its own first time.
 */
export function useRepeatGuard() {
  const first = useRef<number | null>(null)
  return (action?: () => void) => (event: { preventDefault: () => void }) => {
    const now = performance.now()
    if (first.current !== null && now - first.current < REPEAT_MS) {
      event.preventDefault()
      return
    }
    first.current = now
    action?.()
  }
}
