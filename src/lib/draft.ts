import { useCallback, useEffect, useRef, useState } from 'react'

import { forget, recallJson, recallText, remember, rememberJson } from '#/lib/remembered'

/**
 * Text being written for one place (the next post of a ticket, a reply to a post, the note of an answer), kept in
 * this browser until it is sent or emptied: another page and back, the next ticket, a reload or a closed tab
 * does not lose it. For what is drawn from the board's data: storage is read as the field first shows, which
 * the server never draws. The third value takes away what was sent, leaving what was typed after it.
 */
export function useDraft(place: string): [string, (text: string) => void, (sent: string) => void] {
  const key = `draft.${place}`
  const [draft, setDraft] = useState(() => ({ key, text: recallText(key) }))
  const shown = draft.key === key ? draft : { key, text: recallText(key) }
  if (shown !== draft) setDraft(shown)
  const write = (text: string) => {
    setDraft({ key, text })
    if (text.trim()) remember(key, text)
    else forget(key)
  }
  // As it is when the answer comes, not when the text was sent.
  const latest = useRef({ text: shown.text, write })
  latest.current = { text: shown.text, write }
  const sent = useCallback((text: string) => latest.current.write(afterSent(latest.current.text, text)), [])
  return [shown.text, write, sent]
}

/** What stays in a field once `sent` has gone: what was typed after it. A text changed elsewhere stays whole. */
export const afterSent = (now: string, sent: string) =>
  now.startsWith(sent) ? now.slice(sent.length).trimStart() : now

/** Whether a text for this place is kept, to open its form on it. */
export const hasDraft = (place: string) => recallText(`draft.${place}`) !== ''

/**
 * The fields of a form in a window, kept in this browser while they are filled in, like useDraft's text, until
 * the form is sent (`clear`). Read as the window opens, so two buttons that open the same form show the same
 * one; `kept` says that it opened on what was written before. `written`: whether there is anything in them to
 * keep, a choice alone is not. `read` makes the fields of what is stored, which an older form may have written.
 */
export function useDraftFields<T extends object>(
  place: string,
  open: boolean,
  form: { empty: T; written: (fields: T) => boolean; read: (stored: Record<string, unknown>) => T },
) {
  const { empty, written } = form
  const key = `draft.${place}`
  const [fields, setFields] = useState(empty)
  const [kept, setKept] = useState(false)
  const [openFor, setOpenFor] = useState<string | null>(null)
  if (openFor !== (open ? key : null)) {
    setOpenFor(open ? key : null)
    if (open) {
      const stored = recallJson(key, (raw) =>
        typeof raw === 'object' && raw !== null ? form.read(raw as Record<string, unknown>) : undefined,
      )
      // With none stored, what this window still holds was sent, or started over, from another one.
      setFields(stored ?? (written(fields) ? empty : fields))
      setKept(stored !== undefined)
    }
  }
  useEffect(() => {
    if (openFor !== key) return
    if (written(fields)) rememberJson(key, fields)
    else forget(key)
  }, [openFor, key, fields, written])
  const set = useCallback((change: Partial<T>) => setFields((now) => ({ ...now, ...change })), [])
  const clear = useCallback(() => {
    forget(key)
    setFields(empty)
    setKept(false)
  }, [key, empty])
  return { fields, set, clear, kept }
}
