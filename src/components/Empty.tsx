import type { ReactNode } from 'react'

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
