import * as React from 'react'
import { Info } from 'lucide-react'

import { Tip } from '#/components/ui/tooltip'
import { cn } from 'cn'

const useIsoLayoutEffect = typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect

/** Text that shows nothing: spaces and line breaks, and the invisible characters (zero-width, blank braille, fillers). */
const isBlank = (text: string) => text.replace(/[\s\p{Default_Ignorable_Code_Point}\u2800]/gu, '') === ''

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
  // No text, no tip: `Tip` shows nothing for empty content, and the wrapper below would make it non-empty. The
  // server and the first render decide from the props (absent or blank text). The page then reads the text the
  // icon actually draws, and keeps reading it as it changes, so blank text a node draws (a fragment of spaces,
  // a child that fills in later) turns the tip off too.
  const propsEmpty =
    text === undefined ||
    text === null ||
    text === false ||
    text === '' ||
    (typeof text === 'string' && isBlank(text))
  const [hasText, setHasText] = React.useState(!propsEmpty)
  // The text the tip last showed: while it closes after its text went blank, it fades with that text, not an empty bubble.
  const lastShown = React.useRef<React.ReactNode>(text)
  if (hasText) lastShown.current = text
  const drawn = React.useRef<HTMLSpanElement>(null)
  useIsoLayoutEffect(() => {
    const el = drawn.current
    if (!el) return
    const check = () => setHasText(!isBlank(el.textContent ?? ''))
    check()
    const watch = new MutationObserver(check)
    watch.observe(el, { childList: true, subtree: true, characterData: true })
    return () => watch.disconnect()
  }, [])
  return (
    <>
      <Tip
        // One block around the text: the bubble is a flex row, so loose inline pieces (a bold word in the middle
        // of a sentence) would each become a column of their own.
        // A tip open over text that goes blank keeps its bubble's content until the bubble has closed: removing
        // the content while the tip is open leaves the bubble mounted and it comes back, empty or stale, when the
        // text returns. Closed, it shows nothing; open, it shows only drawn text.
        content={
          hasText || open ? <span className="block">{hasText ? text : lastShown.current}</span> : undefined
        }
        open={open && hasText}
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
          // Blank text has no tip to open: a tap on it must not leave the tip open for when the text returns.
          onClick={() => {
            if (hasText) setOpen(true)
          }}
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
