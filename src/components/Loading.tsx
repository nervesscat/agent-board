import { useRouter } from '@tanstack/react-router'
import { type ReactNode, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { Skeleton } from '#/components/ui/skeleton'
import { useFadeInAfter } from '#/lib/motion'
import { useDelayedFlag } from '#/lib/useDelayedFlag'
import { cn } from 'cn'

/** How many loading regions are on the page now. */
let regions = 0

/** Says on <html> that a part of the page is on its way (`data-page-loading`), for a look that shows it once; returns its end. */
function markLoading() {
  const root = document.documentElement
  regions += 1
  root.toggleAttribute('data-page-loading', true)
  return () => {
    regions -= 1
    root.toggleAttribute('data-page-loading', regions > 0)
  }
}
const useLoadingMark = () => useEffect(markLoading, [])

/**
 * A loading region: marks its placeholders busy for assistive tech, with a visually hidden `label`
 * ("Loading ticket…") announced as a status. Wrap the skeletons of one thing that loads, and render it
 * only after `useDelayedFlag` says the load is slow. What takes its place when the load ends fades in.
 */
export function Loading({
  label,
  className,
  children,
}: {
  label: string
  className?: string
  children: ReactNode
}) {
  const region = useRef<HTMLDivElement>(null)
  useFadeInAfter(region)
  useLoadingMark()
  return (
    <div ref={region} role="status" aria-label={label} aria-busy="true" className={className}>
      <span className="sr-only">{label}</span>
      {children}
    </div>
  )
}

/**
 * Lines of placeholder text, the last one shorter. Use in place of a paragraph or a list that is still
 * loading.
 */
export function SkeletonText({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <div className={cn('space-y-2', className)} aria-hidden>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={cn('h-3', i === lines - 1 && lines > 1 ? 'w-2/3' : 'w-full')} />
      ))}
    </div>
  )
}

/** A bordered card with a heading line and placeholder lines: a card that is still loading. */
export function SkeletonCard({
  lines = 3,
  className,
  children,
}: {
  lines?: number
  className?: string
  children?: ReactNode
}) {
  return (
    <div className={cn('rounded-lg border p-4', className)} aria-hidden>
      <Skeleton className="mb-3 h-4 w-28" />
      {children ?? <SkeletonText lines={lines} />}
    </div>
  )
}

/**
 * A slim bar across the top of the content while the next page loads, next to its skeleton: a third of
 * the track running along it. Static under reduced motion.
 */
export function LoadingBar({ className }: { className?: string }) {
  return (
    <div aria-hidden className={cn('h-0.5 w-full overflow-hidden rounded-full bg-muted', className)}>
      <div className="h-full w-1/3 rounded-full bg-primary/70 motion-loading-bar motion-safe:animate-pulse" />
    </div>
  )
}

/** How long a page may take before the bar says that it is on its way: one whose code is here is drawn sooner. */
const COMING_MS = 300

/**
 * The next page is on its way: on a slow connection its code takes a moment, and the page that was pressed stays
 * where it is until then. The bar along the top bar's lower edge says that the press was taken. A look may show a
 * load its own way (the marble of the default one) and hide the bar. Shown and hidden without a render: one in the
 * middle of a page change makes React start the next page over.
 */
export function PageOnItsWay() {
  const { t } = useTranslation()
  const router = useRouter()
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let wait: number | undefined
    let unmark: (() => void) | undefined
    const end = () => {
      clearTimeout(wait)
      unmark?.()
      unmark = undefined
      if (bar.current) bar.current.hidden = true
    }
    const stop = [
      router.subscribe('onBeforeLoad', ({ pathChanged }) => {
        end()
        if (!pathChanged) return
        wait = window.setTimeout(() => {
          unmark = markLoading()
          if (bar.current) bar.current.hidden = false
        }, COMING_MS)
      }),
      router.subscribe('onLoad', end),
    ]
    return () => {
      end()
      for (const off of stop) off()
    }
  }, [router])
  return (
    <div
      ref={bar}
      hidden
      role="status"
      aria-label={t('loading.page')}
      data-slot="coming-page"
      className="pointer-events-none absolute inset-x-0 -bottom-0.5"
    >
      <LoadingBar className="rounded-none" />
    </div>
  )
}

/**
 * A small loading state for one part of a page whose data is still on its way (a card's rows, a panel's
 * details): mount it while loading, and it draws its placeholder only once the load has been slow for
 * `ms` (150 by default), so a fast load shows nothing. `room` is a height class for the space it keeps until
 * then, and in the page the server sends, where something stands under it: that does not jump down as it is drawn.
 */
export function DelayedLoading({
  label,
  ms,
  room,
  className,
  children,
}: {
  label: string
  ms?: number
  room?: string
  className?: string
  children: ReactNode
}) {
  const slow = useDelayedFlag(true, ms)
  return slow ? (
    <Loading label={label} className={className}>
      {children}
    </Loading>
  ) : room ? (
    <div aria-hidden className={room} />
  ) : null
}

/** The sections of a settings page while they are on their way: a title and its fields, three times. */
export function SettingsLoading() {
  const { t } = useTranslation()
  return (
    <DelayedLoading label={t('loading.page')} className="space-y-8 lg:pt-4">
      {[0, 1, 2].map((i) => (
        <div key={i} aria-hidden className="space-y-3">
          <Skeleton className="h-5 w-32" />
          <SkeletonText lines={4} />
        </div>
      ))}
    </DelayedLoading>
  )
}
