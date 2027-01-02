import type { ReactNode } from 'react'

import { Button } from '#/components/ui/button'

const LOOK =
  'motion-arrive rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground'

/** What a page or a list says while it holds nothing. With `onClick`, the whole box is the button that fills it. */
export function Empty({ children, onClick }: { children: ReactNode; onClick?: () => void }) {
  if (onClick)
    return (
      <button
        type="button"
        data-slot="empty"
        onClick={onClick}
        className={`block w-full hover:text-foreground ${LOOK}`}
      >
        {children}
      </button>
    )
  return (
    <div data-slot="empty" className={LOOK}>
      {children}
    </div>
  )
}

/** What a list says when a search or its filters leave nothing of it, with the one press that brings it back. */
export function NothingFound({
  children,
  action,
  onAction,
}: {
  children: ReactNode
  /** "Reset filters", or "Clear search" where a search alone hides the rows. */
  action: string
  onAction: () => void
}) {
  return (
    <Empty>
      <p className="wrap-anywhere">{children}</p>
      <Button
        variant="outline"
        size="sm"
        className="mt-3 max-sm:h-11"
        // The second press of a double click would land on what takes this box's place.
        onClick={(e) => e.detail < 2 && onAction()}
      >
        {action}
      </Button>
    </Empty>
  )
}
