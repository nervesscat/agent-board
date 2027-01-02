import { useMutation, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Play, RotateCw } from 'lucide-react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { FoldSummary } from '#/components/FoldSummary'
import { InfoTip } from '#/components/InfoTip'
import { LogTail } from '#/components/LogTail'
import { Button } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'
import { errorMessage, get, post, type TicketFull, type TicketResume, type TicketResumeRow } from '#/lib/api'
import { ago, stamp } from '#/lib/format'
import { projectTabSearch } from '#/lib/settingsTabs'

/**
 * The ticket's Resume card: what the board did to continue the ticket's work after the human's answer or
 * move (src/server/resume.ts): the state, when, why it was skipped or failed, and Retry. What it ran with (the
 * template or the command, the model and why that one, the session) is behind the heading's icon, and the log of a
 * run that did not fail is folded. Left out while resuming is off, or the ticket archived, and nothing was ever tried.
 */

const STATE = {
  queued: { label: 'resumeCard.state.queued', className: 'bg-sky-500/15 text-sky-700 dark:text-sky-400' },
  running: {
    label: 'resumeCard.state.running',
    className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  },
  succeeded: { label: 'resumeCard.state.succeeded', className: 'bg-muted text-muted-foreground' },
  failed: { label: 'resumeCard.state.failed', className: 'bg-destructive/10 text-destructive' },
  skipped: { label: 'resumeCard.state.skipped', className: 'bg-muted text-muted-foreground' },
  // Its session was read when the card was posted and is saved for the answer.
  stopped: { label: 'resumeCard.state.saved', className: 'bg-muted text-muted-foreground' },
} as const satisfies Record<TicketResumeRow['state'], { label: string; className: string }>

/** The rows that resumed: a session line says what they resumed. A settled skipped row keeps its session but did not resume. */
const RESUMED: TicketResumeRow['state'][] = ['queued', 'running', 'succeeded', 'failed']

export function useTicketResume(t: TicketFull | undefined) {
  const { data, refetch } = useQuery({
    queryKey: ['ticket-resume', t?.id],
    queryFn: () => get<TicketResume>(`/api/tickets/${t!.id}/resume`),
    enabled: !!t,
    refetchInterval: (q) => {
      const state = q.state.data?.current?.state
      return state === 'running' || state === 'queued' ? 3_000 : 30_000
    },
  })
  // An archived ticket is not worked: what was tried on it stays, with nothing to press.
  return { data, refetch, shown: !!data && (data.current !== null || (data.enabled && !t?.archivedAt)) }
}

export function ResumeCard({ t, onChange }: { t: TicketFull; onChange: () => void }) {
  const { t: tr } = useTranslation()
  const { data, refetch } = useTicketResume(t)
  const { data: templates } = useQuery({
    queryKey: ['resume-templates'],
    queryFn: () => get<{ id: string; name: string; effortPassed: boolean }[]>('/api/resume/templates'),
  })
  const retry = useMutation({
    mutationFn: () => post<TicketResumeRow>(`/api/tickets/${t.id}/resume`),
    onSuccess: () => {
      void refetch()
      onChange()
      toast.success(tr('resumeCard.started'))
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  if (!data) return null
  const row = data.current
  const running = row?.state === 'running' || row?.state === 'queued'
  // A run that the decision chart set off begins the work, or draws: it is started again with nobody on the ticket.
  const last = row && [row, ...data.recent].find((r) => r.state !== 'skipped')?.trigger
  const begins = last === 'ask' || (last === 'approve' && t.chart?.approval.state === 'approved')
  const noOne = !t.assignee && !begins
  const state = row ? STATE[row.state] : null
  const template = row?.template ? templates?.find((x) => x.id === row.template) : undefined
  // The resumed session is a line of its own; the reason then only adds what the run's end found.
  const startNote = row?.reason && row.reason !== `resumed session ${row.session}` ? row.reason : ''
  // A stopped row says its reason only when it started fresh: with a session, its label names the session.
  const showStart =
    row?.state === 'running' || row?.state === 'succeeded' || (row?.state === 'stopped' && !row.session)
  // How it ran, for who asks: one fact a line.
  const how = [
    row?.template && tr('resumeCard.template', { name: template?.name ?? row.template }),
    row && !row.template && row.command,
    row?.template && row.model && tr('resumeCard.chosen', { model: row.model, effort: row.effort }),
    row?.template && row.choice === 'run' && tr('resumeCard.whyRun'),
    row?.template && row.choice === 'complexity' && tr('resumeCard.whyComplexity'),
    row?.template && row.choice === 'unrecorded' && tr('resumeCard.whyUnrecorded'),
    template && !template.effortPassed && tr('resumeCard.noEffort'),
    data.pending?.state === 'stopped' && tr('resumeCard.pendingStopped', { id: data.pending.session }),
    row?.session && RESUMED.includes(row.state) && tr('resumeCard.session', { id: row.session }),
    showStart && startNote,
  ].filter(Boolean)
  const log = row && row.tail.length > 0 && (
    <LogTail key={row.id} lines={row.tail} label={tr('resumeCard.log')} />
  )
  return (
    <section className="space-y-2 rounded-lg border p-4" aria-label={tr('resumeCard.title')}>
      <div className="flex flex-wrap items-center gap-0.5">
        <h2 className="text-sm font-medium">{tr('resumeCard.title')}</h2>
        <InfoTip
          label={tr('infoTip.about', { name: tr('resumeCard.title') })}
          text={[tr('resumeCard.about'), ...how].join('\n')}
        />
        {data.enabled && !t.archivedAt && (
          <Tip content={noOne && tr('resumeCard.noAssignee')}>
            {/* A span keeps the tooltip on a disabled button. */}
            <span className="ml-auto">
              <Button
                variant="outline"
                size="sm"
                disabled={retry.isPending || running || noOne}
                onClick={() => retry.mutate()}
              >
                {row?.state === 'failed' ? <RotateCw /> : <Play />}
                {row?.state === 'failed' ? tr('loading.retry') : tr('resumeCard.resume')}
              </Button>
            </span>
          </Tip>
        )}
      </div>
      {data.pending?.state === 'waiting' && (
        <p className="text-xs text-muted-foreground">
          {tr('resumeCard.pendingWaiting', { time: stamp(data.pending.until) })}
        </p>
      )}
      {row && state && (
        <div className="space-y-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded-full px-2 py-0.5 font-medium ${state.className}`}>
              {tr(row.state === 'stopped' && !row.session ? 'resumeCard.state.fresh' : state.label)}
            </span>
            <Tip content={stamp(row.startedAt ?? row.createdAt)}>
              <span className="text-muted-foreground">{ago(row.startedAt ?? row.createdAt)}</span>
            </Tip>
          </div>
          {row.state === 'skipped' && (
            <p className="text-muted-foreground [overflow-wrap:anywhere]">
              {data.enabled ? (
                row.reason
              ) : (
                <Trans
                  i18nKey="resumeCard.off"
                  components={{
                    settings: (
                      <Link
                        to="/settings"
                        search={projectTabSearch(String(t.projectId))}
                        hash="resume"
                        className="underline hover:text-foreground"
                      />
                    ),
                  }}
                />
              )}
            </p>
          )}
          {row.state === 'failed' && (
            <p className="text-destructive [overflow-wrap:anywhere]">
              {tr('resumeCard.failed', { reason: row.reason })}
            </p>
          )}
          {/* The log's last lines: open when they say why it failed, folded when there is nothing to fix. */}
          {log &&
            (row.state === 'failed' ? (
              log
            ) : (
              <details>
                <FoldSummary>{tr('resumeCard.log')}</FoldSummary>
                <div className="mt-1.5">{log}</div>
              </details>
            ))}
        </div>
      )}
    </section>
  )
}
