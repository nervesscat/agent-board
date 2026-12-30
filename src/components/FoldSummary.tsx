import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'

import { cn } from '#/lib/utils'

/**
 * The line that opens and closes a `<details>`: an arrow that turns, then its words. Every fold of the board has this
 * one, so none shows the browser's own triangle.
 */
export function FoldSummary({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <summary
      className={cn(
        'flex w-fit cursor-pointer items-center gap-1 rounded-sm text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden',
        className,
      )}
    >
      <ChevronRight
        className="size-3.5 shrink-0 transition-transform [details[open]>summary>&]:rotate-90"
        aria-hidden
      />
      {children}
    </summary>
  )
}
