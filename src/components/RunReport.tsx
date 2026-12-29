import type { TFunction } from 'i18next'
import { Check, ClipboardList, X } from 'lucide-react'
import { Trans, useTranslation } from 'react-i18next'

import { Actor } from '#/components/Actor'
import { AgentAvatar } from '#/components/AgentAvatar'
import { RunFactsLine } from '#/components/RunFacts'
import { Markdown } from '#/components/Markdown'
import { Badge } from '#/components/ui/badge'
import { Tip } from '#/components/ui/tooltip'
import { ago, shortSha, stamp } from '#/lib/format'
import { useProjectAgent } from '#/lib/project'
import {
  RUN_REPORT_SECTIONS,
  RUN_REPORT_TIME_KEYS,
  type RunReport,
  runReportDurationLabel,
  runReportSectionLabel,
  sectionsForAgent,
} from '#/lib/runReports'
import { shared } from '#/i18n'
import { formatDuration } from '#/lib/workTimeline'

/** `hunt round 2`, or just the agent outside a review. */
export const runReportLabel = (r: Pick<RunReport, 'agent' | 'round'>, t: TFunction = shared.t) =>
  r.round === null ? r.agent : t('runReport.label', { agent: r.agent, round: r.round })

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

/** One run report in full: identity, the numbers, the steps and every section. */
export function RunReportView({ r }: { r: RunReport }) {
  const { t } = useTranslation()
  const times = RUN_REPORT_TIME_KEYS.map((k) => [k, r.time[k] ?? 0] as const).filter(([, ms]) => ms > 0)
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <Badge variant="secondary">{runReportLabel(r, t)}</Badge>
        {r.reviewCycle !== null && (
          <span className="text-xs text-muted-foreground">
            {t('runReport.cycle', { cycle: r.reviewCycle })}
          </span>
        )}
        {r.branch && (
          <span className="font-mono text-xs text-muted-foreground">
            {r.branch}
            {r.headSha && ` @ ${shortSha(r.headSha)}`}
          </span>
        )}
        <RunFactsLine facts={r} />
        {r.briefedBy && (
          <span className="text-xs text-muted-foreground">
            <Trans i18nKey="runReport.briefedBy" components={{ actor: <Actor name={r.briefedBy} short /> }} />
          </span>
        )}
        <Tip content={stamp(r.createdAt)}>
          <span className="ml-auto text-xs text-muted-foreground">
            <Actor name={r.author} /> · {ago(r.createdAt)}
          </span>
        </Tip>
      </div>

      <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">{runReportDurationLabel(r.durationSource, t)}</dt>
          <dd className="font-medium">{runReportDuration(r, t)}</dd>
        </div>
        {r.reportedDurationMs !== null && (
          <div>
            <dt className="text-xs text-muted-foreground">{t('runReport.ownEstimate')}</dt>
            <dd>{formatDuration(r.reportedDurationMs)}</dd>
          </div>
        )}
        {r.difficulty !== null && (
          <div>
            <dt className="text-xs text-muted-foreground">{t('runReport.difficulty')}</dt>
            <dd>{r.difficulty} / 5</dd>
          </div>
        )}
        {r.startedAt && (
          <div>
            <dt className="text-xs text-muted-foreground">{t('runReport.started')}</dt>
            <dd>{stamp(r.startedAt)}</dd>
          </div>
        )}
        {r.endedAt && (
          <div>
            <dt className="text-xs text-muted-foreground">{t('runReport.ended')}</dt>
            <dd>{stamp(r.endedAt)}</dd>
          </div>
        )}
      </dl>

      {times.length > 0 && (
        <div className="flex flex-wrap gap-2 text-xs">
          {times.map(([k, ms]) => (
            <span key={k} className="rounded bg-muted px-1.5 py-0.5">
              {t(`runReport.time.${k}`)}: {formatDuration(ms)}
            </span>
          ))}
        </div>
      )}

      {Object.keys(r.counts).length > 0 && (
        <div className="flex flex-wrap gap-2 text-xs">
          {Object.entries(r.counts).map(([k, n]) => (
            <span key={k} className="rounded bg-muted px-1.5 py-0.5">
              {k}: {n}
            </span>
          ))}
        </div>
      )}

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

/** One report as a row: what ran, its round, its numbers; opening it shows the whole report. */
export function RunReportRowButton({ r, onOpen }: { r: RunReport; onOpen: () => void }) {
  const { t } = useTranslation()
  const agent = useProjectAgent(r.agent)
  return (
    <button
      type="button"
      onClick={onOpen}
      className="w-full cursor-pointer rounded-md border px-3 py-2 text-left text-sm hover:bg-muted/50"
    >
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {agent ? (
          <AgentAvatar agent={agent} />
        ) : (
          <ClipboardList className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="font-medium">{r.agent}</span>
        {r.round !== null && <Badge variant="outline">{t('runReport.round', { round: r.round })}</Badge>}
        <span className="text-xs text-muted-foreground">{runReportDuration(r, t)}</span>
        <RunFactsLine facts={r} compact />
        {r.difficulty !== null && (
          <span className="text-xs text-muted-foreground">
            {t('runReport.difficultyShort', { n: r.difficulty })}
          </span>
        )}
        <span className="ml-auto text-xs text-muted-foreground">{ago(r.createdAt)}</span>
      </span>
    </button>
  )
}
