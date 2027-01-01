import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { History, Paperclip, Pencil } from 'lucide-react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Actor } from '#/components/Actor'
import { Attachments } from '#/components/Attachments'
import { useDiscardChanges } from '#/components/DiscardChanges'
import { DelayedLoading, SkeletonCard, SkeletonText } from '#/components/Loading'
import { Markdown } from '#/components/Markdown'
import { PendingFiles, UnsentFiles, useFileDrop } from '#/components/PendingFiles'
import { RichEditor } from '#/components/RichEditor'
import { GenerateReportButton } from '#/components/daily/GenerateReportButton'
import { ReportSwitch } from '#/components/daily/ReportSwitch'
import { refreshReports } from '#/components/daily/refresh'
import { REPORT_STATUS, statusLabel } from '#/components/daily/status'
import { Button } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'
import {
  errorMessage,
  get,
  post,
  uploadAll,
  type ReportList,
  type ReportPeriod,
  type ReportSettingsView,
  type ReportView,
} from '#/lib/api'
import type { ReportFormat } from '#/lib/constants'
import { hasDraft, useDraft } from '#/lib/draft'
import { clockOn, dayName, stamp } from '#/lib/format'
import { periodLabel, type TrackedCadence } from '#/lib/reports'
import { cn } from '#/lib/utils'

/**
 * The report of the period holding the day on show: its latest version (text, or the file in the
 * gallery), the earlier ones on demand, and a form to post a new one; claude can write it too. Its
 * header holds the report's on/off switch (`focusSwitch` puts keyboard focus on it once).
 */
export function ReportCard({
  projectId,
  date,
  focusSwitch,
  onSwitchFocused,
}: {
  projectId: number
  date: string
  focusSwitch?: boolean
  onSwitchFocused?: () => void
}) {
  const { t } = useTranslation()
  const { data: settings, error: settingsError } = useQuery({
    queryKey: ['report-settings', projectId],
    queryFn: () => get<ReportSettingsView>(`/api/projects/${projectId}/report-settings`),
  })
  const {
    data: list,
    error: listError,
    isPlaceholderData,
  } = useQuery({
    queryKey: ['reports', projectId, 'card', date],
    queryFn: () => get<ReportList>(`/api/projects/${projectId}/reports?from=${date}&to=${date}`),
    // A period turns red when its due time passes, without anyone posting; while claude writes the
    // report, its arrival is waited for closely.
    // Another day's report stays (dimmed) until this one's arrives; another project's never does.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === projectId ? keepPreviousData(previous) : undefined,
    refetchInterval: (q) => (q.state.data?.generating ? 2_000 : 60_000),
  })

  if (!settings)
    return settingsError ? null : (
      <DelayedLoading label={t('loading.report')}>
        <SkeletonCard lines={5} className="min-w-0" />
      </DelayedLoading>
    )
  const cadence = settings.enabled ? settings.cadence : null
  const period = cadence ? (list?.periods[0] ?? null) : null

  return (
    <section
      className={cn(
        'relative min-w-0 rounded-lg border',
        // Off, it is the switch alone: a line as tall as the settings' under it.
        cadence ? 'p-4' : 'px-4',
        isPlaceholderData && 'opacity-60 transition-opacity',
      )}
      aria-label={t('reportCard.region')}
      aria-busy={isPlaceholderData || undefined}
    >
      {/* pr-9 keeps the header's line clear of the history button, floating in the card's top-right. */}
      <div
        className={cn(
          'flex flex-wrap items-center gap-x-3 gap-y-1',
          cadence && 'mb-2',
          period && period.versions > 1 && 'pr-9',
        )}
      >
        {/* The title and the switch stay together on one line when the header wraps; a failed change
            says so under them. */}
        <div className="flex flex-wrap items-center gap-x-3">
          <h2 className="text-sm font-medium">{t('reportCard.title')}</h2>
          <ReportSwitch
            projectId={projectId}
            settings={settings}
            autoFocus={focusSwitch}
            onFocused={onSwitchFocused}
          />
        </div>
        {/* When it is due is under Report settings, right below. Off, there is nothing to write. */}
        {settings.enabled && (
          <div className="ml-auto">
            <GenerateReportButton projectId={projectId} period={period?.period ?? null} list={list} />
          </div>
        )}
      </div>
      {!cadence ? null : !list || (isPlaceholderData && !period) ? (
        !listError && (
          <DelayedLoading label={t('loading.report')}>
            <SkeletonText lines={4} />
          </DelayedLoading>
        )
      ) : period ? (
        <PeriodReport
          key={period.period}
          projectId={projectId}
          period={period}
          cadence={cadence}
          format={settings.format}
        />
      ) : (
        <p className="text-sm text-muted-foreground">{t('reportCard.notAsked', { date: dayName(date) })}</p>
      )}
    </section>
  )
}

/** One period: its report (and the earlier versions on demand), and a form to post one. */
function PeriodReport({
  projectId,
  period,
  cadence,
  format,
}: {
  projectId: number
  period: ReportPeriod
  cadence: TrackedCadence
  format: ReportFormat
}) {
  const { t } = useTranslation()
  const label = periodLabel(cadence, period.period, undefined, t)
  const qc = useQueryClient()
  const draft = `report.${projectId}.${period.period}`
  // A report left half written is open again on the next visit, with no focus of its own.
  const [writing, setWriting] = useState<false | 'asked' | 'kept'>(() => hasDraft(draft) && 'kept')
  const [history, setHistory] = useState(false)
  const { report } = period
  const { data: versions } = useQuery({
    queryKey: ['reports', projectId, 'versions', period.period],
    queryFn: () => get<ReportView[]>(`/api/projects/${projectId}/reports/${period.period}`),
    enabled: history,
  })
  const status = REPORT_STATUS[period.status]

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <span className="font-medium">{label}</span>
        <span className={cn('text-xs', status.text)}>{statusLabel(period.status, t)}</span>
        {!report && (
          <span className="text-xs text-muted-foreground">
            {/* Beside its own day the hour is enough; a week's report is due on one of its days. */}
            {t('reportCard.due', { date: clockOn(period.due, `${period.period}T00:00:00`) })}
          </span>
        )}
        {!writing && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="ml-auto"
            onClick={() => setWriting('asked')}
          >
            <Pencil data-icon="inline-start" /> {report ? t('reportCard.replace') : t('reportCard.post')}
          </Button>
        )}
      </div>
      {report && <ReportBody report={report} />}
      {period.versions > 1 && (
        <div>
          {/* The card's section is the positioned ancestor: it floats in the card's top-right, on the header's line. */}
          <Tip content={t('reportCard.history', { count: period.versions - 1 })}>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="absolute top-6 right-2.5 text-muted-foreground"
              aria-expanded={history}
              aria-label={t('reportCard.history', { count: period.versions - 1 })}
              onClick={() => setHistory(!history)}
            >
              <History />
            </Button>
          </Tip>
          {history && (
            <ol className="mt-2 space-y-4 border-l pl-3" aria-label={t('reportCard.earlier')}>
              {(versions ?? []).slice(1).map((v, i, earlier) => (
                <li key={v.id}>
                  <ReportBody report={v} note={t('reportCard.version', { n: earlier.length - i })} />
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
      {writing && (
        <PostReport
          projectId={projectId}
          period={period}
          label={label}
          format={format}
          draft={draft}
          autoFocus={writing === 'asked'}
          onCancel={() => setWriting(false)}
          onPosted={async () => {
            await refreshReports(qc, projectId)
            setWriting(false)
          }}
        />
      )}
    </div>
  )
}

/** One version: who wrote it and when (and `note`, e.g. which version it is), then the report. */
function ReportBody({ report, note }: { report: ReportView; note?: string }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">
        <Actor name={report.author} /> · {stamp(report.createdAt)}
        {note && ` · ${note}`}
      </div>
      {report.body && <Markdown className="mt-2.5">{report.body}</Markdown>}
      <Attachments items={report.attachments} />
    </div>
  )
}

/** Text and/or files for a period; a file project needs a file. Posting again adds a newer version. */
function PostReport({
  projectId,
  period,
  label,
  format,
  draft,
  autoFocus,
  onCancel,
  onPosted,
}: {
  projectId: number
  period: ReportPeriod
  label: string
  format: ReportFormat
  /** Where its text is kept until it is posted or discarded. */
  draft: string
  autoFocus: boolean
  onCancel: () => void
  onPosted: () => Promise<void>
}) {
  const { t } = useTranslation()
  const [body, setBody] = useDraft(draft)
  const [files, setFiles] = useState<File[]>([])
  const fileInput = useRef<HTMLInputElement>(null)
  const drop = useFileDrop((added) => setFiles((prev) => [...prev, ...added]))
  const send = useMutation({
    mutationFn: async () => {
      const attachmentIds = await uploadAll(files)
      return post(`/api/projects/${projectId}/reports`, { period: period.period, body, attachmentIds })
    },
    onSuccess: async () => {
      await onPosted()
      setBody('')
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const ready = format === 'file' ? files.length > 0 : Boolean(body.trim() || files.length)
  const submit = () => ready && !send.isPending && send.mutate()
  const written = Boolean(body.trim() || files.length)
  const { cancel, question } = useDiscardChanges(
    written && !send.isPending,
    () => {
      setBody('')
      onCancel()
    },
    { why: t('discardChanges.report'), leaving: false },
  )

  return (
    <form
      {...drop.props}
      className={cn('space-y-2 rounded-lg border p-3', drop.className)}
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <RichEditor
        value={body}
        onChange={setBody}
        onFiles={(added) => setFiles((prev) => [...prev, ...added])}
        onAttach={() => fileInput.current?.click()}
        onSubmit={submit}
        onCancel={cancel}
        autoFocus={autoFocus}
        label={t('reportCard.forLabel', { label })}
        placeholder={format === 'file' ? t('reportCard.placeholderFile') : t('reportCard.placeholderText')}
      />
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            setFiles([...files, ...Array.from(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
        {/* A project whose reports are files: picking one is the task, so it is a button with a word. */}
        {format === 'file' && (
          <Button type="button" variant="ghost" size="sm" onClick={() => fileInput.current?.click()}>
            <Paperclip data-icon="inline-start" /> {t('reportCard.attach')}
          </Button>
        )}
        <PendingFiles files={files} onChange={setFiles} />
        <UnsentFiles files={send.isPending ? [] : files} drop={() => setFiles([])} />
        <div className="ml-auto flex gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={cancel}>
            {t('common.cancel')}
          </Button>
          {/* On a wrapper: without the file the button is disabled, and its tooltip says why. */}
          <Tip content={format === 'file' && !files.length ? t('reportCard.attachFirst') : undefined}>
            <span className="inline-flex">
              <Button type="submit" size="sm" disabled={!ready || send.isPending}>
                {send.isPending
                  ? t('reportCard.posting')
                  : period.report
                    ? t('reportCard.replaceButton')
                    : t('reportCard.postButton')}
              </Button>
            </span>
          </Tip>
        </div>
      </div>
      {question}
    </form>
  )
}
