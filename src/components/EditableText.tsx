import { type ReactNode, useRef } from 'react'

import { Tip } from '#/components/ui/tooltip'
import { cn } from '#/lib/utils'
import { placeAt, type TextPlace } from '#/lib/textPlace'

/** What has a click of its own inside a text: a link, a picture, a code block's copy button, the line of a fold. */
const OWN_CLICK = 'a, img, video, button, summary, input, label'

/**
 * A written text that is edited by a click on it, from the word that was clicked (`onEdit`, whose place goes to the
 * editor's `startAt`). Everything a text is read for stays: words are selected to be copied, and what has a click of its
 * own keeps it. It is no button itself: a screen reader then reads its headings and links, and the keyboard has the Edit
 * button that every such text has beside it.
 */
export function EditableText({
  tip,
  onEdit,
  className,
  children,
}: {
  tip: string
  onEdit: (place: TextPlace | null) => void
  className?: string
  children: ReactNode
}) {
  // The click that takes a selection away does that and no more.
  const selected = useRef(false)
  const hasSelection = () => !!window.getSelection()?.toString()
  return (
    <Tip content={tip}>
      <div
        // Not a stop of the Tab key; it takes the focus with the click, so the editor can give it back.
        tabIndex={-1}
        className={cn('cursor-text rounded-md outline-none hover:bg-muted/30', className)}
        onPointerDownCapture={() => {
          selected.current = hasSelection()
        }}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest(OWN_CLICK) || selected.current || hasSelection()) return
          onEdit(placeAt(e.currentTarget, e.clientX, e.clientY))
        }}
      >
        {/* A tap edits at once: it does not show the tooltip first, as a tap on what is no control does. */}
        <div onPointerDown={(e) => e.pointerType === 'touch' && e.stopPropagation()}>{children}</div>
      </div>
    </Tip>
  )
}
