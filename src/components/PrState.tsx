import { CircleCheck, CircleX, Clock, GitMerge, type LucideIcon } from 'lucide-react'
import { cn } from 'cn'
import type { TFunction } from 'i18next'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge } from '#/components/ui/badge'
import { Tip } from '#/components/ui/tooltip'
import type { PrRow } from '#/lib/api'
import { stamp } from '#/lib/format'

type Tone = 'good' | 'wait' | 'bad' | 'muted'

const TONE: Record<Tone, { variant: 'secondary' | 'destructive' | 'outline'; className: string }> = {
  good: { variant: 'secondary', className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' },
  wait: { variant: 'secondary', className: 'bg-amber-500/10 text-amber-700 dark:text-amber-400' },
  bad: { variant: 'destructive', className: '' },
  muted: { variant: 'outline', className: 'text-muted-foreground' },
}

/** The texts of each state are `prState.merge.<state>` (label, title), `prState.ci.<state>` and `prState.review.<decision>`. */
const MERGE: Record<PrRow['merge'], { tone: Tone }> = {
  clean: { tone: 'good' },
  conflicts: { tone: 'bad' },
  behind: { tone: 'wait' },
  blocked: { tone: 'wait' },
  checking: { tone: 'muted' },
}

/** A PR with no checks at all has nothing to say here. */
const CI: Record<Exclude<PrRow['ci'], 'none'>, { tone: Tone; icon: LucideIcon }> = {
  passing: { tone: 'good', icon: CircleCheck },
  failing: { tone: 'bad', icon: CircleX },
  pending: { tone: 'wait', icon: Clock },
}

const REVIEW: Record<string, { tone: Tone }> = {
  APPROVED: { tone: 'good' },
  CHANGES_REQUESTED: { tone: 'bad' },
  REVIEW_REQUIRED: { tone: 'wait' },
}

/** One state as a badge, with `tip` as its tooltip if it has one. */
function Pill({
  tone,
  icon: Icon,
  tip,
  children,
}: {
  tone: Tone
  icon?: LucideIcon
  tip?: string
  children: ReactNode
}) {
  return (
    <Tip content={tip}>
      <Badge variant={TONE[tone].variant} className={TONE[tone].className}>
        {Icon && <Icon data-icon="inline-start" />}
        {children}
      </Badge>
    </Tip>
  )
}

/** A state with nothing to do about it: its icon alone, its name and what it means on hover, on focus and read out. */
function Quiet({ tone, icon: Icon, name, tip }: { tone: Tone; icon: LucideIcon; name: string; tip: string }) {
  return (
    <Tip content={tip}>
      <Badge
        role="img"
        aria-label={name}
        tabIndex={0}
        variant={TONE[tone].variant}
        className={cn('px-1', TONE[tone].className)}
      >
        <Icon />
      </Badge>
    </Tip>
  )
}

type State = Pick<PrRow, 'merge' | 'mergeCheck' | 'ci' | 'checks' | 'reviewDecision' | 'isDraft'>

/** The merge chip's hover: what the state means, and where it came from and when. */
function mergeTitle({ merge, mergeCheck: c }: Pick<State, 'merge' | 'mergeCheck'>, t: TFunction) {
  const title = t(`prState.merge.${merge}.title`)
  if (c.source === 'local')
    return c.at
      ? t('prState.checkedLocalAt', { title, base: c.base, when: stamp(c.at) })
      : t('prState.checkedLocal', { title, base: c.base })
  if (c.outdated)
    return c.at
      ? t('prState.outdatedAt', { base: c.base, when: stamp(c.at) })
      : t('prState.outdated', { base: c.base })
  return c.at ? t('prState.githubAt', { title, when: stamp(c.at) }) : t('prState.githubLast', { title })
}

/**
 * Where a PR stands on GitHub as of the last refresh. In words: draft, what keeps it from merging, CI that runs or
 * failed (with links to the checks that did), and the review decision. That it merges and that CI passes are an icon.
 */
export function PrState({ pr, className }: { pr: State; className?: string }) {
  const { t } = useTranslation()
  const merge = { name: t(`prState.merge.${pr.merge}.label`), tip: mergeTitle(pr, t), ...MERGE[pr.merge] }
  const ci = pr.ci === 'none' ? null : { name: t(`prState.ci.${pr.ci}`), ...CI[pr.ci] }
  const review = pr.reviewDecision ? REVIEW[pr.reviewDecision] : undefined
  const count = (state: string) => pr.checks.filter((c) => c.state === state).length
  const failed = pr.checks.filter((c) => c.state === 'fail')
  const ciTitle = t('prState.checks', {
    pass: count('pass'),
    failed: failed.length,
    pending: count('pending'),
    skipped: count('skipped'),
  })
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5 text-xs', className)}>
      {pr.isDraft && <Pill tone="muted">{t('prState.draft')}</Pill>}
      {merge.tone === 'good' || merge.tone === 'muted' ? (
        <Quiet tone={merge.tone} icon={GitMerge} name={merge.name} tip={merge.tip} />
      ) : (
        <Pill tone={merge.tone} icon={GitMerge} tip={merge.tip}>
          {merge.name}
        </Pill>
      )}
      {ci &&
        (ci.tone === 'good' ? (
          <Quiet tone={ci.tone} icon={ci.icon} name={ci.name} tip={ciTitle} />
        ) : (
          <Pill tone={ci.tone} icon={ci.icon} tip={ciTitle}>
            {ci.name}
          </Pill>
        ))}
      {/* The checks that failed, right after the word that says so: each opens its log. */}
      {failed.map((c, i) =>
        c.url ? (
          <a
            key={i}
            href={c.url}
            target="_blank"
            rel="noreferrer"
            className="text-destructive hover:underline"
          >
            {c.name}
          </a>
        ) : (
          <span key={i} className="text-destructive">
            {c.name}
          </span>
        ),
      )}
      {review && pr.reviewDecision && (
        <Pill tone={review.tone}>
          {t(`prState.review.${pr.reviewDecision as 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED'}`)}
        </Pill>
      )}
    </div>
  )
}
