import * as React from 'react'
import { Info } from 'lucide-react'

import { Tip } from '#/components/ui/tooltip'
import { cn } from 'cn'

const useIsoLayoutEffect = typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect

/**
 * Whether a change of the tip's open state is one to act on. The browser's hover that follows a touch
 * tap (the pointer leaving the icon) must not close the tip the tap opened; every other change is.
 */
export function acceptsOpenChange(next: boolean, reason: string, tapped: boolean): boolean {
  return next || reason !== 'trigger-hover' || !tapped
}

/**
 * The "i" that carries a helper text beside a field or a button, instead of the text sitting under it.
 * The text shows in the app's tooltip on hover, on keyboard focus, and on a tap on a touch screen; it
 * is also in the page for a screen reader, which reads it from `aria-describedby` when the icon takes
 * the focus. `label` is the icon's accessible name, and names what the text is about ("About Stall
 * threshold"), so the button reads as its own control, not as a bare "i".
 *
 * Put it in the same line as the label or the button it explains (`inline-flex items-center gap-1`).
 */
export function InfoTip({
  label,
  text,
  className,
}: {
  label: string
  /** The helper text: a string, or a node when the text holds a link or emphasis (a `<Trans>`). */
  text: React.ReactNode
  className?: string
}) {
  const id = React.useId()
  const textId = `${id}-text`
  const [open, setOpen] = React.useState(false)
  // A touch tap opens the tip; the browser's hover that follows must not close it again.
  const tapped = React.useRef(false)
  // No text, no tip. The server cannot see what a node renders, so it starts from the props (no text at all); the
  // page then reads the text it actually drew, and blank text of any shape (spaces, a line break, zero-width
  // characters, a fragment of blanks) turns the tip off as well.
  const propsEmpty = text === undefined || text === null || text === false || text === ''
  const [hasText, setHasText] = React.useState(!propsEmpty)
  const drawn = React.useRef<HTMLSpanElement>(null)
  useIsoLayoutEffect(() => {
    const shown = drawn.current?.textContent?.replace(/[\s\u200B-\u200D\u2060\uFEFF]/g, '') ?? ''
    setHasText(shown.length > 0)
  })
  return (
    <>
      <Tip
        // One block around the text: the bubble is a flex row, so loose inline pieces (a bold word in the middle
        // of a sentence) would each become a column of their own.
        content={hasText ? <span className="block">{text}</span> : undefined}
        open={open}
        keepOnClick
        onOpenChange={(next, details) => {
          if (acceptsOpenChange(next, details.reason, tapped.current)) setOpen(next)
        }}
      >
        <button
          type="button"
          aria-label={label}
          aria-describedby={textId}
          // Set on every enter and press: a mouse that comes after a tap must not inherit the touch.
          onPointerEnter={(event) => {
            tapped.current = event.pointerType === 'touch'
          }}
          onPointerDown={(event) => {
            tapped.current = event.pointerType === 'touch'
          }}
          onClick={() => setOpen(true)}
          className={cn(
            'relative inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 before:absolute before:-inset-2.5 before:content-[""]',
            className,
          )}
        >
          <Info className="size-4" aria-hidden />
        </button>
      </Tip>
      <span id={textId} ref={drawn} className="sr-only">
        {text}
      </span>
    </>
  )
}
