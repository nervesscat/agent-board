import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bug, Eye } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { InfoTip } from '#/components/InfoTip'
import { TitleTip } from '#/components/TitleTip'
import { Button } from '#/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog'
import { Skeleton } from '#/components/ui/skeleton'
import { Switch } from '#/components/ui/switch'
import { Tip } from '#/components/ui/tooltip'
import { errorMessage, get, patch, post } from '#/lib/api'
import { isRemoteDesktop } from '#/lib/desktopMode'
import type { Report } from '../../desktop/app/reports.mjs'
import type { ReportsSettings as Settings } from '#/server/bugReports'

/**
 * The bug and crash reports section of the Board settings (README: "Bug and crash reports"), for the human only.
 * The switch sends crashes of this board when on; the eye shows the exact body a report would carry; the bug
 * button writes what happened and sends it, and sending turns nothing on.
 */
export function ReportsSettings() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const query = useQuery({
    queryKey: ['reports-settings'],
    queryFn: () => get<Settings>('/api/reports/settings'),
  })
  const [previewOpen, setPreviewOpen] = useState(false)
  const [bugOpen, setBugOpen] = useState(false)
  const save = useMutation({
    mutationFn: (enabled: boolean) => patch<Settings>('/api/reports/settings', { enabled }),
    // The switch shows the change at once, and goes back if the board refuses it (GR-8).
    onMutate: async (enabled: boolean) => {
      await qc.cancelQueries({ queryKey: ['reports-settings'] })
      const previous = qc.getQueryData<Settings>(['reports-settings'])
      if (previous) qc.setQueryData(['reports-settings'], { ...previous, enabled })
      return { previous }
    },
    onSuccess: (s) => {
      qc.setQueryData(['reports-settings'], s)
      toast.success(t('common.saved'))
    },
    onError: (err, _enabled, context) => {
      if (context?.previous) qc.setQueryData(['reports-settings'], context.previous)
      toast.error(errorMessage(err))
    },
  })
  // A failed read says so, with a way to read again; the section stays, so the page never loses it.
  if (query.isError && !query.data)
    return (
      <section id="reports" className="scroll-mt-16 space-y-2">
        <h2 className="text-sm font-medium">{t('settings.board.reports.title')}</h2>
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(query.error)}
        </p>
        <Button variant="outline" size="sm" onClick={() => query.refetch()}>
          {t('settings.board.reports.retry')}
        </Button>
      </section>
    )
  // While the settings load, the section keeps its heading and says in words what it waits for.
  if (!query.data)
    return (
      <section id="reports" className="scroll-mt-16 space-y-2">
        <h2 className="text-sm font-medium">{t('settings.board.reports.title')}</h2>
        <p role="status" className="text-sm text-muted-foreground">
          {t('loading.reportSettings')}
        </p>
      </section>
    )
  const s = query.data
  return (
    <section id="reports" className="scroll-mt-16 space-y-2">
      <TitleTip
        heading={t('settings.board.reports.title')}
        about={t('settings.board.reports.text')}
        className="text-sm font-medium"
      />
      <RemoteDesktopNote />
      <div className="flex items-center justify-between gap-3 py-1">
        <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
          <span>{t('settings.board.reports.switch')}</span>
          <InfoTip label={t('settings.board.reports.aboutTitle')} text={t('settings.board.reports.about')} />
        </span>
        {/* The state word beside the switch says what it shows (GR-25). */}
        <span className="flex shrink-0 items-center gap-2 text-xs" data-testid="reports-switch">
          <span className={s.enabled ? 'font-medium' : 'text-muted-foreground'}>
            {s.enabled ? t('reportSwitch.on') : t('reportSwitch.off')}
          </span>
          <Switch
            aria-label={t('settings.board.reports.switch')}
            checked={s.enabled}
            disabled={!s.configured || save.isPending}
            onCheckedChange={(on) => save.mutate(on)}
          />
        </span>
      </div>
      {!s.configured && (
        <p role="alert" className="text-sm text-destructive">
          {t('settings.board.reports.notConfigured')}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Tip content={t('settings.board.reports.preview')}>
          <Button
            variant="outline"
            size="icon"
            aria-label={t('settings.board.reports.preview')}
            onClick={() => setPreviewOpen(true)}
          >
            <Eye />
          </Button>
        </Tip>
        <Tip content={t('settings.board.reports.report')}>
          <Button
            variant="outline"
            size="icon"
            aria-label={t('settings.board.reports.report')}
            onClick={() => setBugOpen(true)}
          >
            <Bug />
          </Button>
        </Tip>
      </div>
      <PreviewDialog open={previewOpen} onOpenChange={setPreviewOpen} />
      <ReportBugDialog open={bugOpen} onOpenChange={setBugOpen} configured={s.configured} />
    </section>
  )
}

/**
 * The line that says where this desktop app's own crash reports are switched on, shown only in the desktop app's
 * remote mode. It is read after the first render, so the server's HTML and the first paint of the page agree.
 */
function RemoteDesktopNote() {
  const { t } = useTranslation()
  const [remote, setRemote] = useState(false)
  useEffect(() => setRemote(isRemoteDesktop()), [])
  if (!remote) return null
  return <p className="text-sm text-muted-foreground">{t('settings.board.reports.remoteDesktop')}</p>
}

/** The text as it is typed, held back until the typing pauses (the preview asks the board only then). */
function useDebounced<T>(value: T, ms: number): T {
  const [held, setHeld] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setHeld(value), ms)
    return () => clearTimeout(id)
  }, [value, ms])
  return held
}

/** The exact body a report carries, as the board would send it: nothing is sent by looking. A skeleton until it comes. */
function ReportBody({ body }: { body: Report | undefined }) {
  if (!body) return <Skeleton className="h-48 w-full rounded-md" />
  return (
    <pre className="max-h-[50vh] overflow-auto rounded-md border bg-muted/40 p-3 text-xs break-words whitespace-pre-wrap">
      {JSON.stringify(body, null, 2)}
    </pre>
  )
}

function PreviewDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation()
  const preview = useQuery({
    queryKey: ['reports-preview'],
    queryFn: () => post<Report>('/api/reports/preview', {}),
    enabled: open,
    staleTime: 0,
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('settings.board.reports.previewTitle')}</DialogTitle>
          <DialogDescription>{t('settings.board.reports.previewText')}</DialogDescription>
        </DialogHeader>
        {preview.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage(preview.error)}
          </p>
        ) : (
          <ReportBody body={preview.data} />
        )}
      </DialogContent>
    </Dialog>
  )
}

/** The most characters a report's message may have: the board's limit on POST /api/reports/bug, counted trimmed. */
const MESSAGE_MAX = 2000

/**
 * Report a bug: what the person wrote, the exact body that goes with it, and Send. Sending is their explicit
 * action for this one report; the switch in Settings is not changed by it.
 */
function ReportBugDialog({
  open,
  onOpenChange,
  configured,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  configured: boolean
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  // The draft lives with the page: closing the dialog by accident does not lose what was written.
  const [title, setTitle] = useState('')
  const [message, setMessage] = useState('')
  const [showBody, setShowBody] = useState(false)
  const [empty, setEmpty] = useState(false)
  // Set from the press until its send settles: a second press in the same moment sends nothing.
  const sending = useRef(false)
  const debounced = useDebounced(message.trim(), 250)
  const preview = useQuery({
    queryKey: ['reports-preview', debounced, title],
    queryFn: () =>
      post<Report>('/api/reports/preview', { kind: 'bug', message: debounced, title: title.trim() }),
    enabled: open && showBody && debounced !== '',
    staleTime: 0,
  })
  const send = useMutation({
    mutationFn: (sent: { title: string; message: string }) =>
      post<{ state: 'sent' | 'queued' }>('/api/reports/bug', {
        title: sent.title,
        message: sent.message.trim(),
      }),
    onSuccess: ({ state }, sent) => {
      qc.invalidateQueries({ queryKey: ['reports-settings'] })
      toast.success(state === 'sent' ? t('settings.board.reports.sent') : t('settings.board.reports.queued'))
      // What was typed while the send was pending was not sent: it stays in the draft.
      setTitle((now) => (now === sent.title ? '' : now))
      setMessage((now) => (now === sent.message ? '' : now))
      onOpenChange(false)
    },
  })
  const failure = send.isError ? errorMessage(send.error) : null
  const length = message.trim().length
  const tooLong = length > MESSAGE_MAX
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (message.trim() === '') {
              setEmpty(true)
              return
            }
            if (tooLong || sending.current) return
            sending.current = true
            send.mutate(
              { title, message },
              {
                onSettled: () => {
                  sending.current = false
                },
              },
            )
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('settings.board.reports.bugTitle')}</DialogTitle>
            <DialogDescription>{t('settings.board.reports.bugText')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <label htmlFor="report-bug-message" className="text-sm font-medium">
              {t('settings.board.reports.bugMessage')}
            </label>
            <textarea
              id="report-bug-message"
              rows={5}
              required
              aria-invalid={(empty && message.trim() === '') || tooLong ? true : undefined}
              aria-describedby={
                empty && message.trim() === '' ? 'report-bug-empty' : tooLong ? 'report-bug-long' : undefined
              }
              value={message}
              onChange={(e) => {
                setMessage(e.target.value)
                if (e.target.value.trim() !== '') setEmpty(false)
              }}
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
            />
            {empty && message.trim() === '' && (
              <p id="report-bug-empty" role="alert" className="text-sm text-destructive">
                {t('settings.board.reports.bugEmpty')}
              </p>
            )}
            <p
              className={`text-right text-xs tabular-nums ${tooLong ? 'text-destructive' : 'text-muted-foreground'}`}
            >
              {length} / {MESSAGE_MAX}
            </p>
            {tooLong && (
              <p id="report-bug-long" role="alert" className="text-sm text-destructive">
                {t('settings.board.reports.bugTooLong', { max: MESSAGE_MAX })}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <label htmlFor="report-bug-title" className="text-sm font-medium">
              {t('settings.board.reports.bugTitleField')}
            </label>
            <input
              id="report-bug-title"
              value={title}
              maxLength={200}
              onChange={(e) => setTitle(e.target.value)}
              className="h-9 w-full rounded-md border bg-background px-3 text-sm"
            />
          </div>
          <details
            open={showBody}
            onToggle={(e) => setShowBody((e.target as HTMLDetailsElement).open)}
            className="text-sm"
          >
            <summary className="cursor-pointer text-muted-foreground">
              {t('settings.board.reports.bugPreview')}
            </summary>
            <div className="mt-2">
              {preview.isError ? (
                <p role="alert" className="text-sm text-destructive">
                  {errorMessage(preview.error)}
                </p>
              ) : (
                <ReportBody body={preview.data} />
              )}
            </div>
          </details>
          {!configured && (
            <p role="alert" className="text-sm text-destructive">
              {t('settings.board.reports.notConfigured')}
            </p>
          )}
          {failure && (
            <p role="alert" className="text-sm text-destructive">
              {t('settings.board.reports.bugFailed', { error: failure })}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!configured || send.isPending || tooLong}>
              {send.isPending ? t('settings.board.reports.bugSending') : t('settings.board.reports.bugSend')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
