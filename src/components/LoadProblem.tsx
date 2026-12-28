import { RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'
import { cn } from 'cn'

/** How long a load may take before it says that it is slow and offers to start again. */
export const SLOW_LOAD_MS = 10_000

/** Asks for something again: one icon, the same wherever a load can be repeated. */
export function RetryButton({ onRetry, className }: { onRetry: () => void; className?: string }) {
  const { t } = useTranslation()
  return (
    <Tip content={t('loading.retry')}>
      <Button
        type="button"
        variant="secondary"
        size="icon-sm"
        aria-label={t('loading.retry')}
        className={cn('size-11 sm:size-7', className)}
        onClick={onRetry}
      >
        <RefreshCw />
      </Button>
    </Tip>
  )
}

/**
 * One line where a load stands still: what could not be loaded, or, while it is still coming (`slow`), that
 * the connection is slow. Either way the button beside it asks again.
 */
export function LoadProblem({
  text,
  slow = false,
  onRetry,
  className,
}: {
  /** What failed; a slow load has its own words. */
  text?: string
  slow?: boolean
  onRetry: () => void
  className?: string
}) {
  const { t } = useTranslation()
  return (
    <div
      role={slow ? 'status' : 'alert'}
      data-slot="load-problem"
      className={cn('flex w-fit max-w-full items-center gap-2 text-sm', className)}
    >
      <span className="min-w-0 break-words">{slow ? t('loading.slow') : text}</span>
      <RetryButton onRetry={onRetry} />
    </div>
  )
}
