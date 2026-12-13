import { type QueryClient, useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { refreshReports } from '#/components/daily/refresh'
import { Button } from '#/components/ui/button'
import { Switch } from '#/components/ui/switch'
import { errorMessage, patch, type ReportSettingsView } from '#/lib/api'

/** How long the Undo of turning the report off stays offered. */
const UNDO_MS = 8_000

/** The on/off change of one project: another project's page starts with none pending or failed. */
export const reportEnabledKey = (projectId: number) => ['report-enabled', projectId] as const

/** The Schedule section's Save of one project: it carries the stored on/off, so no change while it is on its way. */
export const reportScheduleKey = (projectId: number) => ['report-schedule', projectId] as const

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
 * stored and comes back when the report is turned on again. One change at a time: a second one while
 * the first is on its way is dropped, and one made while a Schedule Save is on its way goes after it.
 * Turning off offers Undo.
 */
export function useReportEnabled(projectId: number) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const sending = useRef(false)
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
    mutationFn: async (enabled: boolean) => {
      // The toast's Undo is not disabled by a Save: it goes after it, so the Save cannot undo it.
      await afterSave(qc, projectId)
      return patch<ReportSettingsView>(`/api/projects/${projectId}/report-settings`, { enabled })
    },
    onSuccess: (saved, enabled) => {
      // The answer is the settings now: the switch reads it at once, before the views read again.
      qc.setQueryData(['report-settings', projectId], saved)
      refreshReports(qc, projectId)
      if (!enabled)
        toast(t('reportSwitch.turnedOff'), {
          duration: UNDO_MS,
          action: { label: t('reportSwitch.undo'), onClick: () => set(true) },
        })
    },
    onError: (err, enabled) => {
      if (!mounted.current)
        toast.error(
          `${enabled ? t('reportSwitch.failedOn') : t('reportSwitch.failedOff')} ${errorMessage(err, '')}`,
        )
    },
    onSettled: () => {
      sending.current = false
    },
  })
  const set = (enabled: boolean) => {
    if (sending.current) return
    sending.current = true
    mutation.mutate(enabled)
  }
  // A Save on its way carries the on/off as it was: a change now would be undone when it lands.
  const saving = useIsMutating({ mutationKey: reportScheduleKey(projectId) }) > 0
  return { mutation, set, saving }
}

/**
 * The report's on/off switch in the Report card's header, with its state in a word beside it. While a
 * change is on its way the switch already shows it and takes no other; a refused change goes back,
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
  const { mutation, set, saving } = useReportEnabled(projectId)
  const checked = mutation.isPending ? mutation.variables : settings.enabled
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
          disabled={mutation.isPending || saving}
          onCheckedChange={(on) => set(on)}
        />
        <span className={checked ? 'font-medium' : 'text-muted-foreground'}>
          {checked ? t('reportSwitch.on') : t('reportSwitch.off')}
        </span>
      </label>
      {mutation.isError && (
        <p role="alert" className="flex basis-full flex-wrap items-center gap-x-2 text-xs text-destructive">
          <span className="[overflow-wrap:anywhere]">
            {mutation.variables ? t('reportSwitch.failedOn') : t('reportSwitch.failedOff')}{' '}
            {errorMessage(mutation.error, '')}
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => mutation.variables !== undefined && set(mutation.variables)}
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
 * switch, with its own saving and failed states.
 */
export function TurnReportOn({ projectId }: { projectId: number }) {
  const { t } = useTranslation()
  const { mutation, set, saving } = useReportEnabled(projectId)
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={mutation.isPending || saving}
        onClick={() => set(true)}
      >
        {mutation.isPending ? t('shift.saving') : t('reportSwitch.turnOn')}
      </Button>
      {mutation.isError && (
        <p role="alert" className="basis-full text-xs text-destructive [overflow-wrap:anywhere]">
          {t('reportSwitch.failedOn')} {errorMessage(mutation.error, '')}
        </p>
      )}
    </>
  )
}
