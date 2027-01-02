import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AppWindow, ExternalLink, Loader2, type LucideIcon, Play, RotateCw, Square } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { TFunction } from 'i18next'

import { InfoTip } from '#/components/InfoTip'
import { LogTail } from '#/components/LogTail'
import { openPreview } from '#/components/PreviewWindow'
import { Button, buttonVariants } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Tip } from '#/components/ui/tooltip'
import {
  errorMessage,
  patch,
  post,
  type LinkStopped,
  type ManagedPreview,
  type PreviewState,
} from '#/lib/api'
import { PREVIEW_LIMIT } from '#/lib/constants'
import { clock, clockOn, sinceClock } from '#/lib/format'
import { previewBrowserUrl, previewTab } from '#/lib/previewWindow'
import { buildingWords, failedReason, stoppedLine } from '#/lib/runReason'
import { useUnsaved } from '#/lib/unsaved'
import { cn } from '#/lib/utils'
import type { Settings } from '#/server/agents'

/**
 * The pieces of a preview row, shared by a ticket's Runs card and the project's Previews page: the
 * link and the buttons, whether the link answers, and what the board's own preview is doing.
 */

/** A preview the board is building or running (and so can stop). */
export const previewActive = (m: ManagedPreview | null | undefined) =>
  !!m && (m.status === 'building' || m.status === 'starting' || m.status === 'running')

/** The icon of a button that was pressed, turning until what it did is on the page. */
export const Pressed = ({ busy, icon: Icon }: { busy: boolean; icon: LucideIcon }) =>
  busy ? <Loader2 className="animate-spin" /> : <Icon />

/** A preview's own address, in a tab of the browser: an icon beside Open, and in words where it is the only way in. */
export function OpenInBrowser({ href, alone, testId }: { href: string; alone: boolean; testId?: string }) {
  const { t } = useTranslation()
  const link = (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      aria-label={alone ? undefined : t('runsCard.openBrowser')}
      className={buttonVariants({ size: alone ? 'sm' : 'icon-sm', variant: 'outline' })}
      data-testid={testId}
    >
      {alone && t('runsCard.openBrowser')} <ExternalLink />
    </a>
  )
  return alone ? link : <Tip content={t('runsCard.openBrowser')}>{link}</Tip>
}

/** Stop or Restart, of a preview or a job: an icon, named by its tooltip. */
export function RunAction({
  name,
  tip = name,
  icon,
  busy,
  disabled,
  onClick,
}: {
  name: string
  /** What it does, where its name does not say it all. */
  tip?: string
  icon: LucideIcon
  busy: boolean
  disabled: boolean
  onClick: () => void
}) {
  return (
    <Tip content={tip}>
      <Button variant="outline" size="icon-sm" aria-label={name} disabled={disabled} onClick={onClick}>
        <Pressed busy={busy} icon={icon} />
      </Button>
    </Tip>
  )
}

/**
 * Open a preview inside CrossBoard (the embedded window, PreviewWindow.tsx), Open in browser for a tab,
 * and Start, Stop and Restart the board's own preview of the workspace: Start only when none runs and the
 * board would start one (`cannotStart` null), Stop and Restart while it builds or runs. With `linkStop`
 * null (a link that answers, whose server the board may stop), a Stop of that server. Errors come up as a
 * toast. A link that cannot be embedded (one off this machine, a hosted page) gets Open in browser alone.
 */
export function PreviewActions({
  workspaceId,
  url,
  managed,
  cannotStart,
  linkStop,
  onChange,
  ticketId,
  ticketTitle,
  label,
}: {
  workspaceId: number
  url: string
  managed: ManagedPreview | null
  /** undefined until the board said. */
  cannotStart: string | null | undefined
  /** null: the board may stop the server behind the link; undefined or a reason: no Stop for it. */
  linkStop?: string | null
  /** Reads the row again: its buttons stay busy until that is done. */
  onChange: () => Promise<unknown>
  /** The ticket the preview belongs to, for the window's title, and the workspace and run under it. */
  ticketId?: number | null
  ticketTitle?: string
  label?: string
}) {
  const { t } = useTranslation()
  const action = useMutation({
    mutationFn: (what: 'start' | 'stop' | 'restart') =>
      post(`/api/workspaces/${workspaceId}/preview/${what}`),
    onSuccess: onChange,
    onError: (err) => toast.error(errorMessage(err)),
  })
  const stopLink = useMutation({
    mutationFn: () => post<LinkStopped>(`/api/workspaces/${workspaceId}/preview/stop-link`),
    onSuccess: (r) => {
      if (!r.freed) toast.warning(t('previews.stoppedStillListening', { port: r.port }))
      return onChange()
    },
    // Refused (it changed since the page looked): the toast says why, and the row asks again.
    onError: (err) => {
      toast.error(errorMessage(err))
      return onChange()
    },
  })
  const pressed = (what: 'start' | 'stop' | 'restart') => action.isPending && action.variables === what
  const active = previewActive(managed)
  // The board-run preview, when it is the one whose link the row shows (a workspace has several runs; the
  // board's `managed` is its first preview run, so a second one's link is just a link here): its run id
  // is what the window asks about, and its proxy and tailnet links are the ones to offer.
  const live = managed?.status === 'running' && managed.url === url ? managed : null
  const run = { url, proxyUrl: live?.proxyUrl ?? null, remoteUrl: live?.remoteUrl ?? null }
  const tab = previewTab({
    ticketId: ticketId ?? null,
    title: ticketTitle ?? t('runsSettings.typePreview'),
    workspaceId,
    runId: live?.runId ?? null,
    label: label ?? t('runsSettings.typePreview'),
    run,
  })
  const browser = previewBrowserUrl(run)
  return (
    <>
      {tab && (
        <Tip content={t('runsCard.openTip')}>
          <Button size="sm" data-testid="preview-open" onClick={() => openPreview(tab)}>
            <AppWindow /> {t('runsCard.open')}
          </Button>
        </Tip>
      )}
      {browser && <OpenInBrowser href={browser} alone={!tab} />}
      {!active && url && linkStop === null && (
        <RunAction
          name={t('runsCard.stop')}
          tip={t('previews.stopLinkTip')}
          icon={Square}
          busy={stopLink.isPending}
          disabled={stopLink.isPending}
          onClick={() => stopLink.mutate()}
        />
      )}
      {!active && cannotStart === null && (
        <Tip content={t('runsCard.startTipPreview')}>
          <Button
            variant="outline"
            size="sm"
            disabled={action.isPending}
            onClick={() => action.mutate('start')}
          >
            <Pressed busy={pressed('start')} icon={Play} /> {t('runsCard.start')}
          </Button>
        </Tip>
      )}
      {active && (
        <>
          <RunAction
            name={t('runsCard.stop')}
            icon={Square}
            busy={pressed('stop')}
            disabled={action.isPending}
            onClick={() => action.mutate('stop')}
          />
          <RunAction
            name={t('runsCard.restart')}
            tip={t('runsCard.restartTip')}
            icon={RotateCw}
            busy={pressed('restart')}
            disabled={action.isPending}
            onClick={() => action.mutate('restart')}
          />
        </>
      )}
    </>
  )
}

/**
 * Whether the link answers: Running or Not running once checked, Checking… until then, and Not
 * checked (with why) when the board did not check it. Nothing without a link.
 */
export function PreviewBadge({
  url,
  check,
  unchecked,
  about,
  dot = false,
  className,
}: {
  url: string
  check: PreviewState | null | undefined
  /** Why it was not checked: an error, or a link off this machine. */
  unchecked?: string | null
  /** Said on hover in place of when it answered: where the board runs it, or why it has no Stop. */
  about?: string
  /** The heading over the row says whether it runs: a dot, with the word on hover and for a screen reader. */
  dot?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  if (!url) return null
  const state = check
    ? check.running
      ? {
          label: t('runsCard.status.running'),
          title: about ?? t('previews.answered', { status: check.status, time: clock(check.checkedAt) }),
          className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
        }
      : {
          label: t('previews.notRunning'),
          title: t('previews.noAnswer', { time: clock(check.checkedAt) }),
          className: 'bg-muted text-muted-foreground',
        }
    : unchecked
      ? { label: t('previews.notChecked'), title: unchecked, className: 'bg-muted text-muted-foreground' }
      : {
          label: t('previews.checking'),
          title: t('previews.checkingTitle'),
          className: 'text-muted-foreground',
        }
  if (dot && check)
    return (
      <Tip content={state.title}>
        <span
          role="img"
          aria-label={state.label}
          tabIndex={0}
          className={cn(
            'inline-flex size-6 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring',
            className,
          )}
        >
          <span
            className={cn('size-2 rounded-full', check.running ? 'bg-emerald-500' : 'bg-muted-foreground/40')}
          />
        </span>
      </Tip>
    )
  return (
    <Tip content={state.title}>
      <span
        className={cn(
          'inline-flex shrink-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px]',
          state.className,
          className,
        )}
      >
        {check && <span className="size-1.5 rounded-full bg-current" />}
        {state.label}
      </span>
    </Tip>
  )
}

/** Where a run answers and since when: said on hover, on the word that says it runs. */
export function answersOn(s: Pick<ManagedPreview, 'port' | 'runningAt'>, t: TFunction): string {
  const where = t(s.port ? 'runsCard.onPort' : 'runsCard.runningPlain', { port: s.port })
  return s.runningAt ? where + t('runsCard.since', { since: sinceClock(s.runningAt) }) : where
}

/** A link to a log of the board's own preview of the workspace. */
export function PreviewLog({
  workspaceId,
  name,
  label,
}: {
  workspaceId: number
  name: 'build' | 'server'
  label: string
}) {
  return (
    <a
      href={`/api/workspaces/${workspaceId}/preview/log?name=${name}`}
      target="_blank"
      rel="noreferrer"
      className="text-xs text-muted-foreground underline hover:text-foreground"
    >
      {label}
    </a>
  )
}

/** What the board's own preview of the workspace is doing while it builds, and why it failed or stopped. Running says so itself. */
export function ManagedLine({ m, workspaceId }: { m: ManagedPreview; workspaceId: number }) {
  const { t } = useTranslation()
  const log = m.step === 'server' ? 'server' : 'build'
  if (m.status === 'running') return null
  if (m.status === 'building' || m.status === 'starting')
    return (
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3 animate-spin" />
        {buildingWords(m.step, t)}
        {m.written.includes(log) && (
          <>
            {' '}
            ·{' '}
            <PreviewLog
              workspaceId={workspaceId}
              name={log}
              label={t(log === 'server' ? 'runsCard.runLog' : 'runsCard.buildLog')}
            />
          </>
        )}
      </div>
    )
  if (m.status === 'failed')
    return (
      <div className="space-y-1 text-xs">
        <div className="text-destructive">
          {t('previews.failed', { reason: failedReason(m.reason ?? '', t) })}
          {m.tailLog && (
            <>
              {' '}
              ·{' '}
              <PreviewLog
                workspaceId={workspaceId}
                name={m.tailLog}
                label={t(m.tailLog === 'server' ? 'runsCard.runLog' : 'runsCard.buildLog')}
              />
            </>
          )}
        </div>
        {m.tail.length > 0 && (
          <LogTail
            lines={m.tail}
            label={t(m.tailLog === 'server' ? 'runsCard.runLog' : 'runsCard.buildLog')}
          />
        )}
      </div>
    )
  return (
    <div className="text-xs text-muted-foreground">
      {m.reason ? stoppedLine(m.reason, t) : t('runsCard.status.stopped')}
      {m.stoppedAt && ` (${clockOn(m.stoppedAt)})`}
    </div>
  )
}

/**
 * The preview limit, board-wide: how many previews the board builds or runs at once. Out of range or
 * not a whole number, the line beside it says what it takes, as beside the other numbers of Settings.
 */
export function PreviewLimitEditor({ id, limit, help }: { id: string; limit: number; help?: ReactNode }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [value, setValue] = useState(String(limit))
  // Saved here or changed elsewhere, the field follows; a number still being typed stays.
  const [from, setFrom] = useState(limit)
  if (from !== limit) {
    setFrom(limit)
    if (value === String(from)) setValue(String(limit))
  }
  const wanted = Number(value)
  const valid = Number.isInteger(wanted) && wanted >= PREVIEW_LIMIT.min && wanted <= PREVIEW_LIMIT.max
  const dirty = valid && value !== String(limit)
  const save = useMutation({
    mutationFn: () => patch<Settings>('/api/settings', { previewLimit: wanted }),
    onSuccess: (s) => {
      qc.setQueryData(['settings'], s)
      void qc.invalidateQueries({ queryKey: ['previews'] })
      toast.success(t('common.saved'))
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  useUnsaved(t('previewLimit.label'), value !== String(limit) && !save.isPending)
  return (
    <form
      noValidate
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (dirty && !save.isPending) save.mutate()
      }}
    >
      <span className="flex items-center gap-1.5">
        <Label htmlFor={id} className="text-xs whitespace-nowrap">
          {t('previewLimit.label')}
        </Label>
        {help !== undefined && (
          <InfoTip label={t('infoTip.about', { name: t('previewLimit.label') })} text={help} />
        )}
      </span>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={PREVIEW_LIMIT.min}
        max={PREVIEW_LIMIT.max}
        step={1}
        value={value}
        aria-invalid={!valid}
        onChange={(e) => setValue(e.target.value)}
        className="w-20"
      />
      <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
        {save.isPending ? t('previewLimit.saving') : t('connect.save')}
      </Button>
      <span className="text-xs text-destructive" aria-live="polite">
        {!valid && t('projectSettings.stall.invalid', PREVIEW_LIMIT)}
      </span>
    </form>
  )
}
