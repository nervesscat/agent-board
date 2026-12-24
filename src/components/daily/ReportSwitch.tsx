import {
  type QueryClient,
  useIsMutating,
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { refreshReports } from '#/components/daily/refresh'
import { Button } from '#/components/ui/button'
import { Switch } from '#/components/ui/switch'
import { errorMessage, patch, type Project, type ProjectRow, type ReportSettingsView } from '#/lib/api'

/** How long the Undo of turning the report off stays offered. */
const UNDO_MS = 8_000

/** The on/off change of one project: another project's page starts with none pending or failed. */
export const reportEnabledKey = (projectId: number) => ['report-enabled', projectId] as const

/** The Schedule section's Save of one project: it carries the stored on/off, so no change while it is on its way. */
export const reportScheduleKey = (projectId: number) => ['report-schedule', projectId] as const

/**
 * The project's on/off change on its way, whichever control made it (the switch, Turn on, a toast's Undo)
 * and whether or not that control is still on the page: `changing` while one is, `changingTo` the value
 * the last one asks for, `lastAskedAt` when the project's last change (on its way or done) was asked for.
 * Every control that changes or carries the on/off reads it from here.
 */
export function useReportChange(projectId: number) {
  const changes = useMutationState({
    filters: { mutationKey: reportEnabledKey(projectId) },
    select: (m) => ({
      to: m.state.variables as boolean,
      pending: m.state.status === 'pending',
      at: m.state.submittedAt,
    }),
  })
  const pending = changes.filter((c) => c.pending)
  return {
    changing: pending.length > 0,
    changingTo: pending.at(-1)?.to,
    lastAskedAt: Math.max(0, ...changes.map((c) => c.at)),
  }
}

/** The project's name for a toast, from the lists the page has read. */
function projectName(qc: QueryClient, projectId: number): string | undefined {
  return (
    qc.getQueryData<ProjectRow[]>(['projects'])?.find((p) => p.id === projectId)?.name ??
    qc.getQueryData<Project>(['project', String(projectId)])?.name
  )
}

/**
 * Whether the change now ending is the project's last on/off change: none queued behind it (a toast's Undo)
 * is still to go. Only the last one says how it went, on success or failure; a later one is what was asked
 * now and says its own. Called from the change's own callbacks, so the count includes it.
 */
function isLastChange(qc: QueryClient, projectId: number): boolean {
  return qc.isMutating({ mutationKey: reportEnabledKey(projectId) }) <= 1
}

/** Resolves once no Schedule Save of the project is on its way. */
function afterSave(qc: QueryClient, projectId: number): Promise<void> {
  const key = { mutationKey: reportScheduleKey(projectId) }
  if (!qc.isMutating(key)) return Promise.resolve()
  return new Promise((resolve) => {
    const stop = qc.getMutationCache().subscribe(() => {
      if (qc.isMutating(key)) return
      stop()
      resolve()
    })
  })
}

/**
 * Turns the project's report on or off, saved at once. Only `enabled` is sent, so the schedule stays as
 * stored and comes back when the report is turned on again. One change of the project at a time: a
 * control's change while another is on its way is dropped (the controls are disabled then), the toast's
 * Undo goes after it, and one made while a Schedule Save is on its way goes after the Save. Turning off
 * offers Undo, unless a change is queued behind it. Its toasts name the project, as they can outlive its
 * page.
 */
export function useReportEnabled(projectId: number) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  // A change can outlive the switch that made it (the toast's Undo, or the page moved on while it was on
  // its way): its failure then has no switch to show it, so it says why in a toast.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const mutation = useMutation({
    mutationKey: reportEnabledKey(projectId),
    // The project's changes go one after another, in the order they were made.
    scope: { id: `report-enabled-${projectId}` },
    // The name as the change starts, for its toasts after the page has moved on.
    onMutate: () => ({ name: projectName(qc, projectId) }),
    mutationFn: async (enabled: boolean) => {
      // The toast's Undo is not disabled by a Save: it goes after it, so the Save cannot undo it.
      await afterSave(qc, projectId)
      return patch<ReportSettingsView>(`/api/projects/${projectId}/report-settings`, { enabled })
    },
    onSuccess: (saved, enabled, context) => {
      // The answer is the settings now: the switch reads it at once, before the views read again.
      qc.setQueryData(['report-settings', projectId], saved)
      void refreshReports(qc, projectId)
      // Only the project's last change says how it went: with one queued behind it, "turned off" would not hold.
      if (!enabled && isLastChange(qc, projectId))
        toast(t('reportSwitch.turnedOff'), {
          duration: UNDO_MS,
          description: context?.name,
          action: { label: t('reportSwitch.undo'), onClick: () => mutation.mutate(true) },
        })
    },
    onError: (err, enabled, context) => {
      // As on success: with one queued behind it (a newer toast's Undo), the failure is no longer true.
      if (!mounted.current && isLastChange(qc, projectId))
        toast.error(
          `${enabled ? t('reportSwitch.failedOn') : t('reportSwitch.failedOff')} ${errorMessage(err, '')}`,
          { description: context?.name },
        )
    },
  })
  const set = (enabled: boolean) => {
    // Read from the cache, not the render: a double click comes before the controls are disabled.
    if (qc.isMutating({ mutationKey: reportEnabledKey(projectId) })) return
    mutation.mutate(enabled)
  }
  const { changing, changingTo, lastAskedAt } = useReportChange(projectId)
  // A failure is shown only while it is the project's last change: a later one, from any control (an older
  // toast's Undo made by a switch that has left the page too), is what was asked now, and a Retry would
  // undo it. Dropped then, so it does not come back once the later change leaves the cache.
  const { isError, submittedAt, reset } = mutation
  const failed = isError && submittedAt >= lastAskedAt
  useEffect(() => {
    if (isError && !failed) reset()
  }, [isError, failed, reset])
  // A Save on its way carries the on/off as it was: a change now would be undone when it lands.
  const saving = useIsMutating({ mutationKey: reportScheduleKey(projectId) }) > 0
  return { mutation, failed, set, saving, changing, changingTo }
}

/**
 * The report's on/off switch in the Report card's header, with its state in a word beside it. While a
 * change of the project is on its way (its own, Turn on's, or one made before the page left and came
 * back) the switch already shows it and takes no other; a refused change goes back,
 * with why beside it and a Retry. `autoFocus` puts keyboard focus on it once (the Daily page's
 * `?focus=report`), then `onFocused` says so.
 */
export function ReportSwitch({
  projectId,
  settings,
  autoFocus,
  onFocused,
}: {
  projectId: number
  settings: ReportSettingsView
  autoFocus?: boolean
  onFocused?: () => void
}) {
  const { t } = useTranslation()
  const { mutation, failed, set, saving, changing, changingTo } = useReportEnabled(projectId)
  const checked = changingTo ?? settings.enabled
  const ref = useRef<HTMLElement>(null)
  const focused = useRef(false)

  useEffect(() => {
    // Asked again once the last ask was dropped from the URL (the banner's link followed a second time).
    if (!autoFocus) {
      focused.current = false
      return
    }
    if (focused.current || !ref.current) return
    focused.current = true
    ref.current.scrollIntoView({ block: 'center' })
    ref.current.focus()
    onFocused?.()
  }, [autoFocus, onFocused])

  // A failure stops being true once the report is where it was asked to be (turned on elsewhere, say).
  const { isError, variables, reset } = mutation
  useEffect(() => {
    if (isError && variables === settings.enabled) reset()
  }, [isError, variables, settings.enabled, reset])

  return (
    <>
      {/* The whole row is the tap target (44 px tall); the state word says what the switch shows. */}
      <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-xs has-data-disabled:cursor-progress">
        <Switch
          ref={ref}
          aria-label={t('reportSwitch.label')}
          checked={checked}
          disabled={changing || saving}
          onCheckedChange={(on) => set(on)}
        />
        <span className={checked ? 'font-medium' : 'text-muted-foreground'}>
          {checked ? t('reportSwitch.on') : t('reportSwitch.off')}
        </span>
      </label>
      {failed && (
        <p role="alert" className="flex basis-full flex-wrap items-center gap-x-2 text-xs text-destructive">
          <span className="[overflow-wrap:anywhere]">
            {mutation.variables ? t('reportSwitch.failedOn') : t('reportSwitch.failedOff')}{' '}
            {errorMessage(mutation.error, '')}
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            pending={changing}
            onClick={() => {
              if (mutation.variables === undefined) return
              set(mutation.variables)
              // The Retry goes with its alert as it is asked: the switch, which shows the change, keeps the focus.
              ref.current?.focus()
            }}
          >
            {t('reportSwitch.retry')}
          </Button>
        </p>
      )}
    </>
  )
}

/**
 * The Turn on of a place that says the report is off (the Schedule section): the same change as the
 * switch, saving while any change of the project is on its way, and with its own failed state.
 */
export function TurnReportOn({ projectId }: { projectId: number }) {
  const { t } = useTranslation()
  const { mutation, failed, set, saving, changing } = useReportEnabled(projectId)
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        pending={changing || saving}
        onClick={() => set(true)}
      >
        {changing ? t('shift.saving') : t('reportSwitch.turnOn')}
      </Button>
      {failed && (
        <p role="alert" className="basis-full text-xs text-destructive [overflow-wrap:anywhere]">
          {t('reportSwitch.failedOn')} {errorMessage(mutation.error, '')}
        </p>
      )}
    </>
  )
}
