import { useState } from 'react'

import { forget, recallText, remember } from '#/lib/remembered'

/**
 * Text being written for one place (the next post of a ticket, a reply to a post, the note of an answer), kept in
 * this browser until it is sent or emptied: another page and back, the next ticket, a reload or a closed tab
 * does not lose it. For what is drawn from the board's data: storage is read as the field first shows, which
 * the server never draws.
 */
export function useDraft(place: string): [string, (text: string) => void] {
  const key = `draft.${place}`
  const [draft, setDraft] = useState(() => ({ key, text: recallText(key) }))
  const shown = draft.key === key ? draft : { key, text: recallText(key) }
  if (shown !== draft) setDraft(shown)
  const write = (text: string) => {
    setDraft({ key, text })
    if (text.trim()) remember(key, text)
    else forget(key)
  }
  return [shown.text, write]
}
