import { type ComponentProps, Fragment } from 'react'
import { cn } from 'cn'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '#/components/CopyButton'
import { Tip } from '#/components/ui/tooltip'

/** As long as a folder's name may be to stay on one line: the narrowest place a whole path stands in holds it. */
const KEPT_WHOLE = 24

/**
 * A whole path on as many lines as it takes, each ending after a slash: a name is broken only where it is long. All of
 * it is inline, so it is read and copied as one word.
 */
export function WholePath({ path }: { path: string }) {
  return (
    // One element: a tooltip sets its children side by side.
    <span className="min-w-0">
      {path.split(/(?<=[/\\])/).map((part, i) => (
        <Fragment key={i}>
          <span className={part.length <= KEPT_WHOLE ? 'whitespace-nowrap' : undefined}>{part}</span>
          <wbr />
        </Fragment>
      ))}
    </span>
  )
}

type Path = Omit<ComponentProps<'span'>, 'children' | 'dir'> & { path: string }

/**
 * A folder's path on one line. Where it does not fit it is cut at its start: the end is what tells one folder from
 * the next.
 */
export function CutPath({ path, className, ...props }: Path) {
  return (
    // Right to left puts the cut on the left; the path inside keeps its own order.
    <span dir="rtl" className={cn('block min-w-0 truncate text-left', className)} {...props}>
      <bdi dir="ltr">{path}</bdi>
    </span>
  )
}

/** The same with the whole path in its tooltip. */
export function PathText(props: Path) {
  return (
    <Tip content={<WholePath path={props.path} />}>
      <CutPath {...props} />
    </Tip>
  )
}

/** The path of a folder and a button that copies it: to open the folder, or to start an agent in it. */
export function CopyPath({ path, className, ...props }: Path) {
  const { t } = useTranslation()
  return (
    <span className="flex min-w-0 items-center gap-1">
      <PathText path={path} className={cn('font-mono text-xs', className)} {...props} />
      <CopyButton
        text={path}
        label={t('projectSettings.folders.copyPath')}
        className="shrink-0 text-muted-foreground"
      />
    </span>
  )
}
