import * as React from 'react'
import { Info } from 'lucide-react'

import { Tip } from '#/components/ui/tooltip'
import { cn } from 'cn'

const useIsoLayoutEffect = typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect

/** Text that shows nothing: spaces and line breaks, and the invisible characters (zero-width, blank braille, fillers). */
const isBlank = (text: string) => text.replace(/[\s\p{Default_Ignorable_Code_Point}⠀]/gu, '') === ''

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
 * the focus. A link in it can be reached: the tooltip stays open while the pointer goes to it, and Tab goes into it. `label` is the icon's accessible name, and names what the text is about ("About Stall
 * threshold"), so the button reads as its own control, not as a bare "i".
 *
 * Put it in the same line as the label or the button it explains (`inline-flex items-center gap-1`).
 * Absent or blank text (decided from the props: a string of spaces, zero-width characters) has no tip.
 * A node that only draws blanks is not detected: no caller passes one.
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
  const empty =
    text === undefined ||
    text === null ||
    text === false ||
    text === true ||
    text === '' ||
    (typeof text === 'string' && isBlank(text))
  // Text that goes blank closes its tip, so the tip does not reopen by itself when the text returns.
  React.useEffect(() => {
    if (empty) setOpen(false)
  }, [empty])
  // The icon remounts when its text goes blank or comes back: a focused icon takes its focus back, so keyboard
  // focus is not lost to the page when the text changes under it.
  const buttonRef = React.useRef<HTMLButtonElement>(null)
  const focused = React.useRef(false)
  useIsoLayoutEffect(() => {
    const active = document.activeElement
    if (focused.current && (!active || active === document.body))
      buttonRef.current?.focus({ preventScroll: true })
  }, [empty])
  // A tip is mounted only while its text shows: with no text there is no tooltip at all, so no stale state
  // of a closed tip (its hover, its open flag) is left to reopen it when the text comes back.
  const trigger = (
    <button
      ref={buttonRef}
      type="button"
      aria-label={label}
      aria-describedby={textId}
      onFocus={() => {
        focused.current = true
      }}
      onBlur={() => {
        focused.current = false
      }}
      // Set on every enter and press: a mouse that comes after a tap must not inherit the touch.
      onPointerEnter={(event) => {
        tapped.current = event.pointerType === 'touch'
      }}
      onPointerDown={(event) => {
        tapped.current = event.pointerType === 'touch'
      }}
      // Blank text has no tip to open: a tap on it must not leave the tip open for when the text returns.
      onClick={() => {
        if (!empty) setOpen(true)
      }}
      // No taller than the words beside it, so a label with an icon stands as far over its field as one without.
      className={cn(
        'relative -my-1.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring before:absolute before:-inset-2.5 before:content-[""]',
        className,
      )}
    >
      <Info className="size-4" aria-hidden />
    </button>
  )
  return (
    <>
      {empty ? (
        trigger
      ) : (
        <Tip
          // One block around the text: the bubble is a flex row, so loose inline pieces (a bold word in the middle
          // of a sentence) would each become a column of their own.
          content={<span className="block">{text}</span>}
          open={open}
          // Only a text that can hold a link keeps the pointer: a plain one would stand in the way of the icon above
          // it in a list of settings, as the pointer goes from one to the next.
          interactive={typeof text !== 'string'}
          keepOnClick
          onOpenChange={(next, details) => {
            if (acceptsOpenChange(next, details.reason, tapped.current)) setOpen(next)
          }}
        >
          {trigger}
        </Tip>
      )}
      {/* Hidden from names: a label or legend that holds the icon is named by its own text, not the hint. And from Tab:
          a link in this copy would take the focus where nobody sees it. `aria-describedby` reads it all the same. */}
      <span id={textId} aria-hidden="true" inert className="sr-only">
        {text}
      </span>
    </>
  )
}
