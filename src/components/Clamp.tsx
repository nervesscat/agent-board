import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '#/lib/utils'

/**
 * A long text by its first lines, with Show more when there are more: for a text most visits do not need whole. All of
 * it is in the page, for a search in it and for a screen reader.
 */
export function Clamp({ children, className }: { children: ReactNode; className?: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  // Whether something is cut: measured once drawn, and again as the width or the text changes.
  const [cut, setCut] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = box.current
    if (!el || open) return
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1)
    measure()
    const seen = new ResizeObserver(measure)
    seen.observe(el)
    return () => seen.disconnect()
  }, [open, children])
  return (
    <div className={className}>
      <div ref={box} className={cn(!open && 'line-clamp-4')}>
        {children}
      </div>
      {(cut || open) && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="mt-0.5 rounded-sm text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {open ? t('workTimeline.card.showLess') : t('workTimeline.card.showMore')}
        </button>
      )}
    </div>
  )
}
