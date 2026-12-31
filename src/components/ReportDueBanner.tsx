import { useQuery } from '@tanstack/react-query'
import { Link, useRouter } from '@tanstack/react-router'
import type { TFunction } from 'i18next'
import { AlarmClock, Bell, BellOff, Settings2, TriangleAlert } from 'lucide-react'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Button, buttonVariants } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'
import { get, type ReportDueList } from '#/lib/api'
import { clock, clockOn } from '#/lib/format'
import { forgetAbsent, notified, remember, reminderKey } from '#/lib/reportDueNotified'
import { periodLabel } from '#/lib/reports'
import { useHydrated } from '#/lib/useHydrated'
import { useNow } from '#/lib/useNow'
import { cn } from '#/lib/utils'

/**
 * On every page: the projects whose report is due soon or missing, each linking to its Daily page
 * (and, by its settings button, to the report's on/off switch there), and a browser notification once
 * per project and period when its reminder starts. The board never asks for notifications by itself:
 * only the Notify me button does.
 */
export function ReportDueBanner() {
  const { t } = useTranslation()
  const { data } = useQuery({
    queryKey: ['report-due'],
    queryFn: () => get<ReportDueList>('/api/report-due'),
    refetchInterval: 30_000,
  })
  const items = data?.items
  const permission = useNotificationPermission()
  const now = useNow(15_000)
  const router = useRouter()
  // Read after mount: the reminder can answer before React has hydrated the page.
  const hydrated = useHydrated()

  // A reminder that is no longer asked for (its page hidden, the shift over) is forgotten, so it
  // notifies again when it comes back.
  useEffect(() => {
    if (items) forgetAbsent(new Set(items.map((d) => reminderKey(d.projectId, d.period))))
  }, [items])

  useEffect(() => {
    if (permission !== 'granted' || !items) return
    for (const d of items) {
      const key = reminderKey(d.projectId, d.period)
      if (notified(key)) continue
      remember(key)
      try {
        const n = new Notification(
          t(d.state === 'due' ? 'reportDue.notifyTitleDue' : 'reportDue.notifyTitleMissing', {
            project: d.project,
          }),
          {
            body: t(d.cadence === 'weekly' ? 'reportDue.notifyBodyWeekly' : 'reportDue.notifyBodyDaily', {
              label: periodLabel(d.cadence, d.period, new Date(now), t),
              time: clock(d.dueAt),
            }),
            tag: `report-due-${key}`,
          },
        )
        n.onclick = () => {
          window.focus()
          void router.navigate({ to: '/projects/$id/daily', params: { id: String(d.projectId) } })
        }
      } catch {
        // Some browsers (Chrome on Android) only notify from a service worker: the banner still says it.
      }
    }
  }, [items, permission, router, t])

  if (!hydrated || !items?.length) return null
  return (
    <section
      aria-label={t('reportDue.region')}
      className="border-b border-amber-300/60 bg-amber-50 text-amber-950 dark:border-amber-400/20 dark:bg-amber-950/40 dark:text-amber-100"
    >
      <div className="mx-auto flex max-w-7xl flex-col items-start gap-1.5 px-4 py-2 text-sm sm:flex-row sm:items-center sm:gap-4">
        <ul className="flex w-full min-w-0 flex-1 flex-wrap gap-x-5 gap-y-1">
          {items.map((d) => {
            const missing = d.state === 'missing' || now >= Date.parse(d.dueAt)
            const Icon = missing ? TriangleAlert : AlarmClock
            return (
              <li key={d.projectId} className="flex min-w-0 items-start gap-1.5">
                <Icon
                  className={cn(
                    'mt-0.5 size-4 shrink-0',
                    missing ? 'text-rose-600 dark:text-rose-400' : 'text-amber-600 dark:text-amber-400',
                  )}
                  aria-hidden
                />
                <Tip content={t('reportCard.due', { date: clockOn(d.dueAt, now) })}>
                  <Link
                    to="/projects/$id/daily"
                    params={{ id: String(d.projectId) }}
                    className="min-w-0 [overflow-wrap:anywhere] underline-offset-2 hover:underline"
                  >
                    <span className="font-medium">{d.project}</span>
                    {missing
                      ? t('reportDue.missing')
                      : t('reportDue.due', { left: left(Date.parse(d.dueAt) - now, t) })}
                  </Link>
                </Tip>
                <Tip content={t('reportDue.settings')}>
                  <Link
                    to="/projects/$id/daily"
                    params={{ id: String(d.projectId) }}
                    search={{ focus: 'report' }}
                    aria-label={t('reportDue.settings')}
                    className={cn(
                      buttonVariants({ variant: 'ghost', size: 'icon-xs' }),
                      '-my-0.5 text-current hover:bg-amber-200/60 hover:text-current dark:hover:bg-amber-400/20',
                    )}
                  >
                    <Settings2 aria-hidden />
                  </Link>
                </Tip>
              </li>
            )
          })}
        </ul>
        <NotifyMe status={false} />
      </div>
    </section>
  )
}

/**
 * Asks the browser for notifications, only when clicked, and says how it stands once answered: in its
 * place, or (without `status`: the banner) once, in a toast. Nothing where the browser has no notifications.
 */
export function NotifyMe({ className, status = true }: { className?: string; status?: boolean }) {
  const { t } = useTranslation()
  const permission = useNotificationPermission()
  const [asking, setAsking] = useState(false)
  if (permission === 'unsupported') return null
  if (permission !== 'default')
    return !status ? null : (
      <span className={cn('flex items-center gap-1 text-xs opacity-80', className)}>
        {permission === 'granted' ? (
          <>
            <Bell className="size-3.5" aria-hidden /> {t('reportDue.notificationsOn')}
          </>
        ) : (
          <>
            <BellOff className="size-3.5" aria-hidden /> {t('reportDue.notificationsBlocked')}
          </>
        )}
      </span>
    )
  return (
    <Tip content={t('reportDue.notifyTip')}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={className}
        disabled={asking}
        onClick={async () => {
          setAsking(true)
          try {
            const answer = await Notification.requestPermission()
            if (!status && answer === 'granted') toast.success(t('reportDue.notificationsOn'))
            if (!status && answer === 'denied') toast.warning(t('reportDue.notificationsBlocked'))
          } finally {
            setAsking(false)
            for (const l of listeners) l()
          }
        }}
      >
        <Bell data-icon="inline-start" /> {t('reportDue.notifyMe')}
      </Button>
    </Tip>
  )
}

// The browser's notification permission, read live; whoever asks tells the others it may have moved.
const listeners = new Set<() => void>()
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}
const permissionNow = (): NotificationPermission | 'unsupported' =>
  typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
const useNotificationPermission = () =>
  useSyncExternalStore(subscribe, permissionNow, () => 'unsupported' as const)

/** "25 min", "1 h 20 min". */
function left(ms: number, t: TFunction) {
  const minutes = Math.max(1, Math.ceil(ms / 60_000))
  const hours = Math.floor(minutes / 60)
  if (!hours) return t('reportDue.leftMinutes', { count: minutes })
  return minutes % 60
    ? t('reportDue.leftHoursMinutes', { hours, minutes: minutes % 60 })
    : t('reportDue.leftHours', { hours })
}
