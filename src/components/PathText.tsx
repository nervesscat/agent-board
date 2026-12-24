import type { ComponentProps } from 'react'
import { cn } from 'cn'

import { Tip } from '#/components/ui/tooltip'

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
