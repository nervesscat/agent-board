import type { TFunction } from 'i18next'
import { FolderKanban } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { HostToolFix } from '#/components/HostToolFix'
import { hostToolError } from '#/lib/hostToolText'
import { InfoTip } from '#/components/InfoTip'
import type { CombinedHead } from '#/lib/api'
import { cn } from '#/lib/utils'

/*
 * What a page of several projects says that one project's page does not: whose a row is, which of the picked
 * projects it leaves out, and which could not be read. The same on every such page.
 */

/** The name of the project a row is of; nothing on one project's page, where it goes without saying. */
export function RowProjectName({ name, className }: { name: string | undefined; className?: string }) {
  if (name === undefined) return null
  return (
    <span
      data-testid="row-project"
      className={cn(
        'inline-flex max-w-full min-w-0 items-center gap-1 text-xs font-normal text-muted-foreground',
        className,
      )}
    >
      <FolderKanban aria-hidden className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{name}</span>
    </span>
  )
}

/** Which of the picked projects hide this page in their menu, in a sentence. */
export const leftOutText = (head: CombinedHead, t: TFunction) =>
  t('scope.leftOut', { names: head.leftOut.map((p) => p.name).join(', ') })

/** Beside a page's title: the picked projects that hide this page in their menu, behind an icon. */
export function LeftOut({ head }: { head: CombinedHead | undefined }) {
  const { t } = useTranslation()
  if (!head?.leftOut.length) return null
  return <InfoTip label={t('scope.leftOutTitle')} text={leftOutText(head, t)} />
}

/** Above a page's rows: each project whose part could not be read, with why. The others' rows are there. */
export function ScopeErrors({ head }: { head: Pick<CombinedHead, 'errors'> | undefined }) {
  const { t } = useTranslation()
  if (!head?.errors.length) return null
  return (
    <ul role="alert" className="space-y-0.5 text-sm break-words text-destructive">
      {head.errors.map((e) => (
        <li key={e.projectId}>
          <HostToolFix>
            {t('scope.failed', { project: e.project, error: hostToolError(e.error, t) ?? e.error })}
          </HostToolFix>
        </li>
      ))}
    </ul>
  )
}
