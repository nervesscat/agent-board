import { useState } from 'react'

import { ApiError } from '#/lib/api'
import type { TextPlace } from '#/lib/textPlace'

/** Whether the board refused a text because the one it replaces had changed since the page read it. */
export const wasChangedMeanwhile = (err: unknown) =>
  err instanceof ApiError && err.code === 'changed-meanwhile'

/**
 * A text of the board in an editor, which others write too: an agent, another tab. The editor follows what the board
 * has (`saved`) until something is typed in it. From then on a change by someone else is shown over it
 * (ChangedMeanwhile, with `from`, the text the edit began from): saving puts the edited text in its place, and nobody
 * may do that without knowing. `opened` is false for an editor that is not there yet.
 */
export function useSharedText(saved: string, opened = false) {
  const [editing, setEditing] = useState(opened)
  const [text, setText] = useState(saved)
  const [from, setFrom] = useState(saved)
  const [startAt, setStartAt] = useState<TextPlace | null>(null)
  const follow = () => {
    setText(saved)
    setFrom(saved)
  }
  if (editing && saved !== from && text === from) follow()
  const open = (place: TextPlace | null) => {
    follow()
    setStartAt(place)
    setEditing(true)
  }
  return {
    editing,
    text,
    from,
    setText,
    edit: () => open(null),
    /** Opened by a click on the text: the editor's `startAt`. */
    editAt: open,
    startAt,
    close: () => setEditing(false),
    dirty: editing && text !== saved,
  }
}
