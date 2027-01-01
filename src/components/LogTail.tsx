import { useLayoutEffect, useRef } from 'react'

/**
 * The last lines of a log (a run's, a preview's, a resume's), in a box of its own. It opens at its end, where the
 * line that says why it failed stands, and follows new lines, until the reader scrolls up in it.
 */
export function LogTail({ lines, label }: { lines: string[]; label?: string }) {
  const box = useRef<HTMLPreElement>(null)
  const atEnd = useRef(true)
  const text = lines.join('\n')
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const toEnd = () => {
      if (atEnd.current) el.scrollTop = el.scrollHeight
    }
    toEnd()
    // In a fold it has no height until the fold is opened.
    const sized = new ResizeObserver(toEnd)
    sized.observe(el)
    return () => sized.disconnect()
  }, [text])
  return (
    <pre
      ref={box}
      // Scrolled by keyboard too, as any box with more in it than it shows.
      tabIndex={0}
      role={label ? 'region' : undefined}
      aria-label={label}
      onScroll={(e) => {
        const el = e.currentTarget
        if (el.clientHeight > 0) atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8
      }}
      className="max-h-40 overflow-auto rounded bg-muted p-2 font-mono text-[11px] wrap-anywhere whitespace-pre-wrap"
    >
      {text}
    </pre>
  )
}
