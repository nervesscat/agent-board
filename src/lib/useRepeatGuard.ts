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

/**
 * The guard of a control on a card that goes away by itself (Skip, Close, Install now and Download, one second after
 * the press). Its first press runs the action; every repeat of this control while the card is mounted is ignored,
 * however late it comes: the card's own timer can lag behind REPEAT_MS on a loaded page, and a press that lands
 * after the window but before the card goes would otherwise run its action again. Each control keeps its own latch,
 * so a press of another control still runs.
 */
export function useOnceGuard() {
  const done = useRef(false)
  return (action?: () => void) => (event: { preventDefault: () => void }) => {
    if (done.current) {
      event.preventDefault()
      return
    }
    done.current = true
    action?.()
  }
}
