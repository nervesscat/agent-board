import { useQueryClient } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { HostToolFix } from '#/components/HostToolFix'
import { Button } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'
import { errorMessage } from '#/lib/api'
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
      <span className="min-w-0 break-words">
        {slow ? t('loading.slow') : <HostToolFix>{text}</HostToolFix>}
      </span>
      <RetryButton onRetry={onRetry} />
    </div>
  )
}

/** In the place of a part of a page, or of what a window shows, that could not be read: why, and the button that asks again. */
export function PartFailed({
  error,
  onRetry,
  className,
}: {
  error: unknown
  onRetry: () => unknown
  className?: string
}) {
  const { t } = useTranslation()
  return (
    <LoadProblem
      text={t('loading.partFailed', { error: errorMessage(error) })}
      onRetry={() => void onRetry()}
      className={cn('text-muted-foreground', className)}
    />
  )
}

/**
 * In the place of a page, or of a page's list, that could not be read: what failed and why, and the button that asks
 * again. Not an empty state: nothing here says that there is nothing.
 */
export function LoadFailed({
  error,
  text,
}: {
  error: unknown
  /** What failed, in words of its own. */ text?: string
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  return (
    <div
      role="alert"
      data-slot="load-failed"
      className="motion-arrive flex flex-col items-center gap-3 rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground"
    >
      <p className="max-w-full wrap-anywhere">
        {/* Often a missing tool is why: what to type is code, as in the line over the pages. */}
        <HostToolFix>{text ?? t('loading.failed', { error: errorMessage(error) })}</HostToolFix>
      </p>
      {/* Whatever the page asked for and did not get. */}
      <RetryButton
        onRetry={() =>
          void qc.refetchQueries({ type: 'active', predicate: (query) => query.state.status === 'error' })
        }
      />
    </div>
  )
}
