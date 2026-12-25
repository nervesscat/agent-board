import { Copy } from 'lucide-react'
import type { ComponentProps } from 'react'
import { cn } from 'cn'
import { useTranslation } from 'react-i18next'

import { Button } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'
import { copyText } from '#/lib/copyText'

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
    <Tip content={props.path}>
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
      <Tip content={t('projectSettings.folders.copyPath')}>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="shrink-0 text-muted-foreground"
          aria-label={t('projectSettings.folders.copyPath')}
          onClick={() => void copyText(path)}
        >
          <Copy />
        </Button>
      </Tip>
    </span>
  )
}
