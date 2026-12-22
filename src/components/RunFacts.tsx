import { useTranslation } from 'react-i18next'

import { InfoTip } from '#/components/InfoTip'
import { cliLabel, factSource, modelLabel } from '#/lib/runFacts'
import { cn } from 'cn'

/** A run's facts as a screen reads them: each value with the source it came from ('' when none). */
export type RunFactsView = {
  model?: string
  modelSource?: string
  effort?: string
  effortSource?: string
  cli?: string
  cliSource?: string
}

/**
 * A run's model, effort and CLI in one quiet line. An unknown model reads "Unknown", never a guess from the agent's
 * name. A model that is only requested (a launcher or the agent said so, and the board did not read it from the CLI's
 * own record) carries the word "requested", and its explanation sits behind an info icon. `compact` keeps the same
 * words without the icon, for a row that is itself a button (a button cannot hold another control).
 */
export function RunFactsLine({
  facts,
  label,
  compact = false,
  className,
}: {
  facts: RunFactsView
  /** Words before the line, such as "Ran on". */
  label?: string
  compact?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const model = facts.model ?? ''
  const modelSource = factSource(model, facts.modelSource ?? '')
  const effort = facts.effort ?? ''
  const cli = facts.cli ?? ''
  return (
    <span
      data-testid="run-facts"
      className={cn(
        'inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground',
        className,
      )}
    >
      {label && <span>{label}</span>}
      <span data-fact="model" className={model ? 'break-all text-foreground' : 'break-all'}>
        {model ? modelLabel(model) : t('runFacts.unknown')}
      </span>
      {modelSource === 'requested' &&
        (compact ? (
          <span data-fact="requested">{t('runFacts.requested')}</span>
        ) : (
          <span className="inline-flex items-center gap-0.5">
            <span data-fact="requested">{t('runFacts.requested')}</span>
            <InfoTip label={t('runFacts.requestedAbout')} text={t('runFacts.requestedInfo')} />
          </span>
        ))}
      {effort && <span data-fact="effort">{t('runReport.effort', { effort })}</span>}
      {cli && <span data-fact="cli">{cliLabel(cli)}</span>}
    </span>
  )
}

/** The newest run of a list that has a model or a CLI on it: what the ticket was last worked on with. */
export function latestFacts<T extends { start: string; facts?: RunFactsView }>(
  spans: T[],
): RunFactsView | null {
  let best: T | null = null
  for (const s of spans) {
    if (!s.facts || !(s.facts.model || s.facts.cli)) continue
    if (!best || s.start > best.start) best = s
  }
  return best?.facts ?? null
}
