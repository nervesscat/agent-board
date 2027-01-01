import { useQuery } from '@tanstack/react-query'
import { Check, X } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Actor } from '#/components/Actor'
import { DelayedLoading, SkeletonText } from '#/components/Loading'
import { PartFailed } from '#/components/LoadProblem'
import { Markdown } from '#/components/Markdown'
import { Thread } from '#/components/Thread'
import { Badge } from '#/components/ui/badge'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '#/components/ui/dialog'
import { Tip } from '#/components/ui/tooltip'
import { get, type ReviewResult } from '#/lib/api'
import { ago, shortSha, stamp } from '#/lib/format'
import { RowProject, repoLabel, useProject } from '#/lib/project'
import { reviewChecks } from '#/lib/reviewChecks'
import { cn } from '#/lib/utils'

/** What a verdict says of the PR: it can ship, it can once something is done, nothing was judged, or it cannot. */
function verdictTone(verdict: string): {
  variant: 'default' | 'destructive' | 'secondary'
  className?: string
} {
  const v = verdict.trim().toUpperCase()
  if (/^SHIP( IT)?\W*$/.test(v)) return { variant: 'default' }
  if (v.startsWith('SHIP'))
    return { variant: 'secondary', className: 'bg-amber-500/15 text-amber-800 dark:text-amber-300' }
  if (v.startsWith('COULD NOT') || v.startsWith('STALE')) return { variant: 'secondary' }
  return { variant: 'destructive' }
}

/**
 * A review's verdict, the same on the PR queue, a ticket and the review itself. One on an older commit than the PR's
 * is outlined and grey: it reads as outdated, and still reads.
 */
export function VerdictBadge({
  verdict,
  outdated = false,
  whole = false,
}: {
  verdict: string
  outdated?: boolean
  /** A long one on as many lines as it takes: on a row it is cut, and the review has the rest. */
  whole?: boolean
}) {
  const { variant, className } = verdictTone(verdict)
  const tone = outdated ? 'border border-dashed bg-transparent text-muted-foreground' : className
  return (
    <Badge
      variant={outdated ? 'outline' : variant}
      className={cn('max-w-full', whole && 'h-auto whitespace-normal', tone)}
    >
      <span className={whole ? 'wrap-anywhere' : 'truncate'}>{verdict}</span>
    </Badge>
  )
}

/** The counts a review result shows: the new evidence words, falling back to rows written before them. */
export function reviewCounts(counts: Record<string, number>) {
  return {
    reproduced: counts.reproduced ?? counts.confirmed ?? 0,
    traced: counts.traced ?? counts.plausible ?? 0,
    unverified: counts.unverified ?? 0,
  }
}

/** One review result in full: verdict, PR and SHA, who and when, checks, counts, summary and its thread. */
export function ReviewResultView({ r }: { r: ReviewResult }) {
  const { t } = useTranslation()
  const { data: project } = useProject(r.projectId)
  const repo = repoLabel(project, r.repoId)
  const counts = reviewCounts(r.counts as Record<string, number>)
  // One that posted no counts has none to show: zeros would say that it looked and found nothing.
  const counted = Object.keys(r.counts as object).length > 0
  // Three zeros say it in the review's own words: said plainly when nothing it found stops the PR.
  const clean = /^SHIP/i.test(r.verdict) && !(counts.reproduced || counts.traced || counts.unverified)
  const checks = reviewChecks(r.checks as Record<string, string>)
  return (
    <div className="min-w-0 space-y-4">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <VerdictBadge verdict={r.verdict} whole />
        <span className="font-medium">
          {repo && <span className="text-muted-foreground">{repo} </span>}
          {t('reviewResult.pr', { number: r.prNumber })}
        </span>
        <Tip content={r.sha}>
          <span className="font-mono text-xs text-muted-foreground">{shortSha(r.sha)}</span>
        </Tip>
        {counted && (
          <span className="min-w-0 break-words text-xs text-muted-foreground">
            {clean
              ? t('reviewResult.clean')
              : t('reviewResult.counts', {
                  reproduced: counts.reproduced,
                  traced: counts.traced,
                  unverified: counts.unverified,
                })}
          </span>
        )}
        <Tip content={stamp(r.createdAt)}>
          <span className="ml-auto text-xs text-muted-foreground">
            <Actor name={r.author} /> · {ago(r.createdAt)}
          </span>
        </Tip>
      </div>
      {checks.length > 0 && (
        <ul className="flex flex-wrap gap-2 text-xs">
          {checks.map((c) => (
            <li
              key={c.name}
              className={cn(
                'inline-flex items-center gap-1 rounded px-1.5 py-0.5',
                c.good === false ? 'bg-destructive/10 text-destructive' : 'bg-muted',
              )}
            >
              {c.good === true && (
                <Check
                  role="img"
                  aria-label={t('reviewResult.yes')}
                  className="size-3 text-emerald-600 dark:text-emerald-400"
                />
              )}
              {c.good === false && <X role="img" aria-label={t('reviewResult.no')} className="size-3" />}
              {c.label ? t(c.label) : `${c.name}: ${c.value}`}
            </li>
          ))}
        </ul>
      )}
      <Markdown>{r.summaryMd}</Markdown>
      <div className="border-t pt-3">
        <Thread parentType="review" parentId={r.id} compact />
      </div>
    </div>
  )
}

/** A dialog with one review result, loaded by id; `resultId` null keeps it closed. */
export function ReviewResultDialog({
  resultId,
  onClose,
  inAddress,
}: {
  resultId: number | null
  onClose: () => void
  /** The address names the result, so the browser's Back closes it by itself. */
  inAddress?: boolean
}) {
  const { t } = useTranslation()
  // Keeps showing the last result while the dialog animates closed.
  const [last, setLast] = useState(resultId)
  if (resultId !== null && resultId !== last) setLast(resultId)
  const shownId = resultId ?? last
  const { data, error, refetch } = useQuery({
    queryKey: ['review-result', shownId],
    queryFn: () => get<ReviewResult>(`/api/reviews/results/${shownId}`),
    enabled: shownId !== null,
  })
  return (
    <Dialog open={resultId !== null} onOpenChange={(open) => !open && onClose()} inAddress={inAddress}>
      <DialogContent className="max-h-[85vh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t('reviewResult.title')}</DialogTitle>
        </DialogHeader>
        {error && !data ? (
          <PartFailed error={error} onRetry={refetch} />
        ) : data ? (
          <RowProject value={data.projectId}>
            <ReviewResultView r={data} />
          </RowProject>
        ) : (
          <DelayedLoading label={t('loading.reviewResult')}>
            <SkeletonText lines={8} />
          </DelayedLoading>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** A clickable verdict (or anything else) that opens its review result in a dialog, in place. */
export function ReviewResultButton({
  resultId,
  className,
  tip,
  children,
}: {
  resultId: number
  className?: string
  /** Its tooltip, if any. */
  tip?: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Tip content={tip}>
        <button type="button" className={cn('cursor-pointer', className)} onClick={() => setOpen(true)}>
          {children}
        </button>
      </Tip>
      <ReviewResultDialog resultId={open ? resultId : null} onClose={() => setOpen(false)} />
    </>
  )
}
