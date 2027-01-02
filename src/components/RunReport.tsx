import type { TFunction } from 'i18next'
import { Check, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'

import { Actor } from '#/components/Actor'
import { FaceOf } from '#/components/AgentAvatar'
import { FoldSummary } from '#/components/FoldSummary'
import { RanOn } from '#/components/RunFacts'
import { Markdown } from '#/components/Markdown'
import { Badge } from '#/components/ui/badge'
import { Tip } from '#/components/ui/tooltip'
import { nameParts } from '#/lib/actorName'
import { ago, shortSha, stamp } from '#/lib/format'
import { modelLabel } from '#/lib/runFacts'
import {
  RUN_REPORT_SECTIONS,
  RUN_REPORT_TIME_KEYS,
  type RunReport,
  runReportDurationLabel,
  runReportSectionLabel,
  sectionsForAgent,
  spelledKey,
} from '#/lib/runReports'
import { shared } from '#/i18n'
import { formatDuration } from '#/lib/workTimeline'

/** `hunt round 2`, or just the agent outside a review: the name it works as, without the one it works under. */
export const runReportLabel = (r: Pick<RunReport, 'agent' | 'round'>, t: TFunction = shared.t) =>
  r.round === null
    ? nameParts(r.agent).leaf
    : t('runReport.label', { agent: nameParts(r.agent).leaf, round: r.round })

/** Its duration: `not reported` when neither a span measured it nor the agent gave a time. */
const runReportDuration = (r: Pick<RunReport, 'durationMs' | 'durationSource'>, t: TFunction = shared.t) =>
  r.durationSource === 'unknown' ? t('runReport.notReported') : formatDuration(r.durationMs)

/** The report's sections in the template's order, then any the agent added of its own. */
function sectionEntries(r: RunReport) {
  const named = new Set<string>(RUN_REPORT_SECTIONS)
  const order = [...sectionsForAgent(r.agent), ...Object.keys(r.sections).filter((k) => !named.has(k))]
  return [...new Set(order)]
    .filter((k) => (r.sections[k] ?? '').trim())
    .map((k) => [k, r.sections[k]!.trim()] as const)
}

/** One run report: how long it took, on which model and when, then what it says; its other numbers are folded. */
export function RunReportView({ r }: { r: RunReport }) {
  const { t } = useTranslation()
  const times = RUN_REPORT_TIME_KEYS.map((k) => [k, r.time[k] ?? 0] as const).filter(([, ms]) => ms > 0)
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {r.durationSource !== 'unknown' && (
          <span className="text-sm font-medium text-foreground">{runReportDuration(r, t)}</span>
        )}
        {(r.model || r.cli) && <RanOn facts={r} />}
        <Tip content={stamp(r.createdAt)}>
          <span>{ago(r.createdAt)}</span>
        </Tip>
      </div>

      <details className="text-sm">
        <FoldSummary className="text-xs">{t('pageError.details')}</FoldSummary>
        <div className="mt-2 space-y-3">
          <dl className="flex flex-wrap gap-x-6 gap-y-2">
            <Fact name={runReportDurationLabel(r.durationSource, t)}>{runReportDuration(r, t)}</Fact>
            {r.reportedDurationMs !== null && (
              <Fact name={t('runReport.ownEstimate')}>{formatDuration(r.reportedDurationMs)}</Fact>
            )}
            {r.difficulty !== null && <Fact name={t('runReport.difficulty')}>{r.difficulty} / 5</Fact>}
            {r.startedAt && <Fact name={t('runReport.started')}>{stamp(r.startedAt)}</Fact>}
            {r.endedAt && <Fact name={t('runReport.ended')}>{stamp(r.endedAt)}</Fact>}
          </dl>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {r.reviewCycle !== null && <span>{t('runReport.cycle', { cycle: r.reviewCycle })}</span>}
            {r.branch && (
              <span className="font-mono">
                {r.branch}
                {r.headSha && ` @ ${shortSha(r.headSha)}`}
              </span>
            )}
            {r.briefedBy && (
              <span>
                <Trans
                  i18nKey="runReport.briefedBy"
                  components={{ actor: <Actor name={r.briefedBy} short /> }}
                />
              </span>
            )}
            <Actor name={r.author} />
          </div>
          {times.length + Object.keys(r.counts).length > 0 && (
            <div className="flex flex-wrap gap-2 text-xs">
              {times.map(([k, ms]) => (
                <span key={k} className="rounded bg-muted px-1.5 py-0.5">
                  {t(`runReport.time.${k}`)}: {formatDuration(ms)}
                </span>
              ))}
              {Object.entries(r.counts).map(([k, n]) => (
                <span key={`count-${k}`} className="rounded bg-muted px-1.5 py-0.5">
                  {spelledKey(k)}: {n}
                </span>
              ))}
            </div>
          )}
        </div>
      </details>

      {r.unverified && r.unverified.length > 0 && (
        <div className="space-y-1">
          <h4 className="text-xs font-medium text-muted-foreground">{t('runReport.unverified')}</h4>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {r.unverified.map((item, i) => (
              <li key={i}>
                <Markdown inline>{item}</Markdown>
              </li>
            ))}
          </ul>
        </div>
      )}

      {r.steps.length > 0 && (
        <div className="space-y-1">
          <h4 className="text-xs font-medium text-muted-foreground">{t('runReport.steps')}</h4>
          <ul className="space-y-1 text-sm">
            {r.steps.map((s, i) => (
              <li key={`${s.name}-${i}`} className="flex gap-2">
                {s.done ? (
                  <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <X className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                )}
                <span className={s.done ? '' : 'text-muted-foreground'}>
                  {s.name}
                  {s.note && (
                    <span className="text-muted-foreground">
                      {' — '}
                      <Markdown inline>{s.note}</Markdown>
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {sectionEntries(r).map(([key, text]) => (
        <div key={key} className="space-y-1">
          <h4 className="text-xs font-medium text-muted-foreground">{runReportSectionLabel(key, t)}</h4>
          <Markdown>{text}</Markdown>
        </div>
      ))}
    </div>
  )
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div>
    <dt className="text-xs text-muted-foreground">{name}</dt>
    <dd>{children}</dd>
  </div>
)

/** The name an agent works as; the whole one, with whom it works under, in the tooltip. */
function AgentName({ name }: { name: string }) {
  const { parent, leaf } = nameParts(name)
  const shown = <span className="text-sm font-medium text-foreground">{leaf}</span>
  return parent ? <Tip content={name}>{shown}</Tip> : shown
}

/** One report as a row: what ran, its round, how long and on which model; opening it shows the whole report. */
export function RunReportRowButton({ r, onOpen }: { r: RunReport; onOpen: () => void }) {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      onClick={onOpen}
      className="w-full cursor-pointer rounded-md border px-3 py-2 text-left text-sm hover:bg-muted/50"
    >
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <FaceOf name={r.agent} />
        <AgentName name={r.agent} />
        {r.round !== null && <Badge variant="outline">{t('runReport.round', { round: r.round })}</Badge>}
        {r.durationSource !== 'unknown' && <span>{runReportDuration(r, t)}</span>}
        {r.model && <span data-fact="model">{modelLabel(r.model)}</span>}
        <span className="ml-auto">{ago(r.createdAt)}</span>
      </span>
    </button>
  )
}
