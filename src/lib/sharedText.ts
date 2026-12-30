import { useState } from 'react'

import { ApiError } from '#/lib/api'

/** Whether the board refused a text because the one it replaces had changed since the page read it. */
export const wasChangedMeanwhile = (err: unknown) =>
  err instanceof ApiError && err.code === 'changed-meanwhile'

/**
 * A text of the board in an editor, which others write too: an agent, another tab. The editor follows what the board
 * has (`saved`) until something is typed in it. From then on a change by someone else is shown over it
 * (ChangedMeanwhile, with `from`, the text the edit began from): saving puts the edited text in its place, and nobody
 * may do that without knowing. `open` is false for an editor that is not there yet.
 */
export function useSharedText(saved: string, open = false) {
  const [editing, setEditing] = useState(open)
  const [text, setText] = useState(saved)
  const [from, setFrom] = useState(saved)
  const follow = () => {
    setText(saved)
    setFrom(saved)
  }
  if (editing && saved !== from && text === from) follow()
  return {
    editing,
    text,
    from,
    setText,
    edit: () => {
      follow()
      setEditing(true)
    },
    close: () => setEditing(false),
    dirty: editing && text !== saved,
  }
}
