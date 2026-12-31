import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { AnalogClock } from '#/components/AnalogClock'
import { InfoTip } from '#/components/InfoTip'
import { NotifyMe } from '#/components/ReportDueBanner'
import { refreshReports } from '#/components/daily/refresh'
import { reportScheduleKey, TurnReportOn, useReportChange } from '#/components/daily/ReportSwitch'
import { Button } from '#/components/ui/button'
import { Checkbox } from '#/components/ui/checkbox'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/components/ui/select'
import { errorMessage, patch, type ReportSettingsView } from '#/lib/api'
import type { ReportCadence } from '#/lib/constants'
import { weekdayName, weekdayShort } from '#/lib/reports'
import { useUnsaved } from '#/lib/unsaved'
import { cn } from '#/lib/utils'

const DAYS = [1, 2, 3, 4, 5, 6, 7]

/**
 * When the report is due: how often (a weekly one on which day), the shift whose end it is due at,
 * the days a daily one is asked for, and how long before the end the board starts reminding. Kept on
 * Save, which never turns the report on or off. While the report is off the schedule is kept and still
 * editable, but says it is not used, with a Turn on.
 */
export function ShiftSettings({ projectId, settings }: { projectId: number; settings: ReportSettingsView }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const workdaysLabel = useId()
  const CADENCES: Record<ReportCadence, string> = {
    daily: t('shift.cadence.daily'),
    weekly: t('shift.cadence.weekly'),
  }
  const WEEKDAY_ITEMS = Object.fromEntries(DAYS.map((d) => [String(d), weekdayName(d, t)]))
  const [cadence, setCadence] = useState<ReportCadence>(settings.cadence)
  const [weekday, setWeekday] = useState(String(settings.weekday))
  const [shiftStart, setShiftStart] = useState(settings.shiftStart)
  const [shiftEnd, setShiftEnd] = useState(settings.shiftEnd)
  const [workdays, setWorkdays] = useState(settings.workdays)
  const [alert, setAlert] = useState(String(settings.alertMinutes))

  const next = {
    cadence,
    weekday: Number(weekday),
    shiftStart,
    shiftEnd,
    workdays: [...workdays].sort((a, b) => a - b),
    alertMinutes: Number(alert),
  }
  const badAlert = !/^\d+$/.test(alert) || next.alertMinutes > 720
  const problem =
    shiftEnd <= shiftStart
      ? t('shift.badOrder')
      : !workdays.length
        ? t('shift.noWorkday')
        : badAlert
          ? t('shift.badAlert')
          : null
  const changed =
    next.cadence !== settings.cadence ||
    next.weekday !== settings.weekday ||
    next.shiftStart !== settings.shiftStart ||
    next.shiftEnd !== settings.shiftEnd ||
    next.workdays.join() !== settings.workdays.join() ||
    next.alertMinutes !== settings.alertMinutes
  // Save carries the stored on/off: while a switch is on its way that value is about to be stale.
  const switching = useReportChange(projectId).changing
  const save = useMutation({
    mutationKey: reportScheduleKey(projectId),
    // On/off as stored goes with it: a cadence alone would turn the report on.
    mutationFn: () =>
      patch(`/api/projects/${projectId}/report-settings`, { ...next, enabled: settings.enabled }),
    // Saving until the page has read it: the schedule on screen is the stored one again.
    onSuccess: () => refreshReports(qc, projectId),
    onError: (err) => toast.error(errorMessage(err)),
  })
  useUnsaved(t('shift.schedule'), changed && !save.isPending)

  return (
    <div role="group" aria-label={t('shift.schedule')} className="space-y-4">
      <h3 className="text-sm font-medium">{t('shift.schedule')}</h3>
      {!settings.enabled && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-dashed bg-muted/50 px-3 py-2 text-sm">
          <p className="mr-auto">{t('reportSwitch.notice')}</p>
          <TurnReportOn projectId={projectId} />
        </div>
      )}
      {/* A form, so Enter in a field saves, as in the other settings. */}
      <form
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending && !switching) save.mutate()
        }}
      >
        {/* Muted while off by its background and border, never by fading the text. */}
        <div
          data-testid="schedule-fields"
          data-muted={!settings.enabled || undefined}
          className={cn('space-y-4', !settings.enabled && 'rounded-md border border-dashed bg-muted/30 p-3')}
        >
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-1.5">
                <Label htmlFor="report-cadence" className="text-xs">
                  {t('shift.due')}
                </Label>
                <InfoTip
                  label={t('infoTip.about', { name: t('shift.due') })}
                  text={cadence === 'weekly' ? t('shift.hintWeekly') : t('shift.hintDaily')}
                />
              </div>
              <Select value={cadence} onValueChange={(v) => setCadence(v as ReportCadence)} items={CADENCES}>
                <SelectTrigger id="report-cadence" size="sm" className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(CADENCES).map(([k, v]) => (
                    <SelectItem key={k} value={k}>
                      {v}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {cadence === 'weekly' && (
              <div className="space-y-1">
                <Label htmlFor="report-weekday" className="text-xs">
                  {t('shift.weekdayLabel')}
                </Label>
                <Select value={weekday} onValueChange={(v) => setWeekday(v as string)} items={WEEKDAY_ITEMS}>
                  <SelectTrigger id="report-weekday" size="sm" className="w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(WEEKDAY_ITEMS).map(([k, v]) => (
                      <SelectItem key={k} value={k}>
                        {v}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-x-8 gap-y-4">
            <AnalogClock label={t('shift.start')} value={shiftStart} onChange={setShiftStart} />
            <AnalogClock label={t('shift.end')} value={shiftEnd} onChange={setShiftEnd} />
          </div>

          {/* The group is named by its label alone: the info icon's own name is not part of it. */}
          <fieldset aria-labelledby={workdaysLabel} className="space-y-1.5">
            <legend className="text-xs font-medium">
              <span className="inline-flex items-center gap-1.5">
                <span id={workdaysLabel}>{t('shift.workdays')}</span>
                <InfoTip
                  label={t('infoTip.about', { name: t('shift.workdays') })}
                  text={t('shift.workdaysHint')}
                />
              </span>
            </legend>
            <div className="flex flex-wrap gap-x-3 gap-y-2">
              {DAYS.map((day) => {
                const name = weekdayName(day, t)
                return (
                  <label key={day} className="flex min-h-7 items-center gap-1.5 text-sm">
                    <Checkbox
                      aria-label={name}
                      checked={workdays.includes(day)}
                      onCheckedChange={(on) =>
                        setWorkdays(on ? [...workdays, day] : workdays.filter((d) => d !== day))
                      }
                    />
                    <span aria-hidden>{weekdayShort(day, t)}</span>
                  </label>
                )
              })}
            </div>
          </fieldset>

          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor="report-alert-minutes" className="text-xs">
                {t('shift.remind')}
              </Label>
              <Input
                id="report-alert-minutes"
                type="number"
                inputMode="numeric"
                min={0}
                max={720}
                step={5}
                value={alert}
                aria-invalid={badAlert || undefined}
                onChange={(e) => setAlert(e.target.value)}
                className="w-24"
              />
            </div>
            <NotifyMe />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-3">
          {problem && (
            <p role="alert" className="mr-auto text-xs text-destructive">
              {problem}
            </p>
          )}
          <Button
            type="submit"
            size="sm"
            disabled={!changed || Boolean(problem)}
            pending={save.isPending || switching}
          >
            {save.isPending ? t('shift.saving') : t('shift.save')}
          </Button>
        </div>
      </form>
    </div>
  )
}
