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
 * name. When any of the three is only requested (a launcher or the agent said so, and the board did not read it from
 * the CLI's own record), the line carries the word "requested" once, and its explanation sits behind an info icon.
 * `compact` keeps the word without the icon, for a row that is itself a button (a button cannot hold another control):
 * the explanation is then read by a screen reader, and the row opens the run's full line.
 */
export function RunFactsLine({
  facts,
  label,
  compact = false,
  inverted = false,
  className,
}: {
  facts: RunFactsView
  /** Words before the line, such as "Ran on". */
  label?: string
  compact?: boolean
  /** On the tooltip's own surface, whose colours are inverted: the line takes the surface's text colour. */
  inverted?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const model = facts.model ?? ''
  const effort = facts.effort ?? ''
  const cli = facts.cli ?? ''
  const requested = [
    factSource(model, facts.modelSource ?? ''),
    factSource(effort, facts.effortSource ?? ''),
    factSource(cli, facts.cliSource ?? ''),
  ].includes('requested')
  const word = <span data-fact="requested">{t('runFacts.requested')}</span>
  // The effort in the words the app uses for it (Low, Medium, High, and each language's own).
  const effortWord = effort ? t(`workflowView.effort.${effort}`, { defaultValue: effort }) : ''
  return (
    <span
      data-testid="run-facts"
      className={cn(
        'inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs',
        inverted ? 'text-background/85' : 'text-muted-foreground',
        className,
      )}
    >
      {label && <span>{label}</span>}
      <span data-fact="model" className={cn('break-all', model && !inverted && 'text-foreground')}>
        {model ? modelLabel(model) : t('runFacts.unknown')}
      </span>
      {requested &&
        (compact ? (
          <span>
            {word}
            <span className="sr-only"> {t('runFacts.requestedInfo')}</span>
          </span>
        ) : (
          // On the inverted surface the icon keeps the surface's text colour at rest and on hover (its own hover colour is the
          // surface's background there, and would vanish).
          <span
            className={cn(
              'inline-flex items-center gap-0.5',
              inverted && '[&_button]:!text-background/85 [&_button:hover]:!text-background',
            )}
          >
            {word}
            <InfoTip label={t('runFacts.requestedAbout')} text={t('runFacts.requestedInfo')} />
          </span>
        ))}
      {effort && <span data-fact="effort">{t('runReport.effort', { effort: effortWord })}</span>}
      {cli && <span data-fact="cli">{cliLabel(cli)}</span>}
    </span>
  )
}

/** What a ticket was last worked on with, for a card's header: the model, and the rest behind its info icon. */
export function RanOn({ facts }: { facts: RunFactsView }) {
  const { t } = useTranslation()
  const { model = '', effort = '', cli = '' } = facts
  const name = model ? modelLabel(model) : cliLabel(cli)
  const requested = [
    factSource(model, facts.modelSource ?? ''),
    factSource(effort, facts.effortSource ?? ''),
    factSource(cli, facts.cliSource ?? ''),
  ].includes('requested')
  const rest = [
    `${t('runFacts.ranOn')} ${name}`,
    effort && t('runReport.effort', { effort: t(`workflowView.effort.${effort}`, { defaultValue: effort }) }),
    model && cliLabel(cli),
    requested && t('runFacts.requestedInfo'),
  ]
  return (
    <span
      data-testid="ran-on"
      className="inline-flex min-w-0 items-center gap-0.5 text-xs text-muted-foreground"
    >
      <span className="min-w-0 truncate">{name}</span>
      <InfoTip label={t('infoTip.about', { name })} text={rest.filter(Boolean).join('\n')} />
    </span>
  )
}

/**
 * The newest run that has a model or a CLI on it: what the ticket was last worked on with. The ticket agent's own runs
 * come first; a helper's run is read only when none of the ticket agent's runs names a model or a CLI.
 */
export function latestFacts<T extends { start: string; facts?: RunFactsView; briefed?: boolean }>(
  spans: T[],
): RunFactsView | null {
  const newest = (list: T[]) => {
    let best: T | null = null
    for (const s of list) {
      if (!s.facts || !(s.facts.model || s.facts.cli)) continue
      if (!best || s.start > best.start) best = s
    }
    return best
  }
  return (newest(spans.filter((s) => !s.briefed)) ?? newest(spans))?.facts ?? null
}
